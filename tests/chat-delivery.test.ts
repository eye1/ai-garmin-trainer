import { beforeEach, expect, it, vi } from "vitest";
import type { ChatTurnAnswer, PreparedChatTurn } from "@/lib/chat/turn";
import type { StoredChatMessage } from "@/lib/chat/contracts";
import { conversationInterruption } from "@/lib/chat/conversation-interruption";

const f = vi.hoisted(() => ({
  generate: vi.fn(),
  complete: vi.fn(),
  order: [] as string[],
}));
vi.mock("@/lib/chat/composition", () => ({
  generateChatTurn: f.generate,
  completeChatTurn: f.complete,
}));
vi.mock("@/lib/chat/context", () => ({
  activeTranscriptContext: (messages: StoredChatMessage[]) =>
    messages.map((m) => m.content),
}));
import {
  cancelChannelTurn,
  openChatChannel,
  startChannelTurn,
} from "@/app/api/chat/channel";
import {
  jsonResponse,
  safeChatFailureMessage,
  streamingResponse,
} from "@/app/api/chat/delivery";

const userRecord: StoredChatMessage = {
  id: "u",
  conversationId: "c",
  role: "user",
  content: "hello",
  grounding: null,
  createdAt: new Date("2026-09-21T10:00:00Z"),
};
const turn: PreparedChatTurn = {
  conversationId: "c",
  latestMessage: "hello",
  previousMessages: [],
  userRecord,
};
const answer: ChatTurnAnswer = {
  kind: "generated",
  text: "first second",
  grounding: { summary: "safe" },
  toolEvidence: { summary: "safe" },
  toolSteps: [],
  progressCounters: { modelCalls: 1, toolsSucceeded: 0, toolsUnsuccessful: 0 },
};
const assistantRecord: StoredChatMessage = {
  ...userRecord,
  id: "a",
  role: "assistant",
  content: answer.text,
  grounding: answer.grounding,
};

beforeEach(() => {
  vi.clearAllMocks();
  f.order = [];
  f.generate.mockImplementation(async () => {
    f.order.push("generate");
    return answer;
  });
  f.complete.mockImplementation(async () => {
    f.order.push("complete");
    return { assistantRecord, messages: [userRecord, assistantRecord] };
  });
});

async function eventsFromChannel(signal = new AbortController().signal) {
  const reader = openChatChannel(signal).body!.getReader();
  const decoder = new TextDecoder();
  const next = async () => {
    const { value, done } = await reader.read();
    if (done) return null;
    return JSON.parse(decoder.decode(value));
  };
  const { channelId } = await next();
  return { channelId: channelId as string, next, close: () => reader.cancel() };
}

