import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createOpenAI } from "@ai-sdk/openai";
import { expect, it, vi } from "vitest";
import { createTrainerGeneration } from "../src/lib/ai/provider-generation";
import { TRAINER_SYSTEM_PROMPT } from "../src/lib/ai/trainer-instructions";

const authoredRequest = {
  purpose: "planner",
  system: { policy: TRAINER_SYSTEM_PROMPT, context: "Current data" },
  prompt: "Authored query",
} as const;

it("retains the Anthropic cache breakpoint and decodes the authored reply", async () => {
  const network = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({
        id: "msg_authored",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "Authored answer" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 100, output_tokens: 5 },
      }),
  );
  const model = createAnthropic({
    apiKey: "authored-not-a-credential",
    fetch: network,
  })("claude-sonnet-4-6");
  const result = await createTrainerGeneration(model)(authoredRequest);
  expect(result.text).toBe("Authored answer");
  expect(network).toHaveBeenCalledTimes(1);
  const body = JSON.parse(String(network.mock.calls[0][1]?.body));
  expect(body.system).toEqual([
    {
      type: "text",
      text: TRAINER_SYSTEM_PROMPT,
      cache_control: { type: "ephemeral" },
    },
    { type: "text", text: "Current data" },
  ]);
});

it("retains DeepSeek planner tool calls across the locked adapter", async () => {
  const network = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({
        id: "authored",
        object: "chat.completion",
        created: 1,
        model: "deepseek-chat",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_authored",
                  type: "function",
                  function: {
                    name: "getTrainingPlan",
                    arguments: "{}",
                  },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
      }),
  );
  const model = createDeepSeek({
    apiKey: "authored-not-a-credential",
    fetch: network,
  }).chat("deepseek-chat");
  const result = await createTrainerGeneration(model)(authoredRequest);
  expect(result.toolCalls).toMatchObject([
    { toolCallId: "call_authored", toolName: "getTrainingPlan", input: {} },
  ]);
  expect(network).toHaveBeenCalledTimes(1);
  const body = JSON.parse(String(network.mock.calls[0][1]?.body));
  expect(body.tool_choice).toBe("auto");
  expect(body.tools).toContainEqual(
    expect.objectContaining({
      type: "function",
      function: expect.objectContaining({ name: "getTrainingPlan" }),
    }),
  );
});

it.each([
  [
    { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
    { inputTokens: 100, outputTokens: 5 },
  ],
  [
    {
      prompt_tokens: 100,
      completion_tokens: 5,
      prompt_tokens_details: { cached_tokens: 0 },
    },
    {
      inputTokens: 100,
      outputTokens: 5,
      cacheReadTokens: 0,
      uncachedInputTokens: 100,
    },
  ],
  [
    {
      prompt_tokens: 100,
      completion_tokens: 5,
      prompt_tokens_details: { cached_tokens: 80 },
    },
    {
      inputTokens: 100,
      outputTokens: 5,
      cacheReadTokens: 80,
      uncachedInputTokens: 20,
    },
  ],
] as const)(
  "retains exact wire counter presence through locked SDK aggregation: %j",
  async (usage, expected) => {
    const network = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "authored",
            object: "chat.completion",
            created: 1,
            model: "authored",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: { role: "assistant", content: "Authored answer" },
              },
            ],
            usage,
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
    );
    const model = createOpenAI({
      apiKey: "authored-not-a-credential",
      baseURL: "http://127.0.0.1:1/v1",
      fetch: network,
    }).chat("authored");
    const generate = createTrainerGeneration(model);
    const first = await generate({
      purpose: "planner",
      system: {
        policy: TRAINER_SYSTEM_PROMPT,
        context: "date A; complete plan A",
      },
      prompt: "Authored query",
    });
    const second = await generate({
      purpose: "planner",
      system: {
        policy: TRAINER_SYSTEM_PROMPT,
        context: "date A; complete plan A; new evidence",
      },
      prompt: "Authored query",
    });
    expect(first.tokenUsage).toEqual(expected);
    expect(second.tokenUsage).toEqual(expected);
    expect(network).toHaveBeenCalledTimes(2);
    const bodies = network.mock.calls.map((call) =>
      JSON.parse(String((call as unknown as [string, RequestInit])[1].body)),
    );
    expect(bodies[0].parallel_tool_calls).toBe(true);
    expect(bodies[1].tools).toEqual(bodies[0].tools);
    expect(bodies[0].messages[0].content.split("\n\ndate A")[0]).toBe(
      TRAINER_SYSTEM_PROMPT,
    );
    expect(
      bodies[1].messages[0].content.startsWith(TRAINER_SYSTEM_PROMPT),
    ).toBe(true);
  },
);
