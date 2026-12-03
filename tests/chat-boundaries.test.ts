import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredChatMessage, ChatGrounding } from "@/lib/chat/contracts";
import type { OrchestrateTrainerChatResult } from "@/lib/ai/orchestrator";
import type { ComposedTrainerChatInput } from "@/lib/ai/composition";
import { fallbackLlmDebugTrace } from "@/lib/ai/debug-trace";

const f = vi.hoisted(() => ({
  messages: [] as StoredChatMessage[],
  order: [] as string[],
  debug: true,
  titleClaim: vi.fn(),
  titleGenerate: vi.fn(),
  titleFinish: vi.fn(),
  afterCallbacks: [] as (() => Promise<void>)[],
  selected: vi.fn(),
  context: vi.fn(),
  weeklyContext: vi.fn(),
  preloadPlan: vi.fn(() => ({ plan: null, stale: false, staleAfterDays: 60 })),
  weeklyRead: vi.fn((weekStart: string) => ({ weekStart, record: null })),
  weeklyKpis: vi.fn((weekStart: string) => ({
    weekStart,
    revision: null,
    timeZone: null,
    originalId: null,
    latestId: null,
    reviewDefinedId: null,
    complete: true,
    sets: [],
    assessments: [],
    availableSets: [],
  })),
  bindWeekly: vi.fn(),
  search: vi.fn(),
  memory: vi.fn(),
  counts: vi.fn(),
  details: vi.fn(),
  orchestrate:
    vi.fn<
      (input: ComposedTrainerChatInput) => Promise<OrchestrateTrainerChatResult>
    >(),
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (callback: () => Promise<void>) => f.afterCallbacks.push(callback),
}));
vi.mock("@/lib/chat/title-adapter", () => ({
  generateConversationTitle: f.titleGenerate,
}));
vi.mock("@/lib/weekly/composition", () => ({
  weekly: {
    context: f.weeklyContext,
    bindDisplayed: f.bindWeekly,
    read: f.weeklyRead,
    readKpis: f.weeklyKpis,
  },
}));
vi.mock("@/lib/env", async (original) => ({
  ...(await original<typeof import("@/lib/env")>()),
  isLlmDebugTraceEnabled: () => f.debug,
}));
vi.mock("@/lib/model-settings/composition", () => ({
  selectedTrainerModel: f.selected,
}));
vi.mock("@/lib/ai/composition", () => ({
  orchestrateTrainerChat: f.orchestrate,
}));
vi.mock("@/lib/ai/context", async (original) => ({
  ...(await original<typeof import("@/lib/ai/context")>()),
  buildTrainerContext: f.context,
}));
vi.mock("@/lib/db/connection", () => ({
  getDatabase: () => {
    throw new Error("Unexpected SQLite access in a mocked storage test.");
  },
}));
vi.mock("@/lib/db/import-summary-repository", async (original) => ({
  ...(await original<typeof import("@/lib/db/import-summary-repository")>()),
  dataCounts: f.counts,
}));
vi.mock("@/lib/db/activity-detail-repository", async (original) => ({
  ...(await original<typeof import("@/lib/db/activity-detail-repository")>()),
  listActivityDetailAvailability: f.details,
}));
vi.mock("@/lib/db/activity-repository", async (original) => ({
  ...(await original<typeof import("@/lib/db/activity-repository")>()),
  listRecentActivities: () => {
    f.order.push("activities");
    return [];
  },
}));
vi.mock("@/lib/db/daily-health-repository", async (original) => ({
  ...(await original<typeof import("@/lib/db/daily-health-repository")>()),
  listTrainerRecoveryPreview: () => {
    f.order.push("health");
    return [];
  },
}));
vi.mock("@/lib/db/profile-repository", () => ({
  getTrainerProfile: () => {
    f.order.push("profile");
    return null;
  },
}));
vi.mock("@/lib/db/athlete-baseline-repository", () => ({
  getGarminAthleteBaseline: () => {
    f.order.push("athlete");
    return null;
  },
}));
vi.mock("@/lib/db/body-metrics-repository", () => ({
  getGarminBodyMetrics: () => {
    f.order.push("body");
    return null;
  },
}));
vi.mock("@/lib/training-plan/composition", () => ({
  readCompleteTrainingPlan: f.preloadPlan,
  trainingPlanStatus: () => {
    f.order.push("plan");
    return null;
  },
}));
vi.mock("@/lib/memory/composition", () => ({
  trainerMemoryStore: () => ({ search: f.search, addCompletedTurn: f.memory }),
}));
vi.mock("@/lib/db/conversation-lifecycle", () => ({
  clearConversationHistory: vi.fn(),
}));
vi.mock("@/lib/db/conversation-history", async () => {
  const store = await import("@/lib/db/conversation-repository");
  return {
    conversationHistory: {
      admit(conversationId: string, content: string) {
        const userRecord = store.appendChatMessage({
          conversationId,
          role: "user",
          content,
        });
        return {
          userRecord,
          admission: {
            turnId: userRecord.id,
            conversationId,
            sourceAdmissionSeq: 0,
            privacyGeneration: 0,
          },
        };
      },
      complete(
        admission: { conversationId: string },
        answer: { content: string; grounding: ChatGrounding | null },
      ) {
        return store.appendChatMessage({
          conversationId: admission.conversationId,
          role: "assistant",
          ...answer,
        });
      },
      assertCurrent: vi.fn(),
      abandon: vi.fn(),
      reserveCompaction: () => false,
      publish: () => false,
      read() {
        throw new Error(
          "Legacy characterization must not request qualified replay",
        );
      },
    },
  };
});
vi.mock("@/lib/db/conversation-repository", () => ({
  claimConversationTitle: f.titleClaim,
  finishConversationTitle: f.titleFinish,
  conversationTitlePending: () => false,
  manualTitleCandidate: () => null,
  claimManualConversationTitle: () => false,
  getConversation: () => null,
  safeConversationId: (value?: string) => value?.trim() || "default",
  ensureConversation: () => {
    f.order.push("ensure");
  },
  listRecentChatMessages: (id: string, limit: number) => {
    f.order.push(`history:${limit}`);
    return f.messages.filter((m) => m.conversationId === id).slice(-limit);
  },
  appendChatMessage: (
    input: Omit<StoredChatMessage, "id" | "createdAt" | "grounding"> & {
      grounding?: ChatGrounding | null;
    },
  ) => {
    f.order.push(`save:${input.role}`);
    const message = {
      ...input,
      grounding: input.grounding ?? null,
      id: String(f.messages.length),
      createdAt: new Date("2026-09-21T10:00:00Z"),
    };
    f.messages.push(message);
    return message;
  },
}));

