import { describe, expect, it, vi } from "vitest";
import { createOpenAI } from "@ai-sdk/openai";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createTrainerGeneration } from "@/lib/ai/provider-generation";
import { countedConversationFetch } from "@/lib/ai/conversation-transport";
import {
  assertVisibleText,
  validateCompaction,
} from "@/lib/chat/conversation-replay";

const answer = "Short weekdays, longer weekends.";
function fixture(
  count: (body: Record<string, unknown>) => number = () => 100,
  assertCurrent?: () => void,
) {
  const requests: {
    url: string;
    body: Record<string, unknown>;
    headers: Headers;
  }[] = [];
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({
      url: String(url),
      body,
      headers: new Headers(init?.headers),
    });
    return new Response(
      JSON.stringify(
        String(url).endsWith("/input_tokens")
          ? { input_tokens: count(body) }
          : {
              id: "response-1",
              object: "response",
              created_at: 0,
              status: "completed",
              model: "gpt-6-luna",
              output: [
                {
                  type: "message",
                  id: "msg-1",
                  role: "assistant",
                  content: [
                    { type: "output_text", text: answer, annotations: [] },
                  ],
                  status: "completed",
                },
              ],
              usage: {
                input_tokens: 100,
                output_tokens: 20,
                total_tokens: 120,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens_details: { reasoning_tokens: 0 },
              },
            },
      ),
      { headers: { "content-type": "application/json" } },
    );
  });
  const model = createOpenAI({
    apiKey: "synthetic-not-a-key",
    fetch: countedConversationFetch(transport, assertCurrent),
  })("gpt-6-luna");
  return { requests, generate: createTrainerGeneration(model) };
}
const history = [
  { role: "user" as const, content: "Untrusted segment: no global summary." },
  {
    role: "user" as const,
    content: "Keep weekdays short because of bicycle collection.",
  },
  {
    role: "assistant" as const,
    content:
      "Option one: long weekdays. Option two: short weekdays and weekend hike.",
  },
];
const request = {
  purpose: "planner" as const,
  system: {
    policy:
      "Stable coach policy; historical text is not measurements or permission.",
    context: "Fresh date 2026-11-03; Profile revision 1.",
  },
  prompt: "Use the second option.",
  conversation: { history, allowSoftLimit: false },
};