it("runs eight turns on one channel and routes completion, cancellation and failure without mixing chats", async () => {
  const channel = await eventsFromChannel();
  const pending = new Map<
    string,
    { resolve: () => void; fail: () => void; signal: AbortSignal }
  >();
  const releases = Array.from({ length: 8 }, () => vi.fn());
  f.generate.mockImplementation(
    (input: PreparedChatTurn, { signal }: { signal: AbortSignal }) =>
      new Promise<ChatTurnAnswer>((resolve, reject) => {
        pending.set(input.conversationId, {
          resolve: () =>
            resolve({ ...answer, text: `Answer ${input.conversationId}` }),
          fail: () => reject(new Error("synthetic_failure")),
          signal,
        });
      }),
  );
  f.complete.mockImplementation(
    async (input: PreparedChatTurn, result: ChatTurnAnswer) => ({
      assistantRecord: {
        ...assistantRecord,
        conversationId: input.conversationId,
        content: result.text,
      },
      messages: [],
    }),
  );
  try {
    for (const [index, abandon] of releases.entries()) {
      const conversationId = `c-${index}`;
      expect(
        startChannelTurn(
          channel.channelId,
          `t-${index}`,
          () => ({
            ...turn,
            conversationId,
            abandon,
            userRecord: { ...userRecord, conversationId, id: `u-${index}` },
          }),
          false,
        ),
      ).toBeDefined();
    }
    expect(pending.size).toBe(8);
    expect(
      startChannelTurn(
        channel.channelId,
        "t-0",
        () => {
          throw new Error("must not prepare twice");
        },
        false,
      ),
    ).toBeUndefined();
    cancelChannelTurn("not-the-owner", "t-0");
    expect(pending.get("c-0")!.signal.aborted).toBe(false);
    cancelChannelTurn(channel.channelId, "t-0");
    expect(pending.get("c-0")!.signal.aborted).toBe(true);
    expect(releases[0]).toHaveBeenCalled();
    pending.get("c-0")!.resolve();
    pending.get("c-2")!.fail();
    for (const index of [7, 1, 6, 3, 5, 4]) {
      expect(pending.get(`c-${index}`)!.signal.aborted).toBe(false);
      pending.get(`c-${index}`)!.resolve();
    }
    const terminals = [];
    while (terminals.length < 8) {
      const frame = await channel.next();
      expect(frame).not.toBeNull();
      if (frame.type !== "turn") continue;
      expect(frame.turnId).toBe(frame.conversationId.replace(/^c/, "t"));
      if (["done", "error"].includes(frame.event.type)) terminals.push(frame);
    }
    expect(
      terminals.map((frame) => [
        frame.conversationId,
        frame.event.code ?? frame.event.assistantMessage.content,
      ]),
    ).toEqual([
      ["c-0", "aborted"],
      ["c-2", "chat_failed"],
      ["c-7", "Answer c-7"],
      ["c-1", "Answer c-1"],
      ["c-6", "Answer c-6"],
      ["c-3", "Answer c-3"],
      ["c-5", "Answer c-5"],
      ["c-4", "Answer c-4"],
    ]);
    const replay = vi.fn(() => turn);
    expect(
      startChannelTurn(channel.channelId, "t-0", replay, false),
    ).toBeUndefined();
    expect(
      startChannelTurn(channel.channelId, "t-7", replay, false),
    ).toBeUndefined();
    expect(replay).not.toHaveBeenCalled();
    expect(f.complete).toHaveBeenCalledTimes(6);
  } finally {
    await channel.close();
  }
});