const counters = { modelCalls: 2, toolsSucceeded: 1, toolsUnsuccessful: 0 };
const debugTrace = fallbackLlmDebugTrace({
  userRequest: "hello",
  finalAnswer: "answer",
  reason: "characterization",
  provider: "deepseek",
  model: "deepseek-chat",
});
const result = (): OrchestrateTrainerChatResult => ({
  text: "Answer  with\nwhitespace. ",
  grounding: { summary: "local facts" },
  toolSteps: [],
  providerCalls: 2,
  progressCounters: counters,
  debugTrace,
});
function seedFailure() {
  f.messages.push({
    id: "previous",
    conversationId: "default",
    role: "assistant",
    content: "old answer",
    createdAt: new Date("2026-09-20T10:00:00Z"),
    grounding: {
      debugTrace,
      toolSteps: [
        {
          index: 1,
          tool: "providerToolSelection",
          status: "rejected",
          reason: "multiple_tool_calls",
          summary: "multiple",
          privacy: "no tools",
        },
      ],
    },
  });
}
async function post(body: object, signal?: AbortSignal) {
  const { POST } = await import("@/app/api/chat/route");
  return POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      body: JSON.stringify(body),
      signal,
    }),
  );
}
type Event = { type: string; textDelta?: string; [key: string]: unknown };
async function events(response: Response): Promise<Event[]> {
  return (await response.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Event);
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  f.messages = [];
  f.order = [];
  f.debug = true;
  f.titleClaim.mockReturnValue(false);
  f.titleGenerate.mockResolvedValue(null);
  f.afterCallbacks = [];
  f.weeklyContext.mockReturnValue(null);
  f.selected.mockImplementation(() => {
    f.order.push("select");
    return { model: "model", provider: "deepseek", modelName: "deepseek-chat" };
  });
  f.counts.mockImplementation(() => {
    f.order.push("counts");
    return {
      activities: 3,
      healthDays: 4,
      detailCoverage: {
        terminal: 1,
        total: 3,
        available: 1,
        partial: 0,
        unsupported: 0,
        pending: 2,
        retryableFailures: 0,
      },
    };
  });
  f.details.mockReturnValue([]);
  f.search.mockImplementation(async () => {
    f.order.push("search");
    return [];
  });
  f.context.mockImplementation(() => {
    f.order.push("context");
    return "bounded context";
  });
  f.memory.mockImplementation(async () => {
    f.order.push("memory");
  });
  f.orchestrate.mockImplementation(async (input) => {
    f.order.push("generate");
    input.onStatus?.("Working", counters);
    return result();
  });
});

