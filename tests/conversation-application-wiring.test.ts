import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildLlmDebugTrace } from "@/lib/ai/debug-trace";
import { testTempDirectory } from "./temp-directory";

beforeEach(() => {
  vi.resetModules();
  process.env.DATABASE_PATH = join(
    testTempDirectory("conversation-wiring-"),
    "test.sqlite",
  );
});
afterEach(async () => {
  const { getDatabase } = await import("../src/lib/db/connection");
  getDatabase().close();
});
function request(body: string) {
  return new Request("http://localhost/api/conversations", {
    method: "POST",
    body,
  });
}

it("preserves malformed creation defaults, duplicate IDs, blank IDs and date DTOs", async () => {
  const route = await import("@/app/api/conversations/route");
  const malformed = await route.POST(request("{"));
  expect(malformed.status).toBe(200);
  expect((await malformed.json()).conversation).toMatchObject({
    title: "New chat",
    createdAt: expect.any(String),
    updatedAt: expect.any(String),
  });
  const first = await route.POST(
    request(JSON.stringify({ id: "same", title: "Original" })),
  );
  const duplicate = await route.POST(
    request(JSON.stringify({ id: "same", title: "Ignored" })),
  );
  expect((await duplicate.json()).conversation).toEqual(
    (await first.json()).conversation,
  );
  const blank = await route.POST(request(JSON.stringify({ id: " " })));
  expect((await blank.json()).conversation.id).toBe("default");
  expect(
    (await route.POST(request(JSON.stringify({ id: "bad/id" })))).status,
  ).toBe(400);
  expect((await route.POST(request("null"))).status).toBe(400);
  const list = await route.GET(
    new Request("http://localhost/api/conversations?limit=1"),
  );
  expect((await list.json()).conversations).toHaveLength(1);
});

it("preserves page not-found, malformed rename, invalid-ID and conversation deletion behavior", async () => {
  const route = await import("@/app/api/conversations/[conversationId]/route");
  const missing = { params: { conversationId: "missing" } };
  expect(
    (
      await route.GET(
        new Request("http://localhost/api/conversations/missing"),
        missing,
      )
    ).status,
  ).toBe(404);
  expect((await route.PATCH(request("{"), missing)).status).toBe(400);
  expect(
    (await route.PATCH(request('{"title":"Valid"}'), missing)).status,
  ).toBe(404);
  const invalid = { params: { conversationId: "bad/id" } };
  expect((await route.GET(request("{}"), invalid)).status).toBe(500);
  expect((await route.DELETE(request("{}"), invalid)).status).toBe(500);
  const repository = await import("@/lib/db/conversation-repository");
  repository.appendChatMessage({
    conversationId: "history",
    role: "user",
    content: "Authored history",
  });
  const debugTrace = buildLlmDebugTrace({
    provider: "ollama",
    model: "authored-model",
    userRequest: "Authored history",
    finalAnswer: "Authored answer",
    finalAnswerSource: "direct",
    providerCalls: [],
    toolSteps: [],
  });
  repository.appendChatMessage({
    conversationId: "history",
    role: "assistant",
    content: "Authored answer",
    grounding: { debugTrace },
  });
  const history = { params: { conversationId: "history" } };
  const url = "http://localhost/api/conversations/history";
  const loaded = await route.GET(new Request(url), history);
  expect(loaded.status).toBe(200);
  expect(await loaded.json()).toMatchObject({
    messages: [
      { content: "Authored history" },
      { content: "Authored answer", grounding: { debugTrace } },
    ],
  });
  const deleted = await route.DELETE(
    new Request(url, { method: "DELETE" }),
    history,
  );
  expect(deleted.status).toBe(200);
  expect(await deleted.json()).toMatchObject({
    conversationId: "history",
    deleted: true,
  });
  expect(repository.getConversation("history")).toBeNull();
});
