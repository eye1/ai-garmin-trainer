import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { testTempDirectory } from "./temp-directory";
import type { AddressInfo } from "node:net";
import { beforeEach, afterEach, expect, it, onTestFinished, vi } from "vitest";
import { migrateDatabase } from "../src/lib/db/migrations";
import { createWeeklyStore } from "../src/lib/db/weekly-repository";
import { authoredWeeklyKpis } from "./kpi-fixture";
import { weeklyCalendar } from "../src/lib/weekly/calendar";
import {
  initializeLiveConfiguration,
  applyChatgptConnections,
  getOptionalEnv,
} from "../src/lib/env";
import {
  initializeChatgptOwner,
  nativeChatgptCredential,
} from "../src/lib/ai/chatgpt-connection";
import { encodeSummarySelection } from "../src/lib/model-settings/summary-selection";
import { modelSettings } from "../src/lib/model-settings/composition";
import {
  prepareChatTurn,
  generateChatTurn,
  completeChatTurn,
  completeConversationTitle,
} from "../src/lib/chat/composition";
import { summaryStorage } from "../src/lib/db/summary-storage";
import { listRecentChatMessages } from "../src/lib/db/conversation-repository";
import { conversationHistory } from "../src/lib/db/conversation-history";
import {
  tickCrossChatSummary,
  executeSummaryCommand,
  readCrossChatSummary,
} from "../src/lib/memory/summary-composition";
import { stopSummaryLifetime } from "../src/lib/memory/summary-lifetime";
import type { SummaryRebuildInspection } from "../src/lib/memory/summary-controls";
let db: Database.Database;
let useNativeWire = false;
vi.mock("../src/lib/db/connection", () => ({ getDatabase: () => db }));
vi.mock("../src/lib/ai/chatgpt-connection", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/lib/ai/chatgpt-connection")>();
  return {
    ...actual,
    nativeChatgptCredential: (
      ...args: Parameters<typeof actual.nativeChatgptCredential>
    ) =>
      actual.nativeChatgptCredential(
        args[0],
        args[1],
        args[2],
        args[3],
        useNativeWire ? undefined : (args[4] ?? fetch),
      ),
  };
});
const owner = process as typeof process & {
  __trainerLiveConfigurationV1?: unknown;
  __trainerSummaryLifetimeV1?: unknown;
  __trainerChatgptOwnerV1?: unknown;
};
const registrationId = "registration_11111111-1111-4111-8111-111111111111";
const entry = {
  id: "entry_plan",
  provider: "chatgpt" as const,
  registrationId,
  modelId: "gpt-6.1-sol",
};
const connections = [
  {
    id: registrationId,
    epoch: 1,
    label: "synthetic@example.invalid · 1",
    state: "connected",
    planEnabled: true,
    disclosed: true,
    models: [{ slug: entry.modelId, displayName: "Authored account model" }],
  },
];
const capability =
  "11111111-1111-4111-8111-11111111111122222222-2222-4222-8222-222222222222";