describe("chat application production wiring", () => {
  it("transports validated device calendar without binding assistant proposal authority", async () => {
    expect(
      (await post({ message: "Draft", timeZone: "invalid-zone" })).status,
    ).toBe(400);
    expect(f.messages).toHaveLength(0);
    f.weeklyContext.mockReturnValue({ calendar: { weekStart: "2026-09-21" } });
    expect(
      (await post({ message: "Draft", timeZone: "Europe/Zagreb" })).status,
    ).toBe(200);
    expect(f.orchestrate.mock.calls[0][0]).toMatchObject({
      weeklyTurn: {
        conversationId: "default",
        turnId: "0",
        previousAssistantId: null,
        timeZone: "Europe/Zagreb",
      },
    });
    expect(f.orchestrate.mock.calls[0][0].system).toHaveProperty(
      "context",
      expect.stringContaining("device-local"),
    );
    expect(f.bindWeekly).not.toHaveBeenCalled();
    expect(f.orchestrate.mock.calls[0][0].system).toHaveProperty(
      "context",
      expect.not.stringContaining("exact pending draft"),
    );
  });
  it("preloads full planning context for ordinary turns without an intent classifier or fake tools", async () => {
    expect(
      (await post({ message: "How should I breathe?", timeZone: "UTC" }))
        .status,
    ).toBe(200);
    expect(f.preloadPlan).toHaveBeenCalledTimes(1);
    expect(f.weeklyRead).toHaveBeenCalledTimes(2);
    expect(f.weeklyKpis).toHaveBeenCalledTimes(2);
    expect(f.orchestrate.mock.calls[0][0].planningPreload).toMatchObject({
      source: "foreground_preload",
      trainingPlan: { status: "complete", value: { plan: null } },
    });
    expect((await post({ message: "Thanks", timeZone: "UTC" })).status).toBe(
      200,
    );
    expect(f.preloadPlan).toHaveBeenCalledTimes(2);
    expect(f.weeklyRead).toHaveBeenCalledTimes(4);
  });

  it("imports composition without selecting providers, reading storage or initializing memory", async () => {
    await import("@/lib/chat/composition");
    await import("@/lib/chat/conversation-composition");
    expect(f.order).toEqual([]);
    expect(f.selected).not.toHaveBeenCalled();
    expect(f.search).not.toHaveBeenCalled();
    expect(f.memory).not.toHaveBeenCalled();
    expect(f.counts).not.toHaveBeenCalled();
  });
  it("loads bounded context and generates without completion, then commits once", async () => {
    const { prepareChatTurn, generateChatTurn, completeChatTurn } =
      await import("@/lib/chat/composition");
    const turn = prepareChatTurn("default", "hello");
    const progress = vi.fn();
    const answer = await generateChatTurn(turn, {
      debugTraceEnabled: true,
      onStatus: progress,
    });
    expect(answer).toMatchObject({
      kind: "generated",
      text: result().text,
      toolEvidence: result().grounding,
      progressCounters: counters,
    });
    expect(progress).toHaveBeenCalledWith("Working", counters);
    expect(f.messages.map((m) => m.role)).toEqual(["user"]);
    expect(f.memory).not.toHaveBeenCalled();
    expect(f.orchestrate).toHaveBeenCalledWith(
      expect.objectContaining({
        userRequest: "hello",
        debug: { enabled: true, provider: "deepseek", model: "deepseek-chat" },
        system: expect.objectContaining({
          context: expect.stringContaining(
            "Imported data counts: 3 activities, 4 daily health records",
          ),
        }),
      }),
    );
    expect(f.context).toHaveBeenCalledWith(
      expect.objectContaining({
        recentMessages: ["user: hello"],
        currentDate: expect.any(Date),
        retrievedMemories: [],
      }),
    );
    f.memory.mockRejectedValueOnce(new Error("memory offline"));
    const completed = await completeChatTurn(turn, answer);
    expect(completed.assistantRecord).toBe(f.messages[1]);
    expect(completed.messages).toEqual(f.messages);
    expect(f.order.slice(-2)).toEqual(["save:assistant", "history:40"]);
  });

  it.each([
    "what happened",
    "why?",
    "Explain in another language",
    "How should I breathe?",
  ])(
    "passes prior failure facts without keyword bypass: %s",
    async (message) => {
      const { prepareChatTurn, generateChatTurn, completeChatTurn } =
        await import("@/lib/chat/composition");
      seedFailure();
      const previous = f.messages[0].grounding;
      const turn = prepareChatTurn("default", message);
      const answer = await generateChatTurn(turn, { debugTraceEnabled: true });
      expect(answer.kind).toBe("generated");
      expect(f.selected).toHaveBeenCalledOnce();
      expect(f.counts).toHaveBeenCalledOnce();
      expect(f.orchestrate).toHaveBeenCalledWith(
        expect.objectContaining({
          turnContext: {
            currentDate: new Date().toISOString().slice(0, 10),
            previousFailures: previous?.toolSteps?.map(
              ({ tool, status, reason, summary }) => ({
                tool,
                status,
                reason,
                summary,
              }),
            ),
          },
        }),
      );
      expect(f.messages).toHaveLength(2);
      const { assistantRecord } = await completeChatTurn(turn, answer);
      expect(assistantRecord.grounding?.debugTrace).toEqual(debugTrace);
      expect(assistantRecord.grounding?.toolSteps).toBeUndefined();
    },
  );

  it("propagates generation failure without committing or swallowing it", async () => {
    const { prepareChatTurn, generateChatTurn } =
      await import("@/lib/chat/composition");
    const turn = prepareChatTurn("default", "hello");
    f.orchestrate.mockRejectedValueOnce(new Error("generation failed"));
    await expect(
      generateChatTurn(turn, { debugTraceEnabled: false }),
    ).rejects.toThrow("generation failed");
    expect(f.messages).toHaveLength(1);
    expect(f.memory).not.toHaveBeenCalled();
  });
});

