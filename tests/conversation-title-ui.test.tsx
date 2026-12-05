/** @vitest-environment jsdom */
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TrainerDashboard } from "../src/app/trainer-dashboard";
import { stubNativeDialog } from "./native-dialog-stub";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const date = "2026-10-26T12:00:00.000Z";
function json(body: unknown, pending = false) {
  return new Response(JSON.stringify(body), {
    headers: {
      "content-type": "application/json",
      ...(pending ? { "x-chat-title-pending": "true" } : {}),
    },
  });
}
async function setup(stream: boolean) {
  stubNativeDialog();
  let releaseReply!: () => void;
  const responseReady = new Promise<void>((resolve) => {
    releaseReply = resolve;
  });
  let listReads = 0;
  let settled = false;
  let serverStopped = false;
  const assistant = {
    id: "answer",
    role: "assistant",
    content: "A useful answer.",
    createdAt: date,
  };
  const user = {
    id: "user",
    role: "user",
    content: "Plan a trail run",
    createdAt: date,
  };
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return json(
          init?.method === "PUT"
            ? JSON.parse(String(init.body))
            : { conversationId: "default" },
        );
      if (url === "/api/conversations") {
        listReads++;
        if (serverStopped) throw new Error("Server stopped");
        return json({
          conversations: [
            {
              id: "default",
              title: settled ? "Weekend trail plan" : "Plan a trail run",
              titlePending: !settled,
              createdAt: date,
              updatedAt: date,
            },
          ],
        });
      }
      if (url.startsWith("/api/conversations/default"))
        return json({ messages: [] });
      if (url === "/api/chat" && init?.method === "POST") {
        await responseReady;
        if (!stream) return json({ messages: [user, assistant] }, true);
        return new Response(
          [
            { type: "start", userMessage: user },
            { type: "delta", textDelta: assistant.content },
            {
              type: "done",
              assistantMessage: assistant,
              memoryProposal: { status: "none" },
            },
          ]
            .map((event) => JSON.stringify(event))
            .join("\n"),
          {
            headers: {
              "content-type": "application/x-ndjson",
              "x-chat-title-pending": "true",
            },
          },
        );
      }
      if (url === "/api/profile")
        return json({
          goals: [],
          sports: [],
          constraints: [],
          preferences: {},
        });
      return json({ ok: true });
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  const view = render(<TrainerDashboard />);
  fireEvent.click(
    screen.getByRole("button", { name: "Expand conversation selector" }),
  );
  await screen.findByRole("button", {
    name: 'Conversation options for "Plan a trail run"',
  });
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: user.content },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("button", { name: "Streaming…" });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  return {
    view,
    finishReply: async () => {
      await act(async () => releaseReply());
    },
    listReads: () => listReads,
    settle: () => {
      settled = true;
    },
    stopServer: () => {
      serverStopped = true;
    },
  };
}

async function advanceRefresh(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}

it.each([false, true])(
  "reconciles a late title after answer completion without replacing transcript/selection (stream=%s)",
  async (stream) => {
    const app = await setup(stream);
    await app.finishReply();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    app.settle();
    await advanceRefresh(250);
    expect(
      screen.getByRole("button", {
        name: 'Conversation options for "Weekend trail plan"',
      }),
    ).toBeTruthy();
    expect(screen.getByText("A useful answer.")).toBeTruthy();
    expect(
      window.localStorage.getItem("trainer.activeConversationId") || "default",
    ).toBe("default");
    const reads = app.listReads();
    await advanceRefresh(750);
    expect(app.listReads()).toBe(reads);
  },
);

it("bounds unresolved title refresh to four reads even after server shutdown", async () => {
  const app = await setup(false);
  await app.finishReply();
  const reads = app.listReads();
  for (const [index, delay] of [250, 750, 1500, 2500].entries()) {
    await advanceRefresh(delay - 1);
    expect(app.listReads()).toBe(reads + index);
    await advanceRefresh(1);
    expect(app.listReads()).toBe(reads + index + 1);
  }
  app.stopServer();
  await advanceRefresh(5500);
  expect(app.listReads()).toBe(reads + 4);
});

it("does not start a title refresh if the response arrives after unmount", async () => {
  const app = await setup(false);
  app.view.unmount();
  await app.finishReply();
  const reads = app.listReads();
  await advanceRefresh(350);
  expect(app.listReads()).toBe(reads);
});

it("stops pending title refresh after unmount", async () => {
  const app = await setup(false);
  await app.finishReply();
  const reads = app.listReads();
  app.view.unmount();
  await advanceRefresh(350);
  expect(app.listReads()).toBe(reads);
});