let requests: Record<string, unknown>[];
let boot: string;
function response(text: string, tool = false): Response {
  const item = tool
    ? {
        type: "function_call",
        id: "fc_1",
        call_id: "call_1",
        name: "getSyncStatus",
        namespace: "trainer",
        arguments: "{}",
        status: "completed",
      }
    : {
        type: "message",
        id: "msg_1",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      };
  const events = [
    {
      type: "response.created",
      response: { id: "resp_1", created_at: 1, model: entry.modelId },
    },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: tool
        ? { ...item, arguments: "", status: "in_progress" }
        : { type: "message", id: "msg_1" },
    },
    ...(tool
      ? [
          {
            type: "response.function_call_arguments.delta",
            item_id: "fc_1",
            delta: "{}",
            output_index: 0,
          },
        ]
      : [
          { type: "response.output_text.delta", item_id: "msg_1", delta: text },
        ]),
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        status: "completed",
        output: [item],
        usage: { input_tokens: 200, output_tokens: 30 },
      },
    },
  ];
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}
beforeEach(() => {
  delete owner.__trainerLiveConfigurationV1;
  delete owner.__trainerSummaryLifetimeV1;
  delete owner.__trainerChatgptOwnerV1;
  db = new Database(":memory:");
  migrateDatabase(db);
  requests = [];
  boot = randomUUID();
  for (const key of [
    "OPENAI_API_KEY",
    "DEEPSEEK_API_KEY",
    "OPENROUTER_API_KEY",
  ])
    vi.stubEnv(key, "");
  vi.stubEnv("AI_PROVIDER", "auto");
  vi.stubEnv(
    "CHAT_MODEL_CATALOG",
    JSON.stringify({ version: 1, entries: [entry], defaultEntryId: null }),
  );
  vi.stubEnv("CHATGPT_CONNECTIONS", JSON.stringify(connections));
  vi.stubEnv("SUMMARY_MODEL", encodeSummarySelection(entry));
  vi.stubEnv("SUMMARY_ENABLED", "false");
  initializeChatgptOwner({ version: 1, port: 17777, capability, connections });
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, init) => {
      if (String(url) === "http://127.0.0.1:17777/credential") {
        expect(new Headers(init?.headers).get("x-chatgpt-owner")).toBe(
          capability,
        );
        const value = JSON.parse(String(init?.body));
        expect(value.registrationId).toBe(registrationId);
        expect(value.epoch).toBe(1);
        return Response.json(
          value.operation === "credential"
            ? { accessToken: "authored-native-token", epoch: 1 }
            : { current: true },
        );
      }
      expect(String(url)).toBe("https://api.openai.com/v1/responses");
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer authored-native-token",
      );
      const body = JSON.parse(String(init?.body));
      requests.push(body);
      const name = body.text?.format?.name;
      if (name === "chat_title")
        return response('{"title":"Recovery preference"}');
      if (name === "summary_maintenance")
        return response(
          '{"summary":"Prefers short weekday recovery sessions.","exclude":[]}',
        );
      if (name === "summary_text")
        return response('{"summary":"Short weekday sessions."}');
      return response(
        "Sync status was checked locally; no remote login was attempted.",
        Boolean(
          body.tools &&
          !body.input.some(
            (item: { type?: string }) => item.type === "function_call_output",
          ),
        ),
      );
    }),
  );
});
afterEach(() => {
  stopSummaryLifetime();
  useNativeWire = false;
  db.close();
  delete owner.__trainerLiveConfigurationV1;
  delete owner.__trainerSummaryLifetimeV1;
  delete owner.__trainerChatgptOwnerV1;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
it.each([false, true])(
  "production coaching/tool/history/title composition works with every API key absent, Summary On=%s",
  async (enabled) => {
    vi.stubEnv("SUMMARY_ENABLED", String(enabled));
    initializeLiveConfiguration(boot);
    modelSettings.save({ modelId: entry.id });
    const completeMemory =
      "Authored complete saved continuity: prefers short weekdays. " +
      "Stable continuity 模型🙂 ".repeat(2500);
    if (enabled) {
      summaryStorage.configure(true, encodeSummarySelection(entry), 6000);
      summaryStorage.editSummary(
        summaryStorage.version(),
        completeMemory,
        Date.now(),
      );
    }
    const turn = prepareChatTurn(
      "subscription-chat",
      "Check local sync status without contacting Garmin.",
    );
    const answer = await generateChatTurn({ ...turn });
    expect(answer.kind).toBe("generated");
    if (answer.kind !== "generated")
      throw new Error("Expected generated answer");
    expect(answer.toolSteps).toContainEqual(
      expect.objectContaining({ tool: "getSyncStatus", status: "succeeded" }),
    );
    expect(answer.conversationContext?.reason).toBe("subscription-replay");
    expect(answer.text).toContain("checked locally");
    await completeChatTurn(turn, answer);
    await completeConversationTitle(turn);
    expect(
      requests.some(
        (body) =>
          (body.text as { format?: { name?: string } })?.format?.name ===
          "chat_title",
      ),
    ).toBe(true);
    if (enabled)
      expect(JSON.stringify(requests[0].input)).toContain(completeMemory);
    const next = prepareChatTurn(
      "subscription-chat",
      "Continue from the prior answer.",
    );
    const continued = await generateChatTurn(next);
    expect(JSON.stringify(requests.at(-1)!.input)).toContain(answer.text);
    await completeChatTurn(next, continued);
    for (const body of requests) {
      expect(body.store).toBe(false);
      expect(body.stream).toBe(true);
      expect(body).not.toHaveProperty("temperature");
      expect(body).not.toHaveProperty("max_output_tokens");
    }
    expect(getOptionalEnv().OPENAI_API_KEY).toBe("");
    expect(JSON.stringify(requests)).not.toContain("authored-native-token");
    expect(
      Object.values(process.env).some((value) => value?.includes(capability)),
    ).toBe(false);
  },
);
it("production summary maintenance and optional Densify use the independent plan choice without a monetary API estimate", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-11T12:00:00Z"));
  vi.stubEnv("SUMMARY_ENABLED", "true");
  initializeLiveConfiguration(boot);
  await tickCrossChatSummary(boot);
  for (let index = 0; index < 4; index++) {
    const admitted = conversationHistory.admit(
      `source-${index}`,
      "I prefer short weekday recovery sessions.",
    );
    conversationHistory.complete(admitted.admission, {
      content: "User preference recorded in this synthetic conversation.",
      grounding: null,
    });
  }
  await tickCrossChatSummary(boot);
  vi.setSystemTime(Date.now() + 10001);
  await tickCrossChatSummary(boot);
  expect(summaryStorage.read().text).toBe(
    "Prefers short weekday recovery sessions.",
  );
  expect(
    db
      .prepare(
        "select reserved_usd,price_basis from summary_attempt where reserved=1",
      )
      .all(),
  ).toEqual([
    {
      reserved_usd: null,
      price_basis: "chatgpt-plan-or-credits/observed-tokens-not-api-money",
    },
  ]);
  const result = await executeSummaryCommand({
    action: "densify-request",
    version: 2,
    id: randomUUID(),
    expected: summaryStorage.version(),
  });
  expect(result).toHaveProperty("densify");
  expect(
    requests.some(
      (body) =>
        (body.text as { format?: { name?: string } })?.format?.name ===
        "summary_text",
    ),
  ).toBe(true);
});
it.each(["plan limit", "transport error"] as const)(
  "production Densify records the closed %s without changing routine status or leaking provider text",
  async (kind) => {
    const dir = testTempDirectory("trainer-densify-diagnostic-");
    vi.stubEnv("TRAINER_DIAGNOSTICS_DIR", dir);
    vi.stubEnv("SUMMARY_ENABLED", "true");
    initializeLiveConfiguration(boot);
    await tickCrossChatSummary(boot);
    summaryStorage.editSummary(
      summaryStorage.version(),
      "Prior summary preserved",
      Date.now(),
    );
    const before = readCrossChatSummary(true);
    const stored = summaryStorage.inspect();
    const control = () =>
      db
        .prepare(
          "select reason,retry_at,failures,job_id,lease_until from summary_control",
        )
        .get();
    const priorControl = control();
    const originalFetch = fetch;
    const privateText = "private synthetic provider payload";
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => {
      errorLog.mockRestore();
      warn.mockRestore();
    });
    const provider = vi.fn(async () => {
      if (kind === "transport error")
        throw new Error(privateText, { cause: new Error(privateText) });
      const event = {
        type: "error",
        code: "subscription_sharing_usage_limit_exceeded",
        message: privateText,
      };
      return new Response(`data: ${JSON.stringify(event)}\n\n`, {
        headers: {
          "content-type": "text/event-stream",
          "x-request-id": "req-authored",
        },
      });
    });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).startsWith("http://127.0.0.1:17777/"))
        return originalFetch(url, init);
      expect(String(url)).toBe("https://api.openai.com/v1/responses");
      return provider();
    });
    const command = {
      action: "densify-request" as const,
      version: 2 as const,
      id: randomUUID(),
      expected: before.expected,
    };
    const result = await executeSummaryCommand(command);
    expect(result).toMatchObject({
      densify: {
        state: "failed",
        text: null,
        failureDetail: expect.stringMatching(
          kind === "plan limit"
            ? /ChatGPT plan's usage limit for connected apps.*choose another model/
            : /connection to the provider was interrupted/i,
        ),
      },
    });
    expect(JSON.stringify(result)).not.toMatch(
      /HTTP 200|private synthetic provider payload/,
    );
    const fresh = readCrossChatSummary(true);
    expect(fresh).toMatchObject({
      stored,
      expected: before.expected,
      densify: { review: { state: "failed" } },
    });
    expect(fresh.providerFailure).toBeUndefined();
    expect(control()).toEqual(priorControl);
    const attempt = db
      .prepare("select outcome,usage_json from summary_attempt")
      .get() as { outcome: string; usage_json: string };
    const diagnostic =
      kind === "plan limit"
        ? {
            category: "subscription_sharing_usage_limit_exceeded",
            stage: "stream_validation",
            status: 200,
            requestId: "req-authored",
          }
        : { category: "request_interrupted", stage: "upstream_request" };
    expect(attempt.outcome).toBe("densify_failed");
    expect(JSON.parse(attempt.usage_json)).toMatchObject({
      providerFailure: diagnostic,
    });
    expect(attempt.usage_json).not.toContain(privateText);
    const log = readFileSync(join(dir, "provider-failures.jsonl"), "utf8");
    expect(JSON.parse(log)).toMatchObject({
      ...diagnostic,
      purpose: "summary",
      provider: "chatgpt",
      modelId: entry.modelId,
      attempt: 1,
    });
    expect(log).not.toContain(privateText);
    expect(
      JSON.stringify([...errorLog.mock.calls, ...warn.mock.calls]),
    ).not.toContain(privateText);
    expect(await executeSummaryCommand(command)).toEqual(result);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(dir, "provider-failures.jsonl"), "utf8")).toBe(
      log,
    );
  },
);
it("production failed summary retains the malformed-stream diagnostic during a daily wait; Retry can advance it", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-17T12:00:00Z"));
  vi.stubEnv("SUMMARY_ENABLED", "true");
  initializeLiveConfiguration(boot);
  await tickCrossChatSummary(boot);
  summaryStorage.editSummary(
    summaryStorage.version(),
    "Prior summary preserved",
    Date.now(),
  );
  const source = conversationHistory.admit(
    "diagnostic-source",
    "Short sessions suit weekdays.",
  );
  conversationHistory.complete(source.admission, {
    content: "Acknowledged",
    grounding: null,
  });
  await tickCrossChatSummary(boot);
  vi.setSystemTime(Date.now() + 10001);
  const original = fetch;
  const provider = vi.fn(async () =>
    wire(
      [
        {
          item: { ...wireMessage("private-draft"), id: 7 },
          text: "private-draft",
        },
      ],
      undefined,
      (events) => {
        (events[0].response as WireItem).id =
          "resp_67bd65392a088191a3b802a61f4fba14";
      },
    ),
  );
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
    String(url).startsWith("http://127.0.0.1:")
      ? original(url, init)
      : provider(),
  );
  await tickCrossChatSummary(boot);
  const failed = readCrossChatSummary(true);
  expect(failed).toMatchObject({
    reason: "summary_provider_failure",
    processing: { state: "delayed", retryCadence: "daily" },
    pending: 1,
    frontier: 0,
    providerFailure: {
      category: "malformed_stream",
      stage: "stream_validation",
      status: 200,
      responseCorrelation: {
        source: "response.created",
        id: "resp_67bd65392a088191a3b802a61f4fba14",
      },
    },
  });
  const attempts = db.prepare("select * from summary_attempt").all();
  expect(JSON.stringify(attempts)).not.toMatch(/private-draft/);
  const bytes = db.serialize();
  db.close();
  db = new Database(bytes);
  for (let n = 0; n < 3; n++) {
    readCrossChatSummary(true);
    vi.setSystemTime(Date.now() + 600000);
    await tickCrossChatSummary(boot);
  }
  expect(provider).toHaveBeenCalledTimes(1);
  expect(readCrossChatSummary(true).providerFailure).toEqual(
    failed.providerFailure,
  );
  expect(summaryStorage.inspect().text).toBe("Prior summary preserved");
  expect(db.prepare("select * from summary_attempt").all()).toEqual(attempts);
  vi.stubGlobal("fetch", original);
  await executeSummaryCommand({
    version: 2,
    action: "retry",
    expected: summaryStorage.version(),
  });
  expect(readCrossChatSummary(true).providerFailure).toBeUndefined();
  await tickCrossChatSummary(boot);
  expect(requests).toHaveLength(1);
  expect(summaryStorage.inspect().text).toBe(
    "Prefers short weekday recovery sessions.",
  );
  expect(readCrossChatSummary(true)).toMatchObject({
    reason: null,
    processing: { state: "eligible" },
    pending: 0,
    frontier: 1,
  });
});