describe("chat delivery compatibility (real route/application wiring)", () => {
  it.each([false, true])(
    "finishes answer delivery with an unresolved owned title operation (stream=%s)",
    async (stream) => {
      const gate = deferred();
      f.titleClaim.mockReturnValue(true);
      f.titleGenerate.mockImplementation(async () => {
        await gate.promise;
        return "Generated title";
      });
      const response = await post({ message: "hello", stream });
      expect(response.status).toBe(200);
      expect(response.headers.get("x-chat-title-pending")).toBe("true");
      expect(f.afterCallbacks).toHaveLength(1);
      const completion = f.afterCallbacks[0]();
      const body = await response.text();
      expect(body).toContain(stream ? '"type":"done"' : '"assistant"');
      expect(f.messages.map((message) => message.role)).toEqual([
        "user",
        "assistant",
      ]);
      expect(f.titleFinish).not.toHaveBeenCalled();
      gate.resolve();
      await completion;
      expect(f.titleFinish).toHaveBeenCalledWith(
        f.messages[0],
        "Generated title",
      );
    },
  );

  it("does not schedule a title for a rejected blank request", async () => {
    expect((await post({ message: "   " })).status).toBe(400);
    expect(f.titleClaim).not.toHaveBeenCalled();
    expect(f.afterCallbacks).toHaveLength(0);
  });

  it("reads fresh context without invoking a never-settling semantic retriever", async () => {
    f.search.mockImplementationOnce(() => new Promise<never>(() => {}));
    const response = await post({ message: "hello" });
    expect(response.status).toBe(200);
    expect(f.search).not.toHaveBeenCalled();
    expect(f.order.slice(5, 11)).toEqual([
      "activities",
      "health",
      "profile",
      "athlete",
      "body",
      "plan",
    ]);
  });
  it.each([false, true])(
    "preserves completion, counters and context counts: stream=%s",
    async (stream) => {
      const response = await post({ message: "hello", stream });
      expect(response.status).toBe(200);
      expect(f.search).not.toHaveBeenCalled();
      expect(f.details).toHaveBeenCalledWith(12);
      const payload = stream ? await events(response) : await response.json();
      expect(f.order).toEqual([
        "ensure",
        "history:40",
        "save:user",
        "select",
        "counts",
        "activities",
        "health",
        "profile",
        "athlete",
        "body",
        "plan",
        "context",
        "generate",
        "save:assistant",
        "history:40",
      ]);
      expect(f.messages).toHaveLength(2);
      expect(f.memory).not.toHaveBeenCalled();
      if (stream) {
        expect(response.headers.get("content-type")).toBe(
          "application/x-ndjson; charset=utf-8",
        );
        expect(response.headers.get("cache-control")).toBe("no-store");
        const list = payload as Event[];
        expect(list.map((e) => e.type)).toEqual([
          "start",
          "status",
          "status",
          "metadata",
          "status",
          "delta",
          "delta",
          "delta",
          "done",
        ]);
        expect(
          list
            .filter((e) => e.type === "delta")
            .map((e) => e.textDelta)
            .join(""),
        ).toBe(result().text);
        expect(list[3]).toEqual({
          type: "metadata",
          grounding: { summary: "local facts" },
        });
        expect(list[4]).toMatchObject({ counters });
        expect(list.at(-1)).toMatchObject({
          contextWindow: 2,
          historyLimit: 40,
          memoryProposal: { status: "none" },
          assistantMessage: { grounding: { debugTrace } },
        });
      } else {
        expect(payload).toMatchObject({
          contextWindow: 1,
          historyLimit: 40,
          toolEvidence: { summary: "local facts" },
          toolSteps: [],
          memoryProposal: { status: "none" },
          assistant: {
            content: result().text,
            createdAt: "2026-09-21T10:00:00.000Z",
            grounding: { debugTrace },
          },
        });
      }
    },
  );

  it.each([false, true])(
    "generates prior-failure follow-ups through the ordinary delivery path: stream=%s",
    async (stream) => {
      seedFailure();
      const response = await post({ message: "why?", stream });
      const payload = stream ? await events(response) : await response.json();
      expect(f.selected).toHaveBeenCalledOnce();
      expect(f.search).not.toHaveBeenCalled();
      expect(f.orchestrate).toHaveBeenCalledOnce();
      expect(
        f.orchestrate.mock.calls[0][0].turnContext?.previousFailures?.[0],
      ).toMatchObject({ reason: "multiple_tool_calls" });
      expect(f.messages.at(-1)?.content).toBe(result().text);
      expect(f.memory).not.toHaveBeenCalled();
      if (stream) {
        expect((payload as Event[]).some((e) => e.type === "metadata")).toBe(
          true,
        );
        expect((payload as Event[]).at(-1)).toMatchObject({
          contextWindow: 3,
          assistantMessage: { grounding: { debugTrace } },
        });
      } else {
        expect(payload).toMatchObject({
          contextWindow: 2,
          toolEvidence: result().grounding,
          toolSteps: [],
        });
      }
    },
  );

  it.each([false, true])(
    "hides serialized traces when disabled without changing tool evidence: stream=%s",
    async (stream) => {
      f.debug = false;
      seedFailure();
      const response = await post({ message: "why?", stream });
      const payload = stream ? await events(response) : await response.json();
      if (stream) {
        expect(JSON.stringify(payload)).not.toContain("debugTrace");
      } else {
        expect(payload.assistant.grounding).not.toHaveProperty("debugTrace");
        expect(
          payload.messages.every(
            (m: { grounding: ChatGrounding | null }) =>
              !m.grounding?.debugTrace,
          ),
        ).toBe(true);
        expect(payload.toolEvidence).toEqual(result().grounding);
      }
    },
  );

  it.each([false, true])(
    "tolerates memory search/ingestion failure: stream=%s",
    async (stream) => {
      f.search.mockRejectedValueOnce(new Error("search failed"));
      f.memory.mockRejectedValueOnce(new Error("memory failed"));
      const response = await post({ message: "hello", stream });
      const payload = stream ? await events(response) : await response.json();
      expect(f.context).toHaveBeenCalledWith(
        expect.objectContaining({ retrievedMemories: [] }),
      );
      expect(f.messages).toHaveLength(2);
      expect(
        stream ? (payload as Event[]).at(-1)?.type : payload.assistant.content,
      ).toBe(stream ? "done" : result().text);
    },
  );

  it.each(["select", "context", "orchestrator"])(
    "preserves %s failures after user persistence in both modes",
    async (stage) => {
      for (const stream of [false, true]) {
        f.messages = [];
        const error = new Error(
          stage === "select"
            ? "Missing provider API key"
            : "private internal detail",
        );
        if (stage === "select")
          f.selected.mockImplementationOnce(() => {
            throw error;
          });
        if (stage === "context")
          f.counts.mockImplementationOnce(() => {
            throw error;
          });
        if (stage === "orchestrator")
          f.orchestrate.mockRejectedValueOnce(error);
        const response = await post({ message: "hello", stream });
        const operation =
          stage === "select"
            ? "Select chat model"
            : stage === "context"
              ? "Read local chat context"
              : "Generate chat answer";
        const expected = `${operation} failed (Error). Check saved conversation state before retrying.`;
        expect(expected).not.toContain(error.message);
        if (stream) {
          const list = await events(response);
          expect(list.map((e) => e.type)).toEqual(["start", "status", "error"]);
          expect(list.at(-1)).toEqual({
            type: "error",
            code: "chat_failed",
            message: expected,
            retryable: true,
          });
        } else {
          expect(response.status).toBe(500);
          expect(await response.json()).toEqual({ error: expected });
        }
        expect(f.messages.map((m) => m.role)).toEqual(["user"]);
        expect(f.memory).not.toHaveBeenCalled();
      }
    },
  );

  it("retains direct-message precedence, SDK text extraction and empty rejection", async () => {
    expect(
      (
        await post({
          message: "  ",
          messages: [{ parts: [{ type: "text", text: "ignored" }] }],
        })
      ).status,
    ).toBe(400);
    expect(f.messages).toEqual([]);
    await post({
      message: " direct ",
      messages: [{ parts: [{ type: "text", text: "ignored" }] }],
    });
    expect(f.messages[0].content).toBe("direct");
    await post({
      messages: [
        { parts: [{ type: "text", text: "old" }] },
        {
          parts: [
            { type: "text", text: "new" },
            { type: "file" },
            { type: "text", text: "text" },
          ],
        },
      ],
    });
    expect(f.messages[2].content).toBe("new  text");
  });

  it("observes abort after generation without cancelling provider work or persisting an assistant", async () => {
    const gate = deferred();
    const started = deferred();
    const abort = new AbortController();
    f.orchestrate.mockImplementationOnce(async () => {
      started.resolve();
      await gate.promise;
      return result();
    });
    const response = await post(
      { message: "hello", stream: true },
      abort.signal,
    );
    await started.promise;
    abort.abort();
    gate.resolve();
    const list = await events(response);
    expect(list.map((e) => e.type)).toEqual([
      "start",
      "status",
      "metadata",
      "status",
      "error",
    ]);
    expect(list.at(-1)).toMatchObject({
      code: "aborted",
      message:
        "Chat stream stopped before a complete assistant answer was persisted.",
      retryable: true,
    });
    expect(f.orchestrate).toHaveBeenCalledOnce();
    expect(f.messages.map((m) => m.role)).toEqual(["user"]);
    expect(f.memory).not.toHaveBeenCalled();
  });

  it.each([1, 3])(
    "checks abort after delta %s, including immediately before persistence",
    async (stopAt) => {
      const abort = new AbortController();
      const encode = TextEncoder.prototype.encode;
      let deltas = 0;
      const spy = vi
        .spyOn(TextEncoder.prototype, "encode")
        .mockImplementation(function (this: TextEncoder, text) {
          if (text?.startsWith('{"type":"delta"') && ++deltas === stopAt)
            abort.abort();
          return encode.call(this, text);
        });
      try {
        const list = await events(
          await post({ message: "hello", stream: true }, abort.signal),
        );
        expect(list.filter((e) => e.type === "delta")).toHaveLength(stopAt);
        expect(list.at(-1)).toMatchObject({ type: "error", code: "aborted" });
        expect(f.messages.map((m) => m.role)).toEqual(["user"]);
        expect(f.memory).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each(["", "   "])(
    "retains empty/whitespace final delta fallback: %j",
    async (text) => {
      f.orchestrate.mockResolvedValueOnce({ ...result(), text });
      const list = await events(await post({ message: "hello", stream: true }));
      expect(list.filter((e) => e.type === "delta")).toEqual([
        { type: "delta", textDelta: text },
      ]);
      expect(f.messages.at(-1)?.content).toBe(text);
    },
  );

  it("does not short-circuit an ordinary follow-up to a failed answer", async () => {
    seedFailure();
    await post({ message: "Please try again" });
    expect(f.orchestrate).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "delivers without invoking never-settling legacy ingestion: stream=%s",
    async (stream) => {
      f.memory.mockImplementationOnce(() => new Promise<never>(() => {}));
      const response = await post({ message: "hello", stream });
      if (stream) expect((await events(response)).at(-1)?.type).toBe("done");
      else expect(await response.json()).toHaveProperty("assistant");
      expect(f.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
      expect(f.memory).not.toHaveBeenCalled();
      expect(f.search).not.toHaveBeenCalled();
      expect(f.order.at(-1)).toBe("history:40");
    },
  );
});