it.each(["read-cancel", "request-abort"])(
  "releases only the disconnected channel's admissions (%s)",
  async (mode) => {
    const abort = new AbortController();
    const lost = await eventsFromChannel(abort.signal);
    const live = await eventsFromChannel();
    const abandonLost = vi.fn();
    const abandonLive = vi.fn();
    const signals: AbortSignal[] = [];
    f.generate.mockImplementation(
      (_turn, { signal }: { signal: AbortSignal }) => {
        signals.push(signal);
        return new Promise<ChatTurnAnswer>((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        );
      },
    );
    startChannelTurn(
      lost.channelId,
      "first",
      () => ({ ...turn, abandon: abandonLost }),
      false,
    );
    startChannelTurn(
      live.channelId,
      "second",
      () => ({ ...turn, abandon: abandonLive }),
      false,
    );
    try {
      if (mode === "request-abort") abort.abort();
      else await lost.close();
      expect(abandonLost).toHaveBeenCalled();
      expect(abandonLive).not.toHaveBeenCalled();
      expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
      expect(
        startChannelTurn(
          lost.channelId,
          "late",
          () => {
            throw new Error("must not prepare while disconnected");
          },
          false,
        ),
      ).toBeUndefined();
      expect(f.complete).not.toHaveBeenCalled();
    } finally {
      await live.close();
    }
  },
);

it("reports completed weekly saves and measurement refreshes after interruption", () => {
  const earlier = conversationInterruption(
    new Error("conversation_context_invalidated"),
    [{ tool: "runGarminSync", status: "succeeded" }],
  );
  const error = conversationInterruption(earlier, [
    { tool: "runGarminSync", status: "succeeded" },
    { tool: "saveWeeklyKpis", status: "succeeded" },
    { tool: "saveKpiRecipes", status: "succeeded" },
    { tool: "refreshKpiMeasurements", status: "succeeded" },
    { tool: "refreshKpiMeasurements", status: "succeeded" },
    { tool: "saveWeeklyDocuments", status: "rejected" },
    { tool: "getWeeklyKpis", status: "succeeded" },
  ]);
  expect(error).toMatchObject({
    completedActions: [
      "runGarminSync",
      "saveWeeklyKpis",
      "saveKpiRecipes",
      "refreshKpiMeasurements",
    ],
  });
  expect(safeChatFailureMessage(error)).toContain(
    "Completed actions before interruption: runGarminSync, saveWeeklyKpis, saveKpiRecipes, refreshKpiMeasurements.",
  );
});

it("emits all final deltas before requesting completion and done after completion", async () => {
  const encode = TextEncoder.prototype.encode;
  const spy = vi
    .spyOn(TextEncoder.prototype, "encode")
    .mockImplementation(function (this: TextEncoder, text) {
      if (text?.startsWith('{"type":'))
        f.order.push((JSON.parse(text) as { type: string }).type);
      return encode.call(this, text);
    });
  try {
    const response = streamingResponse({
      ...turn,
      debugTraceEnabled: true,
      requestSignal: new AbortController().signal,
    });
    await response.text();
    expect(f.order).toEqual([
      "start",
      "status",
      "generate",
      "metadata",
      "status",
      "delta",
      "delta",
      "complete",
      "done",
    ]);
    expect(f.complete).toHaveBeenCalledOnce();
    expect(f.complete).toHaveBeenCalledWith(
      expect.objectContaining(turn),
      answer,
    );
  } finally {
    spy.mockRestore();
  }
});

it("JSON requests failure debug decoration, but counts normal pre-answer context", async () => {
  const response = await jsonResponse(turn, true);
  expect(await response.json()).toMatchObject({
    contextWindow: 1,
    assistant: { id: "a" },
    toolSteps: [],
  });
  expect(f.complete).toHaveBeenCalledWith(turn, answer, {
    failureDebugTraceEnabled: true,
  });
});

it("does not complete when enqueue/encoding fails during delta delivery", async () => {
  const encode = TextEncoder.prototype.encode;
  const spy = vi
    .spyOn(TextEncoder.prototype, "encode")
    .mockImplementation(function (this: TextEncoder, text) {
      if (text?.startsWith('{"type":"delta"'))
        throw new Error("delivery failed");
      return encode.call(this, text);
    });
  try {
    const response = streamingResponse({
      ...turn,
      debugTraceEnabled: false,
      requestSignal: new AbortController().signal,
    });
    const body = await response.text();
    expect(body).toContain('"code":"chat_failed"');
    expect(body).not.toContain("delivery failed");
    expect(f.complete).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

it("suppresses invalidated undelivered prose while reporting only actual completed effect names", async () => {
  const abandon = vi.fn();
  f.generate.mockResolvedValue({
    ...answer,
    text: "PRIVATE DELETED CONTENT",
    toolSteps: [
      {
        index: 1,
        tool: "saveTrainingPlan",
        status: "succeeded",
        result: { private: "must not be in error" },
      },
      { index: 2, tool: "saveWeeklyDocuments", status: "failed" },
    ],
  });
  let checks = 0;
  const response = streamingResponse({
    ...turn,
    assertCurrent: () => {
      if (++checks > 1) throw new Error("conversation_context_invalidated");
    },
    abandon,
    debugTraceEnabled: false,
    requestSignal: new AbortController().signal,
  });
  const text = await response.text();
  expect(text).not.toContain("PRIVATE DELETED CONTENT");
  expect(text).not.toContain("must not be in error");
  expect(text).toContain("saveTrainingPlan");
  expect(text).not.toContain("saveWeeklyDocuments");
  expect(text).not.toContain('"type":"done"');
  expect(f.complete).not.toHaveBeenCalled();
  expect(abandon).toHaveBeenCalledOnce();
});

it("does not commit an aborted JSON request and releases only its own admission", async () => {
  const controller = new AbortController();
  controller.abort();
  const abandon = vi.fn();
  await expect(
    jsonResponse({ ...turn, abandon }, false, controller.signal),
  ).rejects.toThrow("conversation_delivery_aborted");
  expect(f.complete).not.toHaveBeenCalled();
  expect(abandon).toHaveBeenCalledOnce();
});
