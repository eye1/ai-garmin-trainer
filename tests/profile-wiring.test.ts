import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Database } from "better-sqlite3";

let db: Database | undefined;
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv(
    "DATABASE_PATH",
    join(mkdtempSync(join(tmpdir(), "profile-wiring-")), "test.sqlite"),
  );
});
afterEach(() => {
  db?.close();
  db = undefined;
  vi.unstubAllEnvs();
});
function request(body: unknown) {
  return new Request("http://localhost/api/profile", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

it("round-trips normalized Profile data through SQLite, without chat writing legacy rows", async () => {
  const repository = await import("./storage-fixture");
  db = repository.getDatabase();
  const profile = await import("../src/app/api/profile/route");
  const chat = await import("../src/lib/chat/composition");
  const saved = await profile.POST(
    request({
      goals: "Hike, recover",
      sports: [" walk "],
      preferences: { custom: { nested: true } },
      constraints: "weekdays",
    }),
  );
  expect(await saved.json()).toEqual({
    ok: true,
    profile: {
      goals: ["Hike", "recover"],
      sports: ["walk"],
      preferences: { custom: { nested: true } },
      constraints: ["weekdays"],
    },
  });
  const prepared = chat.prepareChatTurn(
    "t0195-wiring",
    "I prefer morning hikes",
  );
  const completed = await chat.completeChatTurn(prepared, {
    kind: "previous-failure",
    text: "Noted.",
    grounding: null,
  });
  expect(completed.messages.map((message) => message.role)).toEqual([
    "user",
    "assistant",
  ]);
  expect(db.prepare("select count(*) as n from semantic_memory").get()).toEqual(
    { n: 0 },
  );
  const beforeProfile = await (await profile.GET()).json();
  const invalidProfile = await profile.POST(request(null));
  expect(invalidProfile.status).toBe(500);
  expect(await invalidProfile.json()).toMatchObject({
    detail: { operation: "Save local Profile", errorClass: "TypeError" },
  });
  const malformedProfile = await profile.POST(
    new Request("http://localhost/api/profile", { method: "POST", body: "{" }),
  );
  expect(malformedProfile.status).toBe(400);
  expect(await malformedProfile.json()).toMatchObject({
    detail: {
      operation: "Read Profile save request",
      errorClass: "SyntaxError",
    },
  });
  expect(await (await profile.GET()).json()).toEqual(beforeProfile);
});
