import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { migrateDatabase } from "@/lib/db/migrations";
import {
  appendChatMessage,
  ensureConversation,
  listRecentChatMessages,
} from "@/lib/db/conversation-repository";
import type { ChatGrounding } from "@/lib/chat/contracts";

let db: Database.Database;
vi.mock("@/lib/db/connection", () => ({ getDatabase: () => db }));
beforeEach(() => {
  db = new Database(":memory:");
  migrateDatabase(db);
});
afterEach(() => db.close());

// Oversized grounding is compacted for storage. A failed mutation step is the
// reproduction of the failure, so it keeps its code/path/rule and full input.
it("keeps a failed mutation's detail and input when grounding is compacted", () => {
  ensureConversation("c1");
  const step = (index: number, tool: string, status: string) => ({
    index,
    tool,
    status: status as "succeeded" | "rejected",
    summary: "x".repeat(400),
    result: { rows: "y".repeat(3000) },
  });
  const input = {
    weekStart: "2026-11-30",
    assessments: [{ setId: "adapted" }],
  };
  const detail = { path: "assessments[0].items", rule: "must include all 9" };
  const grounding = {
    debugTrace: {
      schemaVersion: 1,
      capturedAt: "2026-11-30T12:00:00.000Z",
      userRequest: "q",
      providerCalls: [],
      finalAnswer: "a",
      caps: {},
      toolSteps: [
        ...Array.from({ length: 6 }, (_, i) =>
          step(i + 1, "getWeeklyKpis", "succeeded"),
        ),
        {
          ...step(7, "saveWeeklyKpis", "rejected"),
          reason: "invalid_kpi_content",
          detail,
          validatedInput: input,
        },
      ],
    },
  } as unknown as ChatGrounding;
  appendChatMessage({
    conversationId: "c1",
    role: "assistant",
    content: "reply",
    grounding,
  });
  const stored = listRecentChatMessages("c1", 5).at(-1)!.grounding!;
  const kept = stored.debugTrace!.toolSteps;
  expect(kept.map((s) => s.index)).toEqual([1, 2, 3, 4, 7]);
  expect(kept.at(-1)).toMatchObject({
    tool: "saveWeeklyKpis",
    status: "rejected",
    reason: "invalid_kpi_content",
    detail,
    validatedInput: input,
  });
});