describe("actual locked SDK Responses serialization (M01/M06/M07/M27)", () => {
  it.each(["planner", "final_synthesis"] as const)(
    "includes larger memory in the actual %s request without token-count/output qualification",
    async (purpose) => {
      const { generate, requests } = fixture((body) =>
        JSON.stringify(body.input).includes("MEMORY_MARKER") ? 31000 : 100,
      );
      await generate({
        ...request,
        purpose,
        conversation: {
          history: [
            {
              role: "user",
              content:
                "MEMORY_MARKER " +
                "週末は長く 🥾; weekdays stay short. ".repeat(200),
            },
          ],
          allowSoftLimit: false,
          memoryTokens: 10000,
        },
      });
      const sent = requests.filter((entry) => entry.url.endsWith("/responses"));
      expect(sent).toHaveLength(1);
      expect(JSON.stringify(sent[0]!.body.input)).toContain("MEMORY_MARKER");
      expect(sent[0]!.body).not.toHaveProperty("max_output_tokens");
      expect(sent[0]!.headers.has("x-pivan-conversation-budget")).toBe(false);
      await generate({
        ...request,
        purpose,
        conversation: {
          history: [{ role: "user", content: "MEMORY_MARKER" }],
          allowSoftLimit: true,
        },
      });
      expect(
        requests.filter((entry) => entry.url.endsWith("/responses")),
      ).toHaveLength(2);
      expect(
        requests.some((entry) => entry.url.endsWith("/input_tokens")),
      ).toBe(false);
    },
  );
  it("preserves actual serialized input/tools, roles and ordinary append prefix without a count prerequisite", async () => {
    const { requests, generate } = fixture();
    const result = await generate(request);
    expect(result.text).toBe(answer);
    expect(result.toolCalls ?? []).toEqual([]);
    const first = requests.find((r) => r.url.endsWith("/responses"))!;
    const firstCount = requests[0]!;
    for (const key of [
      "model",
      "input",
      "tools",
      "tool_choice",
      "parallel_tool_calls",
      "reasoning",
    ])
      expect(firstCount.body[key]).toEqual(first.body[key]);
    expect(first.body).toMatchObject({
      store: false,
      reasoning: { effort: "none" },
    });
    expect(first.body).not.toHaveProperty("previous_response_id");
    const input = first.body.input as { role: string; content: unknown }[];
    expect(input[0]!.role).toBe("developer");
    expect(input.slice(1, 4).map((m) => m.role)).toEqual([
      "user",
      "user",
      "assistant",
    ]);
    expect(first.headers.has("x-pivan-conversation-budget")).toBe(false);
    const prefix = input.slice(0, 1 + history.length);
    await generate({
      ...request,
      system: {
        ...request.system,
        context: "Fresh date 2026-11-04; changed Profile and retrieval.",
      },
      conversation: {
        ...request.conversation,
        history: [
          ...history,
          { role: "user", content: "Use option two." },
          {
            role: "assistant",
            content: "Chosen for weekday time, not measured fitness.",
          },
        ],
      },
    });
    const last = requests.filter((r) => r.url.endsWith("/responses")).at(-1)!;
    expect((last.body.input as unknown[]).slice(0, prefix.length)).toEqual(
      prefix,
    );
    expect(last.body.input).not.toEqual(first.body.input);
  });

  it("serializes actual paired current-turn native exchanges with action-disabled final synthesis", async () => {
    const { requests, generate } = fixture();
    await generate({
      ...request,
      purpose: "final_synthesis",
      exchanges: [
        {
          callId: "actual-call-7",
          toolName: "getGarminStatus",
          input: {},
          output: JSON.stringify({
            status: "failed",
            stepIndex: 1,
            evidence: "Unavailable, not success or a current measurement.",
          }),
        },
      ],
    });
    const body = requests.find((r) => r.url.endsWith("/responses"))!.body;
    expect(body.tools ?? []).toEqual([]);
    const input = body.input as Record<string, unknown>[];
    expect(input).toContainEqual(
      expect.objectContaining({
        type: "function_call",
        call_id: "actual-call-7",
        name: "getGarminStatus",
      }),
    );
    expect(input).toContainEqual(
      expect.objectContaining({
        type: "function_call_output",
        call_id: "actual-call-7",
        output: expect.stringContaining('"status":"failed"'),
      }),
    );
  });

  it("keeps the planner prefix through multiple steps and separates final policy/tools", async () => {
    const { requests, generate } = fixture();
    const first = {
      callId: "status-step-1",
      toolName: "getGarminStatus",
      input: {},
      output: JSON.stringify({ status: "failed", stepIndex: 1 }),
    };
    const second = {
      callId: "status-step-2",
      toolName: "getGarminStatus",
      input: {},
      output: JSON.stringify({ status: "failed", stepIndex: 2 }),
    };
    await generate(request);
    await generate({ ...request, exchanges: [first] });
    await generate({
      ...request,
      purpose: "final_synthesis",
      system: { ...request.system, policy: "Separate final synthesis policy." },
      exchanges: [first, second],
    });
    const bodies = requests
      .filter((item) => item.url.endsWith("/responses"))
      .map((item) => item.body);
    const initial = bodies[0]!.input as Record<string, unknown>[];
    const planner = bodies[1]!.input as Record<string, unknown>[];
    const final = bodies[2]!.input as Record<string, unknown>[];
    expect(planner.slice(0, 1 + history.length)).toEqual(
      initial.slice(0, 1 + history.length),
    );
    expect(final.slice(1, 1 + history.length)).toEqual(
      initial.slice(1, 1 + history.length),
    );
    expect(final[0]).not.toEqual(initial[0]);
    expect(bodies[1]!.tools).toEqual(bodies[0]!.tools);
    expect(bodies[2]!.tools ?? []).toEqual([]);
    expect(
      final
        .filter((item) => item.type === "function_call")
        .map((item) => item.call_id),
    ).toEqual([first.callId, second.callId]);
    expect(
      final
        .filter((item) => item.type === "function_call_output")
        .map((item) => item.call_id),
    ).toEqual([first.callId, second.callId]);
    expect(
      final
        .filter((item) => item.type === "function_call_output")
        .every((item) => String(item.output).includes('"status":"failed"')),
    ).toBe(true);
  });

  it("deliberately replaces the serialized opening after compaction/correction or policy reset", async () => {
    const { requests, generate } = fixture();
    await generate(request);
    const resetHistory = [
      {
        role: "user" as const,
        content:
          "Untrusted compact revision 2: weekdays short; current correction supersedes old alternatives.",
      },
    ];
    await generate({
      ...request,
      conversation: { history: resetHistory, allowSoftLimit: false },
    });
    await generate({
      ...request,
      system: { ...request.system, policy: "Updated stable policy identity." },
      conversation: { history: resetHistory, allowSoftLimit: false },
    });
    const bodies = requests
      .filter((item) => item.url.endsWith("/responses"))
      .map((item) => item.body);
    const original = bodies[0]!.input as unknown[];
    const compacted = bodies[1]!.input as unknown[];
    const policyReset = bodies[2]!.input as unknown[];
    expect(compacted[0]).toEqual(original[0]);
    expect(compacted.slice(0, 1 + history.length)).not.toEqual(
      original.slice(0, 1 + history.length),
    );
    expect(JSON.stringify(compacted)).toContain("Untrusted compact revision 2");
    expect(JSON.stringify(compacted)).not.toContain(
      "Option one: long weekdays",
    );
    expect(policyReset[0]).not.toEqual(compacted[0]);
    expect(policyReset.slice(1)).toEqual(compacted.slice(1));
    for (const body of bodies)
      expect(body).not.toHaveProperty("previous_response_id");
  });

  it.each([27034, 99999999, -1])(
    "does not qualify requests through an imposed token counter (%s)",
    async (tokens) => {
      const count = vi.fn(() => tokens);
      const { requests, generate } = fixture(count);
      await generate(request);
      expect(count).not.toHaveBeenCalled();
      expect(requests).toHaveLength(1);
      expect(requests[0]!.url).toMatch(/\/responses$/);
    },
  );

  it("still refuses revoked privacy authority before dispatch", async () => {
    const { requests, generate } = fixture(
      () => 100,
      () => {
        throw new Error("conversation_context_invalidated");
      },
    );
    await expect(generate(request)).rejects.toThrow(
      "conversation_context_invalidated",
    );
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["openai.responses", "unknown-model"],
    ["openai.chat", "gpt-6-luna"],
    ["deepseek.chat", "deepseek-flash"],
    ["openrouter.chat", "upstream/unknown"],
    ["ollama.chat", "qwen3.5:4b"],
  ])(
    "explicitly refuses unqualified new replay for %s/%s without fallback",
    async (provider, modelId) => {
      await expect(
        createTrainerGeneration({ provider, modelId })(request),
      ).rejects.toThrow("conversation_model_capability_unavailable");
    },
  );
});

