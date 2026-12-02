import { expect, it, vi } from "vitest";
import { chatgptModel } from "../src/lib/ai/chatgpt-transport";
import { createTrainerGeneration } from "../src/lib/ai/provider-generation";

const registrationId = "registration_11111111-1111-4111-8111-111111111111";
const admission = { registrationId, epoch: 1, model: "gpt-6.1-sol" };

function sse(values: unknown[]) {
  const content = values
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("");
  const bytes = new TextEncoder().encode(content);
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 23)
          controller.enqueue(bytes.slice(i, i + 23));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function setup(values: unknown[]) {
  const credential = vi.fn(async () => ({
    accessToken: "authored-private-token",
  }));
  const network = vi.fn(async () => sse(values));
  const model = chatgptModel(admission, undefined, network, credential);
  return { model, network };
}

// The Responses protocol makes function_call.id optional; call_id is the identity.
function idlessCallEvents(withUsage: boolean) {
  const call = {
    type: "function_call",
    call_id: "call_1",
    name: "getSyncStatus",
    namespace: "trainer",
    arguments: "{}",
    status: "completed",
  };
  const usage = { input_tokens: 100, output_tokens: 5 };
  return [
    {
      type: "response.created",
      response: { id: "resp_1", created_at: 1, model: admission.model },
    },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...call, arguments: "", status: "in_progress" },
    },
    {
      type: "response.function_call_arguments.delta",
      output_index: 0,
      delta: "{}",
    },
    { type: "response.output_item.done", output_index: 0, item: call },
    {
      type: "response.completed",
      response: {
        id: "resp_1",
        status: "completed",
        output: [call],
        ...(withUsage ? { usage } : {}),
      },
    },
  ];
}

it("decodes an id-less function_call without inventing an item id", async () => {
  const { model } = setup(idlessCallEvents(true));
  const result = await createTrainerGeneration(model)({
    purpose: "planner",
    system: "Policy",
    prompt: "Question",
  });
  expect(result.toolCalls).toMatchObject([
    { toolName: "getSyncStatus", toolCallId: "call_1" },
  ]);
  expect(result.toolCalls?.[0]).toMatchObject({
    providerMetadata: { openai: { namespace: "trainer" } },
  });
});

it("reports usage as absent, not zero, when a completion carries no counters", async () => {
  const { model } = setup(idlessCallEvents(false));
  const result = await createTrainerGeneration(model)({
    purpose: "planner",
    system: "Policy",
    prompt: "Question",
  });
  expect(result.toolCalls).toHaveLength(1);
  expect(result.tokenUsage?.inputTokens).toBeUndefined();
  expect(result.tokenUsage?.outputTokens).toBeUndefined();
});
