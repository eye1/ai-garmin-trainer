import { afterEach, expect, it, vi } from "vitest";
import { selectedModel } from "../src/lib/ai/providers";
import { createTrainerGeneration } from "../src/lib/ai/provider-generation";
import { providerFailureMessage } from "../src/lib/ai/provider-errors";
import { supportsActivityImages } from "../src/lib/ai/provider-activity-images";
import { getOptionalEnv } from "../src/lib/env";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const KEY = "sk-ant-sentinel-key";
const MODEL = "claude-test-model";

function stubAnthropic(usage: Record<string, number>) {
  vi.stubEnv("AI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", KEY);
  vi.stubEnv("ANTHROPIC_MODEL", MODEL);
  const fetchMock = vi.fn(async () =>
    Response.json({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: MODEL,
      content: [
        {
          type: "tool_use",
          id: "toolu_1",
          name: "describeGarminDatabase",
          input: {},
        },
      ],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage,
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

it("sends one cache breakpoint on the stable policy with tools and maps cache usage", async () => {
  const fetchMock = stubAnthropic({
    input_tokens: 20,
    output_tokens: 5,
    cache_creation_input_tokens: 30,
    cache_read_input_tokens: 50,
  });
  const selection = selectedModel();
  expect(selection).toMatchObject({
    provider: "anthropic",
    selectionMode: "explicit",
    modelName: MODEL,
  });
  const result = await createTrainerGeneration(selection.model)({
    purpose: "planner",
    system: { policy: "stable policy", context: "volatile context" },
    prompt: "Describe the local schema.",
  });
  const [url, init] = fetchMock.mock.calls[0] as unknown as [
    string,
    RequestInit,
  ];
  expect(String(url)).toBe("https://api.anthropic.com/v1/messages");
  expect(new Headers(init.headers).get("x-api-key")).toBe(KEY);
  const body = JSON.parse(String(init.body));
  expect(body.model).toBe(MODEL);
  expect(body.system).toEqual([
    {
      type: "text",
      text: "stable policy",
      cache_control: { type: "ephemeral" },
    },
    { type: "text", text: "volatile context" },
  ]);
  expect(JSON.stringify(body).match(/cache_control/g)).toHaveLength(1);
  expect(
    body.tools.some(
      (tool: { name: string }) => tool.name === "describeGarminDatabase",
    ),
  ).toBe(true);
  expect(body.tool_choice).toEqual({ type: "auto" });
  expect(result.toolCalls).toHaveLength(1);
  expect(result.tokenUsage).toEqual({
    inputTokens: 100,
    cacheReadTokens: 50,
    cacheWriteTokens: 30,
    uncachedInputTokens: 20,
    outputTokens: 5,
  });
});

it("keeps conversation replay refused and image exchanges unsupported for Anthropic", async () => {
  stubAnthropic({ input_tokens: 1, output_tokens: 1 });
  const selection = selectedModel();
  expect(supportsActivityImages(selection.model)).toBe(false);
  await expect(
    createTrainerGeneration(selection.model)({
      purpose: "planner",
      system: { policy: "p", context: "c" },
      prompt: "p",
      conversation: { history: [] } as never,
    }),
  ).rejects.toThrow("conversation_model_capability_unavailable");
});

it("selects Anthropic only explicitly and never substitutes another provider", () => {
  const base = { DATABASE_PATH: "./test.sqlite" };
  expect(
    getOptionalEnv({ ...base, ANTHROPIC_API_KEY: KEY }).ANTHROPIC_MODEL,
  ).toBeUndefined();
  for (const key of [undefined, "", "   ", "replace-with-anthropic-key"]) {
    vi.stubEnv("AI_PROVIDER", "anthropic");
    vi.stubEnv("ANTHROPIC_MODEL", MODEL);
    vi.stubEnv("OPENAI_API_KEY", "sk-configured");
    vi.stubEnv("DEEPSEEK_API_KEY", "ds-configured");
    vi.stubEnv("ANTHROPIC_API_KEY", key);
    expect(() => selectedModel()).toThrow(/ANTHROPIC_API_KEY/);
  }
  vi.stubEnv("AI_PROVIDER", "auto");
  vi.stubEnv("ANTHROPIC_API_KEY", KEY);
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  expect(() => selectedModel()).toThrow();
});

it.each([
  [401, undefined, /authentication\/permission/],
  [403, undefined, /authentication\/permission/],
  [429, undefined, /rate limit/],
  [402, undefined, /credits or balance exhausted/],
  [400, "billing_error", /credits or balance exhausted/],
  [400, "invalid_request_error", /rejected the model or chat\/tool/],
  [404, "not_found_error", /rejected the model or chat\/tool/],
  [413, undefined, /rejected the model or chat\/tool/],
  [422, undefined, /rejected the model or chat\/tool/],
  [529, "overloaded_error", /unavailable or overloaded/],
  [500, undefined, /unavailable or overloaded/],
])(
  "classifies Anthropic HTTP %s (%s) without copying upstream text or keys",
  (statusCode, type, expected) => {
    const error = Object.assign(
      new Error("leaked sk-ant-sentinel-key and private prompt"),
      {
        statusCode,
        data: {
          error: { type, message: "private prompt sk-ant-sentinel-key" },
        },
      },
    );
    for (const wrapped of [error, { lastError: error }]) {
      const message = providerFailureMessage("anthropic", wrapped);
      expect(message).toMatch(expected);
      expect(message).toContain("No alternate model was selected");
      expect(message).not.toContain("sk-ant-sentinel-key");
      expect(message).not.toContain("private prompt");
    }
  },
);

it("treats an unstructured error type as non-billing and redacts malformed failures", () => {
  const hostile = Object.assign(new Error("sk-ant-sentinel-key"), {
    statusCode: 400,
    data: { error: { type: "Billing credit PRIVATE text" } },
  });
  expect(providerFailureMessage("anthropic", hostile)).toMatch(/rejected/);
  for (const error of [
    new Error("sk-ant-sentinel-key"),
    { statusCode: "sk-ant-sentinel-key" },
    null,
  ]) {
    const message = providerFailureMessage("anthropic", error);
    expect(message).toMatch(/unavailable or overloaded/);
    expect(message).not.toContain("sk-ant-sentinel-key");
  }
});