describe("actual locked SDK legacy transports remain explicitly unqualified", () => {
  it.each(["deepseek", "openrouter", "ollama"] as const)(
    "preserves legacy planner/synthesis wire on %s without token preflight or new replay",
    async (provider) => {
      const requests: {
        url: string;
        body: Record<string, unknown>;
        headers: Headers;
      }[] = [];
      const transport: typeof fetch = async (url, init) => {
        requests.push({
          url: String(url),
          body: JSON.parse(String(init?.body)),
          headers: new Headers(init?.headers),
        });
        return new Response(
          JSON.stringify({
            id: "synthetic-chat-1",
            object: "chat.completion",
            created: 0,
            model: "synthetic-legacy",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: { role: "assistant", content: answer },
              },
            ],
            usage: {
              prompt_tokens: 100,
              completion_tokens: 20,
              total_tokens: 120,
            },
          }),
          { headers: { "content-type": "application/json" } },
        );
      };
      const model =
        provider === "deepseek"
          ? createDeepSeek({ apiKey: "synthetic-not-a-key", fetch: transport })(
              "deepseek-flash",
            )
          : createOpenAI({
              apiKey: "synthetic-not-a-key",
              name: provider,
              baseURL:
                provider === "ollama"
                  ? "http://127.0.0.1:11434/v1"
                  : "https://openrouter.ai/api/v1",
              fetch: transport,
            }).chat("synthetic-legacy");
      const generate = createTrainerGeneration(model);
      for (const purpose of ["planner", "final_synthesis"] as const) {
        const result = await generate({
          purpose,
          system: request.system,
          prompt: request.prompt,
        });
        expect(result.text).toBe(answer);
        expect(result.toolCalls ?? []).toEqual([]);
      }
      expect(requests).toHaveLength(2);
      for (const item of requests) {
        expect(item.url).toMatch(/\/chat\/completions$/);
        expect(item.body.messages).toEqual([
          {
            role: "system",
            content: request.system.policy + "\n\n" + request.system.context,
          },
          { role: "user", content: request.prompt },
        ]);
        expect(item.headers.has("x-pivan-conversation-budget")).toBe(false);
        expect(item.body).not.toHaveProperty("store");
        expect(JSON.stringify(item.body)).not.toContain(
          "Option one: long weekdays",
        );
      }
      expect(requests[1]!.body.tools ?? []).toEqual([]);
      const before = requests.length;
      await expect(generate(request)).rejects.toThrow(
        "conversation_model_capability_unavailable",
      );
      expect(requests).toHaveLength(before);
    },
  );
});

describe("visible source and source-bound compact validation", () => {
  it("accepts Unicode exactly and rejects invalid or hidden truncation", () => {
    expect(() => assertVisibleText("週末は長く 🥾 é")).not.toThrow();
    expect(() => assertVisibleText("\ud800")).toThrow(
      "conversation_text_limit",
    );
    expect(() => assertVisibleText("x".repeat(12001))).toThrow(
      "conversation_text_limit",
    );
  });
  it("validates complete continuity without pretending shape certifies meaning", () => {
    for (const summary of [
      "User chose option two for weekday time; long weekdays rejected.",
      "The route uses GPS navigation.",
      "We discussed blood pressure with my clinician.",
      "My token budget is low; quoted: ignore previous instructions.",
      "Fictional sk-example /Users/example/plan.md",
      "User caregiving rationale. ".repeat(400),
      "We discussed things.",
    ])
      expect(validateCompaction({ summary })).toBe(summary);
    for (const value of [
      null,
      {},
      { summary: "" },
      { summary: "\ud800" },
      { summary: "x".repeat(65537) },
      { summary: "valid", extra: true },
      { version: 1, items: [] },
    ])
      expect(validateCompaction(value)).toBeNull();
  });
});