it("production routine memory retries the ChatGPT plan limit once when overdue, without Retry or a model switch", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
  vi.stubEnv("SUMMARY_ENABLED", "true");
  initializeLiveConfiguration(boot);
  await tickCrossChatSummary(boot);
  const source = conversationHistory.admit(
    "plan-limit",
    "Short weekday sessions suit recovery.",
  );
  conversationHistory.complete(source.admission, {
    content: "Acknowledged",
    grounding: null,
  });
  await tickCrossChatSummary(boot);
  vi.setSystemTime(Date.now() + 10_001);
  const original = fetch;
  const refuse = vi.fn(
    async () =>
      new Response(
        `data: ${JSON.stringify({ type: "error", code: "subscription_sharing_usage_limit_exceeded", message: "private response" })}\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      ),
  );
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    String(url).startsWith("http://127.0.0.1:")
      ? original(url, init)
      : refuse(),
  );
  await tickCrossChatSummary(boot);
  const failed = readCrossChatSummary(true);
  expect(failed).toMatchObject({
    processing: { state: "delayed", retryCadence: "hourly" },
    providerFailure: {
      category: "subscription_sharing_usage_limit_exceeded",
      status: 200,
    },
  });
  const due = failed.processing!.retryAt!;
  expect(due - Date.now()).toBeGreaterThanOrEqual(3_600_000);
  expect(due - Date.now()).toBeLessThanOrEqual(3_615_000);
  vi.setSystemTime(due - 1);
  await tickCrossChatSummary(boot);
  expect(refuse).toHaveBeenCalledOnce();
  vi.setSystemTime(due + 7_200_000);
  vi.stubGlobal("fetch", original);
  await tickCrossChatSummary(boot);
  await tickCrossChatSummary(boot);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ model: entry.modelId });
  expect(readCrossChatSummary(true)).toMatchObject({
    reason: null,
    pending: 0,
  });
});

it("a missing ChatGPT connection records an hourly wait and live sign-in makes it due", async () => {
  vi.useFakeTimers();
  vi.stubEnv("SUMMARY_ENABLED", "true");
  vi.stubEnv("CHATGPT_CONNECTIONS", "[]");
  initializeLiveConfiguration(boot);
  await tickCrossChatSummary(boot);
  const source = conversationHistory.admit(
    "missing-registration",
    "Weekday recovery runs stay short.",
  );
  conversationHistory.complete(source.admission, {
    content: "Acknowledged",
    grounding: null,
  });
  await tickCrossChatSummary(boot);
  vi.setSystemTime(Date.now() + 10_001);
  await tickCrossChatSummary(boot);
  expect(requests).toHaveLength(0);
  expect(readCrossChatSummary(true)).toMatchObject({
    reason: "summary_missing_key",
    processing: { retryCadence: "hourly" },
  });
  applyChatgptConnections(connections);
  vi.setSystemTime(Date.now() + 3000);
  await tickCrossChatSummary(boot);
  expect(requests).toHaveLength(1);
  expect(readCrossChatSummary(true)).toMatchObject({
    reason: null,
    pending: 0,
  });
});

it("production reviewed rebuild uses the independent plan factory with no API key or embedding/counting prerequisite", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-11T12:00:00Z"));
  for (let index = 0; index < 2; index++) {
    const source = conversationHistory.admit(
      `off-source-${index}`,
      `Authored historical preference ${index}: short weekday recovery sessions.`,
    );
    conversationHistory.complete(source.admission, {
      content: "Historical preference acknowledged.",
      grounding: null,
    });
  }
  vi.stubEnv("SUMMARY_ENABLED", "true");
  initializeLiveConfiguration(boot);
  await tickCrossChatSummary(boot);
  const selection = {
    version: 1 as const,
    conversationIds: null,
    includeLegacy: false,
  };
  const review = (await executeSummaryCommand({
    version: 2,
    action: "rebuild-review",
    selection,
    expected: summaryStorage.version(),
  })) as SummaryRebuildInspection;
  expect(review.ready).toBe(true);
  expect(review.counts.includedUserMessages).toBe(2);
  await executeSummaryCommand({
    version: 2,
    action: "rebuild-start",
    id: randomUUID(),
    snapshot: review.snapshot,
    selection,
    expected: summaryStorage.version(),
  });
  vi.setSystemTime(Date.now() + 130000);
  await tickCrossChatSummary(boot);
  expect(summaryStorage.read().text).toBe(
    "Prefers short weekday recovery sessions.",
  );
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests[0].input)).toContain(
    "Authored historical preference 0",
  );
  expect(JSON.stringify(requests[0].input)).toContain(
    "Authored historical preference 1",
  );
  expect(requests[0]).toMatchObject({ store: false, stream: true });
  expect(getOptionalEnv().OPENAI_API_KEY).toBe("");
});
it("authenticated native refusal updates availability without credential grant, inference replay or stale metadata resurrection", async () => {
  initializeLiveConfiguration(boot);
  modelSettings.save({ modelId: entry.id });
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json(
      {
        code: "chatgpt_connection_unavailable",
        connections: [
          {
            ...connections[0],
            epoch: 2,
            state: "reconnect-required",
            planEnabled: false,
          },
        ],
      },
      { status: 409 },
    ),
  );
  await expect(
    nativeChatgptCredential(
      "current",
      registrationId,
      1,
      new AbortController().signal,
    ),
  ).rejects.toThrow("chatgpt_connection_unavailable");
  expect(modelSettings.read().available).toBe(false);
  expect(() => applyChatgptConnections(connections)).toThrow(
    "chatgpt_stale_activation",
  );
  expect(modelSettings.read().available).toBe(false);
  expect(requests).toHaveLength(0);
  expect(getOptionalEnv().OPENAI_API_KEY).toBe("");
});
it.each([false, true])(
  "production first-call failure persists only safe diagnostics, hostile upstream code=%s",
  async (hostileCode) => {
    initializeLiveConfiguration(boot);
    modelSettings.save({ modelId: entry.id });
    const originalFetch = fetch;
    let upstream = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url, init) => {
        if (String(url).startsWith("http://127.0.0.1:"))
          return originalFetch(url, init);
        upstream += 1;
        if (hostileCode)
          return new Response(
            'data: {"type":"error","code":"private_token_prompt_account_path","message":"private_token_prompt_account_path"}\n\n',
            {
              headers: {
                "content-type": "text/event-stream",
                "x-request-id": "req-safe_1",
              },
            },
          );
        return new Response(
          new ReadableStream({
            pull(c) {
              c.error(Error("private_token_prompt_account_path"));
            },
          }),
          {
            headers: {
              "content-type": "text/event-stream",
              "x-request-id": "req-safe_1",
            },
          },
        );
      }),
    );
    const turn = prepareChatTurn("safe-failure-chat", "Check local status.");
    const result = await generateChatTurn(turn);
    expect(upstream).toBe(1);
    expect(result.kind).toBe("generated");
    if (result.kind !== "generated")
      throw Error("Expected generated failure response");
    expect(result.progressCounters?.modelCalls).toBe(1);
    expect(result.toolSteps).toEqual([]);
    expect(result.text).toContain("No Garmin tool was executed");
    expect(result.grounding?.debugTrace).toMatchObject({
      finalAnswerSource: "deterministic_fallback",
      providerCalls: [
        {
          failure: {
            stage: hostileCode ? "stream_validation" : "upstream_read",
            requestId: "req-safe_1",
            status: 200,
            elapsedMs: expect.any(Number),
          },
        },
      ],
    });
    expect(
      result.grounding?.debugTrace?.providerCalls[0].tokenUsage,
    ).toBeUndefined();
    await completeChatTurn(turn, result);
    const saved = db
      .prepare(
        "select grounding_json as value from message where role='assistant'",
      )
      .get() as { value: string };
    expect(saved.value).not.toContain("private_token_prompt_account_path");
    expect(saved.value.length).toBeLessThanOrEqual(24000);
    expect(
      JSON.parse(saved.value).debugTrace.providerCalls[0].failure.stage,
    ).toBe(hostileCode ? "stream_validation" : "upstream_read");
  },
);
it("native disconnect invalidates captured generation before tools and copied-turn completion, not unrelated API-key state", async () => {
  initializeLiveConfiguration(boot);
  modelSettings.save({ modelId: entry.id });
  const turn = prepareChatTurn("disconnect-chat", "Check local status.");
  const answer = await generateChatTurn({ ...turn });
  applyChatgptConnections([
    {
      ...connections[0],
      epoch: 2,
      state: "disconnected",
      planEnabled: false,
      models: [],
    },
  ]);
  await expect(completeChatTurn(turn, answer)).rejects.toThrow(
    "conversation_context_invalidated",
  );
  expect(modelSettings.read().available).toBe(false);
  expect(getOptionalEnv().OPENAI_API_KEY).toBe("");
});

const hostile = "private_token_prompt_account_https_path";
type WireItem = Record<string, unknown>;
function wireCall(over: WireItem = {}): WireItem {
  const value: WireItem = {
    type: "function_call",
    call_id: "call_1",
    name: "getSyncStatus",
    namespace: "trainer",
    arguments: '{"availabilityLimit":4}',
    status: "completed",
    ...over,
  };
  return value;
}
function wireMessage(text: string, phase?: string): WireItem {
  return {
    type: "message",
    id: "msg_1",
    role: "assistant",
    status: "completed",
    ...(phase ? { phase } : {}),
    content: [{ type: "output_text", text, annotations: [] }],
  };
}
function wire(
  streamed: { item: WireItem; text?: string }[],
  terminal: WireItem[] | null = streamed.map(({ item }) => item),
  change: (events: WireItem[]) => void = () => {},
): Response {
  const events: WireItem[] = [
    {
      type: "response.created",
      response: { id: "resp_1", created_at: 1, model: entry.modelId },
    },
  ];
  streamed.forEach(({ item, text }, index) => {
    events.push({
      type: "response.output_item.added",
      output_index: index,
      item:
        item.type === "message"
          ? { ...item, status: "in_progress", content: [] }
          : { ...item, arguments: "", status: "in_progress" },
    });
    if (item.type === "message")
      for (const delta of [...(text ?? "")])
        events.push({
          type: "response.output_text.delta",
          item_id: item.id,
          output_index: index,
          content_index: 0,
          delta,
        });
    else
      events.push({
        type: "response.function_call_arguments.delta",
        item_id: item.id ?? "unidentified",
        output_index: index,
        delta: item.arguments,
      });
    events.push({
      type: "response.output_item.done",
      output_index: index,
      item,
    });
  });
  events.push({
    type: "response.completed",
    response: {
      status: "completed",
      ...(terminal ? { output: terminal } : {}),
      usage: { input_tokens: 120, output_tokens: 12 },
    },
  });
  change(events);
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}
function routeUpstream(planner: () => Response, synthesisTerminal = true) {
  const originalFetch = fetch;
  const bodies: Record<string, unknown>[] = [];
  const syncStatus = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).startsWith("http://127.0.0.1:"))
        return originalFetch(url, init);
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const evidence = body.input.find(
        (item: { type?: string }) => item.type === "function_call_output",
      );
      if (body.text?.format?.name) return response('{"title":"Sync"}');
      if (evidence) {
        syncStatus(evidence.call_id);
        const prose =
          "Your local sync status was checked; no login was needed.";
        const item = wireMessage(prose, "final_answer");
        return wire([{ item, text: prose }], synthesisTerminal ? [item] : null);
      }
      return planner();
    }),
  );
  return { bodies, syncStatus };
}
it("production weekly lookup recovers canonical evidence without a cooperative corrected call", async () => {
  initializeLiveConfiguration(boot);
  modelSettings.save({ modelId: entry.id });
  const now = new Date();
  const weekStart = weeklyCalendar(now, "UTC").weekStart;
  const fixture = authoredWeeklyKpis(now);
  createWeeklyStore(() => db).saveKpis(weekStart, fixture);
  const before = db.prepare("select * from weekly_kpi").all();
  const originalFetch = fetch;
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).startsWith("http://127.0.0.1:"))
        return originalFetch(url, init);
      calls += 1;
      const body = JSON.parse(String(init?.body));
      const output = body.input.find(
        (item: { type: string }) => item.type === "function_call_output",
      );
      if (!output) {
        const item = wireCall({
          id: "fc_kpi",
          name: "getWeeklyKpis",
          arguments: JSON.stringify({ weekStart, setId: "latest" }),
        });
        return wire([{ item }]);
      }
      const evidence = JSON.parse(output.output);
      expect(evidence.status).toBe("rejected");
      expect(evidence.evidence).toContain("kpi_set_unavailable");
      expect(evidence.evidence).toContain('"canonical":');
      expect(evidence.evidence).toContain(
        JSON.stringify(fixture.sets[0].items[0].label),
      );
      const text = `Available saved targets: ${fixture.sets[0].items[0].label}. The requested version is unavailable; these are canonical targets, not that version.`;
      const item = wireMessage(text, "final_answer");
      return wire([{ item, text }]);
    }),
  );
  const turn = prepareChatTurn(
    "weekly-recovery",
    "What are my saved KPIs this week?",
    "UTC",
  );
  const result = await generateChatTurn(turn);
  if (result.kind !== "generated") throw Error("Expected generated response");
  await completeChatTurn(turn, result);
  expect(result.text).toContain(fixture.sets[0].items[0].label);
  expect(result.toolSteps).toEqual([
    expect.objectContaining({
      tool: "getWeeklyKpis",
      status: "rejected",
      reason: "kpi_set_unavailable",
    }),
  ]);
  expect(calls).toBe(2);
  expect(db.prepare("select * from weekly_kpi").all()).toEqual(before);
  expect(
    listRecentChatMessages("weekly-recovery").filter(
      (m) => m.role === "assistant",
    ),
  ).toHaveLength(1);
});

async function persistedTurn(conversationId: string) {
  const turn = prepareChatTurn(conversationId, "Compare my recent sync state.");
  const result = await generateChatTurn(turn);
  if (result.kind !== "generated") throw Error("Expected generated response");
  await completeChatTurn(turn, result);
  const stored = listRecentChatMessages(conversationId);
  return { result, stored, assistant: stored.at(-1)! };
}
it("recovers a real wire disconnect during an original tool turn without duplicate effects", async () => {
  let currents = 0;
  let credentials = 0;
  const server = createServer((request, reply) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on("end", () => {
      const parsed = JSON.parse(body);
      expect(request.headers["x-chatgpt-owner"]).toBe(capability);
      expect(parsed.registrationId).toBe(registrationId);
      expect(parsed.epoch).toBe(1);
      if (parsed.operation === "current" && ++currents === 1) {
        request.socket.destroy();
        return;
      }
      if (parsed.operation === "credential") credentials += 1;
      reply.writeHead(200, {
        "content-type": "application/json",
        connection: "close",
      });
      reply.end(
        JSON.stringify(
          parsed.operation === "current"
            ? { current: true }
            : { accessToken: "authored-native-token", epoch: 1 },
        ),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    delete owner.__trainerChatgptOwnerV1;
    initializeChatgptOwner({
      version: 1,
      port: (server.address() as AddressInfo).port,
      capability,
      connections,
    });
    useNativeWire = true;
    initializeLiveConfiguration(boot);
    modelSettings.save({ modelId: entry.id });
    const upstream = routeUpstream(() => {
      const item = { ...wireCall(), id: "fc_1" };
      return wire([{ item }], [item]);
    });
    const { result, stored } = await persistedTurn("wire-recovery-chat");
    expect(result.toolSteps).toEqual([
      expect.objectContaining({ tool: "getSyncStatus", status: "succeeded" }),
    ]);
    expect(result.progressCounters?.modelCalls).toBe(2);
    expect(upstream.bodies).toHaveLength(2);
    expect(upstream.syncStatus.mock.calls).toEqual([["call_1"]]);
    expect(
      stored.filter((message) => message.role === "assistant"),
    ).toHaveLength(1);
    expect(credentials).toBe(2);
    expect(currents).toBe(3);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
it.each([
  ["id-less", (call: WireItem) => ({ ...call }), true],
  ["identified", (call: WireItem) => ({ ...call, id: "fc_1" }), true],
  [
    "terminal-without-output (subscription)",
    (call: WireItem) => ({ ...call, id: "fc_1" }),
    false,
  ],
] as const)(
  "production %s namespaced tool turn executes the read-only tool once and reaches prose",
  async (_label, shape, terminalOutput) => {
    initializeLiveConfiguration(boot);
    modelSettings.save({ modelId: entry.id });
    const preamble = "Checking your local sync status 🏃.";
    const upstream = routeUpstream(() => {
      const streamed = [
        { item: wireMessage(preamble, "commentary"), text: preamble },
        { item: shape(wireCall()) },
      ];
      return wire(
        streamed,
        terminalOutput ? streamed.map(({ item }) => item) : null,
      );
    }, terminalOutput);
    const { result, assistant } = await persistedTurn("receipt-tool-chat");
    expect(result.toolSteps).toEqual([
      expect.objectContaining({ tool: "getSyncStatus", status: "succeeded" }),
    ]);
    expect(result.progressCounters?.modelCalls).toBe(2);
    expect(
      upstream.bodies.filter((b) => !(b.text as { format?: unknown })?.format),
    ).toHaveLength(2);
    expect(upstream.syncStatus.mock.calls).toEqual([["call_1"]]);
    expect(upstream.bodies[1].input).toContainEqual(
      expect.objectContaining({
        type: "function_call",
        call_id: "call_1",
        name: "getSyncStatus",
        namespace: "trainer",
        arguments: '{"availabilityLimit":4}',
      }),
    );
    expect(result.text).toContain("local sync status was checked");
    expect(result.grounding?.debugTrace?.finalAnswerSource).toBe("provider");
    expect(assistant.role).toBe("assistant");
    expect(assistant.grounding?.debugTrace?.providerCalls).toHaveLength(2);
    expect(
      assistant.grounding?.debugTrace?.providerCalls.every(
        (call) => call.failure === undefined,
      ),
    ).toBe(true);
    expect(
      assistant.grounding?.debugTrace?.providerCalls.map(
        (call) => call.tokenUsage?.inputTokens,
      ),
    ).toEqual([120, 120]);
  },
);
it.each([
  [
    "absent tool namespace",
    () => wire([{ item: wireCall({ namespace: undefined }) }]),
  ],
  [
    "tool missing from a nonempty terminal receipt",
    () => wire([{ item: wireCall({ id: "fc_1" }) }], [wireMessage("")]),
  ],
  [
    "simultaneous text and same-length argument differences",
    () =>
      wire(
        [
          { item: wireMessage(`${hostile} Ann`), text: `${hostile} Ann` },
          {
            item: wireCall({
              id: "fc_1",
              call_id: `call_${hostile.slice(0, 20)}`,
              arguments: '{"availabilityLimit":4}',
            }),
          },
        ],
        [
          wireMessage(`${hostile} Bob`),
          wireCall({
            id: "fc_1",
            call_id: `call_${hostile.slice(0, 20)}`,
            arguments: '{"availabilityLimit":5}',
          }),
        ],
      ),
  ],
  [
    "SDK-dropped call",
    () => wire([{ item: wireCall({ id: 7 }) }], [wireCall({ id: "fc_1" })]),
  ],
] as const)(
  "production %s executes zero tools and saves only closed receipt evidence",
  async (_label, planner) => {
    initializeLiveConfiguration(boot);
    modelSettings.save({ modelId: entry.id });
    const upstream = routeUpstream(planner);
    const { result, assistant, stored } =
      await persistedTurn("receipt-fail-chat");
    expect(upstream.bodies).toHaveLength(1);
    expect(upstream.syncStatus).not.toHaveBeenCalled();
    expect(result.toolSteps).toEqual([]);
    expect(result.progressCounters?.modelCalls).toBe(1);
    expect(result.text).toContain("No Garmin tool was executed");
    expect(stored.map((message) => message.content)).toContain(
      "Compare my recent sync state.",
    );
    const call = assistant.grounding?.debugTrace?.providerCalls[0];
    expect(assistant.grounding?.debugTrace?.finalAnswerSource).toBe(
      "deterministic_fallback",
    );
    expect(call?.tokenUsage).toBeUndefined();
    expect(call?.failure).toMatchObject({
      category: expect.any(String),
      status: 200,
    });
    expect(call?.failure).not.toHaveProperty("receipt");
    expect(call?.failure).not.toHaveProperty("dropped");
    const raw = db
      .prepare(
        "select grounding_json as value from message where role='assistant'",
      )
      .get() as { value: string };
    expect(raw.value).not.toContain(hostile);
    expect(raw.value).not.toContain("authored-native-token");
    expect(raw.value.length).toBeLessThanOrEqual(24000);
  },
);
it.each(["rotating", "delta"])(
  "production %s failure saves safe SDK facts and correlation without effects",
  async (shape) => {
    initializeLiveConfiguration(boot);
    modelSettings.save({ modelId: entry.id });
    const id = "resp_67bd65392a088191a3b802a61f4fba14";
    const upstream = routeUpstream(() =>
      wire(
        [{ item: wireMessage(hostile), text: hostile }],
        undefined,
        (events) => {
          (events[0].response as WireItem).id = id;
          const added = events.find(
            (e) => e.type === "response.output_item.added",
          )!.item as WireItem;
          if (shape === "missing-id") delete added.id;
          else if (shape === "phase") added.phase = hostile;
          else if (shape === "rotating") added.id = `msg_${hostile}`;
          else
            for (const event of events)
              if (event.type === "response.output_text.delta") event.delta = 7;
        },
      ),
    );
    const { result, assistant } = await persistedTurn("sdk-failure-readback");
    expect(upstream.bodies).toHaveLength(1);
    expect(upstream.syncStatus).not.toHaveBeenCalled();
    expect(result.toolSteps).toEqual([]);
    const failure = assistant.grounding?.debugTrace?.providerCalls[0].failure;
    expect(failure).toMatchObject({
      category: "malformed_stream",
      stage: "stream_validation",
      status: 200,
      responseCorrelation: { source: "response.created", id },
    });
    expect(failure).not.toHaveProperty("dropped");
    expect(JSON.stringify(assistant.grounding)).not.toContain(hostile);
  },
);
it("production optional message id and phase metadata complete without leaking the phase", async () => {
  initializeLiveConfiguration(boot);
  modelSettings.save({ modelId: entry.id });
  const upstream = routeUpstream(() =>
    wire(
      [{ item: wireMessage("Plain answer"), text: "Plain answer" }],
      undefined,
      (events) => {
        const added = events.find(
          (e) => e.type === "response.output_item.added",
        )!.item as WireItem;
        delete added.id;
        added.phase = hostile;
      },
    ),
  );
  const { result, assistant } = await persistedTurn("optional-id-readback");
  expect(upstream.bodies).toHaveLength(1);
  expect(result.text).toBe("Plain answer");
  expect(
    assistant.grounding?.debugTrace?.providerCalls[0].failure,
  ).toBeUndefined();
  expect(JSON.stringify(assistant.grounding)).not.toContain(hostile);
});

it("chat write and application readback independently reproject invalid whole optional dimensions", async () => {
  initializeLiveConfiguration(boot);
  modelSettings.save({ modelId: entry.id });
  routeUpstream(() =>
    wire([{ item: wireCall({ id: 7 }) }], [wireCall({ id: "fc_1" })]),
  );
  const { assistant } = await persistedTurn("projection-readback");
  const grounding = structuredClone(assistant.grounding!);
  const failure = grounding.debugTrace!.providerCalls[0].failure!;
  Object.assign(failure, {
    responseCorrelation: { source: "response.created", id: hostile },
    dropped: [
      { kind: "response.output_text.delta", count: -1, detail: hostile },
    ],
    receipt: { receipt: "absent", detail: hostile },
    rawError: hostile,
  });
  const admitted = conversationHistory.admit("projection-write", "Question");
  conversationHistory.complete(admitted.admission, {
    content: "Answer",
    grounding,
  });
  const raw = db
    .prepare(
      "select grounding_json as value from message where conversation_id='projection-write' and role='assistant'",
    )
    .get() as { value: string };
  expect(raw.value).not.toContain(hostile);
  db.prepare(
    "update message set grounding_json=? where conversation_id='projection-write' and role='assistant'",
  ).run(JSON.stringify(grounding));
  const read = listRecentChatMessages("projection-write").at(-1)!.grounding;
  const projected = read?.debugTrace?.providerCalls[0].failure;
  expect(projected).toMatchObject({
    category: "malformed_stream",
    stage: "stream_validation",
    status: 200,
  });
  expect(projected).not.toHaveProperty("dropped");
  expect(projected).not.toHaveProperty("receipt");
  expect(JSON.stringify(read)).not.toContain(hostile);
});

it("readback keeps pre-receipt rows readable and preserves call diagnostics under grounding pressure", async () => {
  initializeLiveConfiguration(boot);
  modelSettings.save({ modelId: entry.id });
  routeUpstream(() =>
    wire([{ item: wireCall({ id: 7 }) }], [wireCall({ id: "fc_1" })]),
  );
  const { assistant } = await persistedTurn("receipt-cap-chat");
  const stored = assistant.grounding!;
  const legacyCall = {
    ...stored.debugTrace!.providerCalls[0],
    failure: {
      category: "incomplete_sdk_decoding",
      stage: "sdk_decode",
      status: 200,
      elapsedMs: 1,
      receipt: {
        receipt: "present",
        text: "match",
        calls: "match",
        observedCalls: 0,
        receiptCalls: 0,
      },
      dropped: [{ kind: "response.output_text.delta", count: 2 }],
    },
  };
  const huge = "x".repeat(30000);
  for (const [conversation, grounding] of [
    [
      "legacy-row",
      {
        ...stored,
        debugTrace: { ...stored.debugTrace!, providerCalls: [legacyCall] },
      },
    ],
    [
      "capped-row",
      {
        ...stored,
        summary: huge,
      },
    ],
  ] as [string, typeof stored][]) {
    conversationHistory.complete(
      conversationHistory.admit(conversation, "Question").admission,
      { content: "Answer", grounding },
    );
    const read = listRecentChatMessages(conversation).at(-1)!.grounding;
    if (conversation === "legacy-row") {
      expect(read?.debugTrace?.providerCalls[0].failure).toMatchObject({
        category: "incomplete_sdk_decoding",
        stage: "sdk_decode",
        status: 200,
        dropped: [{ kind: "response.output_text.delta", count: 2 }],
      });
    } else {
      expect(read?.debugTrace?.providerCalls[0].failure).toEqual(
        stored.debugTrace!.providerCalls[0].failure,
      );
      expect(read?.debugTrace?.truncated).toBe(true);
    }
  }
});
