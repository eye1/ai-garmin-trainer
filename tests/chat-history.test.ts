import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testTempDirectory } from "./temp-directory";

beforeEach(() => {
  vi.resetModules();
  process.env.DATABASE_PATH = join(
    testTempDirectory("trainer-chat-history-"),
    "test.sqlite",
  );
});
afterEach(async () => {
  const { getDatabase } = await import("../src/lib/db/connection");
  getDatabase().close();
});

describe("local chat history repository", () => {
  it("persists, bounds, and clears chronological chat messages", async () => {
    const repository = await import("./storage-fixture");

    repository.ensureConversation();
    repository.appendChatMessage({
      role: "user",
      content: "Analyze latest hike",
    });
    repository.appendChatMessage({
      role: "assistant",
      content: "Tool-grounded answer",
      grounding: {
        tool: "runMathAnalysis",
        activityId: "123456",
        activityName: "Vrh Zakotja",
        privacy: "normalized local analytics only",
      },
    });
    repository.appendChatMessage({
      role: "user",
      content: "What should I do tomorrow based on that?",
    });

    const recentTwo = repository.listRecentChatMessages(
      repository.DEFAULT_CONVERSATION_ID,
      2,
    );
    expect(recentTwo.map((message) => message.role)).toEqual([
      "assistant",
      "user",
    ]);
    expect(recentTwo[0].grounding?.tool).toBe("runMathAnalysis");
    expect(recentTwo[0].grounding?.activityName).toBe("Vrh Zakotja");

    expect(repository.deleteConversation()).toBe(true);
    expect(repository.listRecentChatMessages()).toEqual([]);
  });

  it("persists bounded assistant debug traces as valid JSON and loads older messages without traces", async () => {
    const repository = await import("./storage-fixture");

    repository.appendChatMessage({
      conversationId: "debug-chat",
      role: "assistant",
      content: "Plain older answer",
    });
    repository.appendChatMessage({
      conversationId: "debug-chat",
      role: "assistant",
      content: "Tool-grounded answer without raw debug prose",
      grounding: {
        tool: "runReadOnlySql",
        privacy: "normalized local analytics only",
        debugTrace: {
          schemaVersion: 1,
          capturedAt: "2026-07-24T12:00:00.000Z",
          provider: "deepseek",
          model: "deepseek-chat",
          userRequest: "Rank my most demanding activities",
          providerCalls: [
            {
              index: 1,
              purpose: "planner",
              toolCalls: [
                {
                  toolName: "runReadOnlySql",
                  input: { sql: "select " + "x".repeat(5000) },
                },
              ],
            },
          ],
          toolSteps: [
            {
              index: 1,
              tool: "runReadOnlySql",
              status: "succeeded",
              summary: "Returned bounded rows",
              result: { rows: [{ note: "y".repeat(5000) }] },
            },
          ],
          finalAnswer: "Final answer",
          caps: { string: 1200 },
          truncated: true,
        },
      },
    });

    const stored = repository.listRecentChatMessages("debug-chat", 5);
    expect(stored[0].grounding).toBeNull();
    expect(stored[1].grounding?.debugTrace?.schemaVersion).toBe(1);
    expect(stored[1].content).not.toContain("Tool step");
    const row = repository
      .getDatabase()
      .prepare(
        "select grounding_json as groundingJson from message where id = ?",
      )
      .get(stored[1].id) as { groundingJson: string };
    expect(() => JSON.parse(row.groundingJson)).not.toThrow();
    expect(row.groundingJson.length).toBeLessThanOrEqual(24000);
  });

  it("keeps optional failure diagnostics compatible with legacy rows and compaction without evicting the trace", async () => {
    const repository = await import("./storage-fixture");
    const { debugProviderCall, buildLlmDebugTrace } =
      await import("../src/lib/ai/debug-trace");
    const call = debugProviderCall({
      index: 1,
      purpose: "planner",
      failure: {
        category: "stream_interrupted",
        stage: "upstream_read",
        elapsedMs: 21,
        status: 200,
        requestId: "req-safe_1",
      },
    });
    for (const size of [0, 25000, 100000]) {
      const trace = buildLlmDebugTrace({
        userRequest: "Authored question",
        providerCalls: [call],
        toolSteps: [],
        finalAnswer: "Authored failure",
      });
      trace.providerCalls.push({
        index: 2,
        purpose: "planner",
        text: "x".repeat(size),
      });
      const saved = repository.appendChatMessage({
        conversationId: "diagnostic-cap",
        role: "assistant",
        content: "Authored failure",
        grounding: {
          tool: "runReadOnlySql",
          privacy: "synthetic",
          debugTrace: trace,
        },
      });
      const raw = repository
        .getDatabase()
        .prepare("select grounding_json as value from message where id=?")
        .get(saved.id) as { value: string };
      expect(raw.value.length).toBeLessThanOrEqual(24000);
      const readback = repository
        .listRecentChatMessages("diagnostic-cap")
        .find((m) => m.id === saved.id)!;
      expect(readback.grounding?.debugTrace?.providerCalls[0].failure).toEqual(
        call.failure,
      );
    }
    const trace = buildLlmDebugTrace({
      userRequest: "Authored question",
      providerCalls: [call],
      toolSteps: [],
      finalAnswer: "Authored failure",
    });
    trace.providerCalls[0].error = "x".repeat(30000);
    const saved = repository.appendChatMessage({
      conversationId: "diagnostic-cap",
      role: "assistant",
      content: "Authored failure",
      grounding: {
        tool: "runReadOnlySql",
        privacy: "synthetic",
        debugTrace: trace,
      },
    });
    const readback = repository
      .listRecentChatMessages("diagnostic-cap")
      .find((m) => m.id === saved.id)!;
    expect(readback.grounding?.debugTrace?.providerCalls[0].failure).toEqual(
      call.failure,
    );
    expect(readback.grounding?.debugTrace?.truncated).toBe(true);
  });

  it("retains every chronological call timing and known/unknown cache counter through long-turn pressure and reload", async () => {
    const repository = await import("./storage-fixture");
    const { debugProviderCall, buildLlmDebugTrace } =
      await import("../src/lib/ai/debug-trace");
    const calls = Array.from({ length: 30 }, (_, i) =>
      debugProviderCall({
        index: i + 1,
        purpose: i === 29 ? "final_synthesis" : "planner",
        elapsedMs: i * 113,
        tokenUsage:
          i % 2
            ? { inputTokens: 20000 + i, cacheReadTokens: 0, outputTokens: 100 }
            : { inputTokens: 20000 + i, outputTokens: 100 },
        toolCalls: [
          { toolName: "runReadOnlySql", input: { sql: "x".repeat(5000) } },
        ],
        text: "x".repeat(5000),
        ...(i === 28
          ? {
              error: "Authored failure",
              failure: {
                category: "stream_interrupted",
                stage: "generation" as const,
              },
            }
          : {}),
      }),
    );
    const trace = buildLlmDebugTrace({
      userRequest: "Authored long request",
      providerCalls: calls,
      toolSteps: [],
      finalAnswer: "Authored answer",
    });
    expect(trace.providerCalls).toHaveLength(30);
    const saved = repository.appendChatMessage({
      conversationId: "long-turn",
      role: "assistant",
      content: "Authored answer",
      grounding: { summary: "x".repeat(40000), debugTrace: trace },
    });
    const raw = repository
      .getDatabase()
      .prepare("select grounding_json as value from message where id=?")
      .get(saved.id) as { value: string };
    expect(raw.value.length).toBeLessThanOrEqual(24000);
    const readback =
      repository.listRecentChatMessages("long-turn")[0].grounding!.debugTrace!;
    expect(
      readback.providerCalls.map(
        ({ index, purpose, elapsedMs, tokenUsage, outcome }) => ({
          index,
          purpose,
          elapsedMs,
          tokenUsage,
          outcome,
        }),
      ),
    ).toEqual(
      calls.map(({ index, purpose, elapsedMs, tokenUsage, outcome }) => ({
        index,
        purpose,
        elapsedMs,
        tokenUsage,
        outcome,
      })),
    );
    expect(readback.providerCalls[28]).toMatchObject({
      outcome: "failed",
      failure: { category: "stream_interrupted" },
    });
    expect(readback.providerCalls[29].toolCalls?.[0].toolName).toBe(
      "runReadOnlySql",
    );
    expect(readback.providerCalls[0].tokenUsage).not.toHaveProperty(
      "cacheReadTokens",
    );
    expect(readback.providerCalls[1].tokenUsage!.cacheReadTokens).toBe(0);
    expect(readback.truncated).toBe(true);
  });

  it("reads historical checker failure diagnostics without changing their answer, reasons or saved bytes", async () => {
    const repository = await import("./storage-fixture");
    const refusal =
      "I could not validate the model's completion or its declared evidence.";
    const saved = repository.appendChatMessage({
      conversationId: "historical-checker",
      role: "assistant",
      content: refusal,
      grounding: {
        tool: "runReadOnlySql",
        privacy: "historical",
        debugTrace: {
          schemaVersion: 1,
          capturedAt: "2026-10-01T00:00:00.000Z",
          providerCalls: [
            {
              index: 1,
              purpose: "final_synthesis",
              toolCalls: [
                {
                  toolName: "completeTrainerTurn",
                  input: {
                    schemaValid: true,
                    declaredClaims: 12,
                    rejection: {
                      reason: "metric_step_required",
                      claimIndex: 0,
                    },
                    answerContent: "omitted",
                  },
                },
              ],
            },
          ],
          toolSteps: [],
          finalAnswer: refusal,
          finalAnswerSource: "deterministic_fallback",
          caps: { string: 1200 },
        },
      },
    });
    const bytes = () =>
      repository
        .getDatabase()
        .prepare("select grounding_json from message where id=?")
        .get(saved.id);
    const before = bytes();
    const history = repository.listRecentChatMessages("historical-checker");
    expect(history[0].content).toBe(refusal);
    expect(
      history[0].grounding?.debugTrace?.providerCalls[0].toolCalls?.[0].input,
    ).toMatchObject({
      declaredClaims: 12,
      rejection: { reason: "metric_step_required", claimIndex: 0 },
    });
    expect(history[0].grounding?.debugTrace?.finalAnswerSource).toBe(
      "deterministic_fallback",
    );
    expect(bytes()).toEqual(before);
  });

  it("keeps manual new-chat conversations separate without deleting existing transcript", async () => {
    const repository = await import("./storage-fixture");

    repository.appendChatMessage({
      conversationId: repository.DEFAULT_CONVERSATION_ID,
      role: "user",
      content: "Old transcript phrase from the default conversation",
    });
    repository.appendChatMessage({
      conversationId: "local-new-chat-test",
      role: "user",
      content: "Fresh conversation question",
    });

    expect(
      repository
        .listRecentChatMessages("local-new-chat-test")
        .map((message) => message.content),
    ).toEqual(["Fresh conversation question"]);
    expect(
      repository
        .listRecentChatMessages(repository.DEFAULT_CONVERSATION_ID)
        .map((message) => message.content),
    ).toEqual(["Old transcript phrase from the default conversation"]);
  });

  it("lists conversations by recent activity with deterministic first-message titles", async () => {
    const repository = await import("./storage-fixture");

    repository.createConversation({ id: "empty-chat", title: "New chat" });
    repository.appendChatMessage({
      conversationId: "first-chat",
      role: "user",
      content: "   Plan    a low intensity recovery ride after yesterday   ",
    });
    repository.appendChatMessage({
      conversationId: "second-chat",
      role: "user",
      content: "What was my most demanding hike this month?",
    });

    const summaries = repository.listConversations();
    expect(summaries.map((item) => item.id).slice(0, 3)).toEqual([
      "second-chat",
      "first-chat",
      "empty-chat",
    ]);
    expect(summaries.find((item) => item.id === "first-chat")?.title).toBe(
      "Plan a low intensity recovery ride after yester…",
    );
  });

  it("renames a conversation and preserves a manual generic title from first-message retitle", async () => {
    const repository = await import("./storage-fixture");

    repository.createConversation({ id: "rename-chat", title: "New chat" });
    const renamed = repository.renameConversation(
      "rename-chat",
      "   New    chat   ",
    );
    repository.appendChatMessage({
      conversationId: "rename-chat",
      role: "user",
      content: "This first user message should not replace a manual title",
    });

    expect(renamed?.title).toBe("New chat");
    expect(repository.getConversation("rename-chat")?.title).toBe("New chat");
    expect(
      repository
        .listRecentChatMessages("rename-chat")
        .map((item) => item.content),
    ).toEqual(["This first user message should not replace a manual title"]);
  });

  it("rejects empty renames and returns null when the target conversation is absent", async () => {
    const repository = await import("./storage-fixture");

    repository.createConversation({ id: "rename-present", title: "New chat" });

    expect(() =>
      repository.renameConversation("rename-present", "   "),
    ).toThrow("Conversation title cannot be empty");
    expect(
      repository.renameConversation("missing-chat", "Plan title"),
    ).toBeNull();
  });

  it("paginates display transcript history independently from recent grounding", async () => {
    const repository = await import("./storage-fixture");

    for (let index = 1; index <= 7; index += 1) {
      repository.appendChatMessage({
        conversationId: "paged-chat",
        role: index % 2 === 0 ? "assistant" : "user",
        content: `message ${index}`,
      });
    }

    const firstPage = repository.listChatMessagePage({
      conversationId: "paged-chat",
      limit: 3,
    });
    const secondPage = repository.listChatMessagePage({
      conversationId: "paged-chat",
      cursor: firstPage.nextCursor,
      limit: 3,
    });

    expect(firstPage.messages.map((message) => message.content)).toEqual([
      "message 5",
      "message 6",
      "message 7",
    ]);
    expect(secondPage.messages.map((message) => message.content)).toEqual([
      "message 2",
      "message 3",
      "message 4",
    ]);
    expect(repository.listRecentChatMessages("paged-chat", 2)).toHaveLength(2);
  });

  it("renames one conversation through the route while preserving messages and other local data", async () => {
    const repository = await import("./storage-fixture");
    const route =
      await import("../src/app/api/conversations/[conversationId]/route");

    repository.saveTrainerProfile({
      goals: ["Preserve this profile"],
      sports: ["hiking"],
      preferences: { coachingStyle: "direct" },
      constraints: ["no racing"],
    });
    repository.upsertActivities([
      {
        garminId: "garmin-preserved-rename-1",
        name: "Preserved local activity",
        sport: "hiking",
        startedAt: new Date("2026-07-16T06:00:00Z"),
        localDate: "2026-07-16",
        durationSec: 3600,
        distanceMeters: 8000,
        calories: 500,
        avgHeartRate: 140,
        maxHeartRate: 170,
        steps: 9000,
        elevationGainMeters: 700,
        elevationLossMeters: 700,
        trainingEffect: 3.1,
      },
    ]);
    repository.appendChatMessage({
      conversationId: "rename-route-chat",
      role: "user",
      content: "Keep this transcript during rename",
    });

    const response = await route.PATCH(
      new Request("http://local.test/api/conversations/rename-route-chat", {
        method: "PATCH",
        body: JSON.stringify({ title: "  Recovery    plan title  " }),
      }),
      { params: { conversationId: "rename-route-chat" } },
    );
    const payload = (await response.json()) as {
      conversation: { id: string; title: string };
    };

    expect(response.status).toBe(200);
    expect(payload.conversation).toMatchObject({
      id: "rename-route-chat",
      title: "Recovery plan title",
    });
    expect(
      repository
        .listRecentChatMessages("rename-route-chat")
        .map((message) => message.content),
    ).toEqual(["Keep this transcript during rename"]);
    expect(repository.getTrainerProfile().goals).toEqual([
      "Preserve this profile",
    ]);
    expect(repository.dataCounts().activities).toBe(1);

    repository.appendChatMessage({
      conversationId: "rename-route-chat",
      role: "assistant",
      content: "Completed answer after rename",
    });
    expect(repository.getConversation("rename-route-chat")?.title).toBe(
      "Recovery plan title",
    );
    expect(
      repository
        .listRecentChatMessages("rename-route-chat")
        .map((message) => message.content),
    ).toEqual([
      "Keep this transcript during rename",
      "Completed answer after rename",
    ]);
  });

  it("returns validation and not-found responses for route rename", async () => {
    const route =
      await import("../src/app/api/conversations/[conversationId]/route");

    const emptyResponse = await route.PATCH(
      new Request("http://local.test/api/conversations/missing-chat", {
        method: "PATCH",
        body: JSON.stringify({ title: "   " }),
      }),
      { params: { conversationId: "missing-chat" } },
    );
    const missingResponse = await route.PATCH(
      new Request("http://local.test/api/conversations/missing-chat", {
        method: "PATCH",
        body: JSON.stringify({ title: "Plan title" }),
      }),
      { params: { conversationId: "missing-chat" } },
    );

    expect(emptyResponse.status).toBe(400);
    expect(await emptyResponse.json()).toEqual({
      error: "Conversation title cannot be empty",
    });
    expect(missingResponse.status).toBe(404);
    expect(await missingResponse.json()).toEqual({
      error: "Conversation not found",
    });
  });

  it("deletes one conversation through the route while preserving other local data", async () => {
    const repository = await import("./storage-fixture");
    const route =
      await import("../src/app/api/conversations/[conversationId]/route");

    repository.saveTrainerProfile({
      goals: ["Preserve this profile"],
      sports: ["hiking"],
      preferences: { coachingStyle: "direct" },
      constraints: ["no racing"],
    });
    repository.upsertActivities([
      {
        garminId: "garmin-preserved-1",
        name: "Preserved local activity",
        sport: "hiking",
        startedAt: new Date("2026-07-16T06:00:00Z"),
        localDate: "2026-07-16",
        durationSec: 3600,
        distanceMeters: 8000,
        calories: 500,
        avgHeartRate: 140,
        maxHeartRate: 170,
        steps: 9000,
        elevationGainMeters: 700,
        elevationLossMeters: 700,
        trainingEffect: 3.1,
      },
    ]);
    const { seedLegacyMemory } = await import("./memory-fixture");
    seedLegacyMemory("preserved-memory", "confirmed", "Prefers morning hikes");
    const preservedMemory = repository
      .getDatabase()
      .prepare("select * from trainer_memory order by id")
      .all();
    repository.appendChatMessage({
      conversationId: "delete-chat",
      role: "user",
      content: "Delete only this transcript",
    });
    repository.appendChatMessage({
      conversationId: "keep-chat",
      role: "user",
      content: "Keep this transcript",
    });

    const response = await route.DELETE(
      new Request("http://local.test/api/conversations/delete-chat", {
        method: "DELETE",
      }),
      { params: { conversationId: "delete-chat" } },
    );
    const payload = (await response.json()) as {
      deleted: boolean;
      conversationId: string;
      nextConversationId: string;
      conversations: Array<{ id: string }>;
    };

    expect(payload).toMatchObject({
      deleted: true,
      conversationId: "delete-chat",
      nextConversationId: "keep-chat",
    });
    expect(payload.conversations.map((item) => item.id)).toEqual(["keep-chat"]);
    expect(repository.listRecentChatMessages("delete-chat")).toEqual([]);
    expect(
      repository
        .listRecentChatMessages("keep-chat")
        .map((message) => message.content),
    ).toEqual(["Keep this transcript"]);
    expect(repository.getTrainerProfile().goals).toEqual([
      "Preserve this profile",
    ]);
    expect(
      repository
        .getDatabase()
        .prepare("select * from trainer_memory order by id")
        .all(),
    ).toEqual(preservedMemory);
    expect(repository.dataCounts().activities).toBe(1);
  });
});
