import { createOpenAI } from "@ai-sdk/openai";
import { APICallError, TypeValidationError, JSONParseError } from "ai";
import { nativeChatgptCredential } from "./chatgpt-connection";
import { cancelWithoutMaskingOutcome } from "../stream-cleanup";
import { trainerToolContracts } from "./tool-contracts";
import { safeFailureCategory, safeFailureDiagnostic } from "./provider-errors";
import { connectPhaseFailed } from "../diagnostics/provider-failure";
import type { ProviderFailureDiagnostic } from "./debug-types";

export const CHATGPT_NAMESPACE = "trainer";
export type ChatgptAdmission = {
  registrationId: string;
  epoch: number;
  model: string;
};
export class ChatgptRequestError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly requestId?: string;
  readonly failure: ProviderFailureDiagnostic;
  constructor(
    code: string,
    status?: number,
    requestId?: string,
    context: Partial<ProviderFailureDiagnostic> = {},
  ) {
    const category = safeFailureCategory(code);
    super(`ChatGPT plan request unavailable (${category}). No paid fallback.`);
    this.code = category;
    this.failure = safeFailureDiagnostic({
      ...context,
      category,
      stage: context.stage ?? "generation",
      status,
      requestId,
    })!;
    this.status = this.failure.status;
    this.requestId = this.failure.requestId;
  }
}
export function chatgptGenerationFailure(error: unknown): ChatgptRequestError {
  let current = error;
  for (let depth = 0; depth < 3; depth += 1) {
    if (current instanceof ChatgptRequestError) return current;
    if (
      TypeValidationError.isInstance(current) ||
      JSONParseError.isInstance(current)
    )
      return new ChatgptRequestError(
        "response_decoding_failed",
        undefined,
        undefined,
        { stage: "sdk_decode" },
      );
    if (!APICallError.isInstance(current)) break;
    if (current.cause) current = current.cause;
    else
      return new ChatgptRequestError(
        Number.isInteger(current.statusCode)
          ? `http_${current.statusCode}`
          : "provider_transport_failed",
        current.statusCode,
        undefined,
        { stage: "upstream_request" },
      );
  }
  return new ChatgptRequestError("generation_failed");
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
type ValidatedEvent = Record<string, unknown>;
type ResponsesModel = ReturnType<ReturnType<typeof createOpenAI>["responses"]>;
type ChatgptStreamPart =
  Awaited<ReturnType<ResponsesModel["doStream"]>> extends {
    stream: ReadableStream<infer Part>;
  }
    ? Part
    : never;
type StreamHandoff = {
  events: ReadableStreamDefaultReader<ValidatedEvent>;
  names: Set<string>;
  finalize: () => Promise<void>;
  stop: () => void;
  abort: () => void;
  fail: (error: unknown) => ChatgptRequestError;
};
const CALL_ID = /^[A-Za-z0-9_-]{1,256}$/;

const counter = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
const safeCode = safeFailureCategory;
async function unsupportedResponse(
  response: Response,
): Promise<ChatgptRequestError> {
  const mime = response.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  let kind =
    mime === "application/json"
      ? "json"
      : mime === "text/html"
        ? "html"
        : mime
          ? "other"
          : "missing_type";
  const reader = response.body?.getReader();
  let bytes = new Uint8Array();
  if (reader) {
    try {
      if (kind === "json") {
        let truncated = false;
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          if (bytes.length + part.value.length > 16384) {
            truncated = true;
            break;
          }
          const next = new Uint8Array(bytes.length + part.value.length);
          next.set(bytes);
          next.set(part.value, bytes.length);
          bytes.fill(0);
          bytes = next;
        }
        const text = new TextDecoder().decode(bytes);
        if (truncated) kind = "bounded_body";
        else if (!bytes.length)
          kind = response.url ? "empty_body" : "empty_body_no_url";
        else if (/^(?:data|event):/m.test(text)) kind = "sse_like";
        const value: unknown =
          truncated || !bytes.length || kind === "sse_like"
            ? undefined
            : JSON.parse(text);
        if (record(value)) {
          if (record(value.error)) kind = "json_error";
          else if (value.object === "response")
            kind =
              value.status === "completed"
                ? "json_completed"
                : "json_incomplete";
          else kind = "json_other";
        }
      }
    } catch {
      kind = "json";
    } finally {
      bytes.fill(0);
      await cancelWithoutMaskingOutcome(reader);
      reader.releaseLock();
    }
  }
  if (!reader) kind = response.url ? "empty_body" : "empty_body_no_url";
  return new ChatgptRequestError(
    `unsupported_response_${response.status}_${kind}`,
    response.status,
  );
}
function validateCalls(output: unknown, names: Set<string>): void {
  if (!Array.isArray(output)) throw new ChatgptRequestError("malformed_stream");
  const calls = new Set<string>();
  for (const item of output) {
    if (!record(item)) throw new ChatgptRequestError("malformed_stream");
    if (item.type === "function_call") {
      if (
        item.status !== "completed" ||
        item.namespace !== CHATGPT_NAMESPACE ||
        typeof item.name !== "string" ||
        !names.has(item.name) ||
        !Object.hasOwn(trainerToolContracts, item.name) ||
        typeof item.call_id !== "string" ||
        !CALL_ID.test(item.call_id) ||
        calls.has(item.call_id) ||
        typeof item.arguments !== "string" ||
        item.arguments.length > 128 * 1024
      )
        throw new ChatgptRequestError("unsupported_tool_call");
      let input: unknown;
      try {
        input = JSON.parse(item.arguments);
      } catch {
        throw new ChatgptRequestError("malformed_tool_arguments");
      }
      if (!record(input))
        throw new ChatgptRequestError("malformed_tool_arguments");
      calls.add(item.call_id);
    } else if (!["message", "reasoning"].includes(item.type as string))
      throw new ChatgptRequestError("unsupported_output");
  }
}
function validatedEvents(
  response: Response,
  names: Set<string>,
  current: () => void,
  created: (value: unknown) => void,
  failure: (
    error: unknown,
    stage: ProviderFailureDiagnostic["stage"],
  ) => ChatgptRequestError,
): ReadableStream<ValidatedEvent> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "",
    total = 0,
    completed = false;
  function event(text: string): ValidatedEvent | undefined {
    const lines = text.split(/\r?\n/);
    const data = lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) return undefined;
    if (data === "[DONE]") {
      if (!completed) throw new ChatgptRequestError("missing_completion");
      return undefined;
    }
    if (completed) throw new ChatgptRequestError("events_after_completion");
    let value: unknown;
    try {
      value = JSON.parse(data);
    } catch {
      throw new ChatgptRequestError("malformed_stream");
    }
    if (!record(value) || typeof value.type !== "string")
      throw new ChatgptRequestError("malformed_stream");
    if (value.type === "response.created") created(value.response);
    if (
      ["response.failed", "response.incomplete", "error"].includes(value.type)
    ) {
      const error =
        record(value.response) && record(value.response.error)
          ? value.response.error
          : record(value.error)
            ? value.error
            : value;
      throw new ChatgptRequestError(
        value.type === "response.incomplete"
          ? "response_incomplete"
          : safeCode(error.code),
        response.status,
        response.headers.get("x-request-id") ?? undefined,
      );
    }
    if (
      value.type === "response.output_item.added" ||
      value.type === "response.output_item.done"
    ) {
      if (!record(value.item))
        throw new ChatgptRequestError("malformed_stream");
      if (
        value.item.type === "function_call" &&
        (value.item.namespace !== CHATGPT_NAMESPACE ||
          typeof value.item.name !== "string" ||
          !names.has(value.item.name) ||
          !Object.hasOwn(trainerToolContracts, value.item.name) ||
          (value.type === "response.output_item.done" &&
            value.item.status !== "completed"))
      )
        throw new ChatgptRequestError("unsupported_tool_call");
    }
    if (value.type === "response.completed") {
      if (!record(value.response) || value.response.status !== "completed")
        throw new ChatgptRequestError("malformed_completion");
      completed = true;
    }
    return value;
  }
  const source = response.body!.getReader();
  const observed = new ReadableStream<Uint8Array>({
    async pull(out) {
      try {
        const next = await source.read();
        if (next.done) out.close();
        else out.enqueue(next.value);
      } catch (error) {
        out.error(failure(error, "upstream_read"));
      }
    },
    async cancel() {
      await cancelWithoutMaskingOutcome(source);
    },
  });
  return observed.pipeThrough(
    new TransformStream<Uint8Array, ValidatedEvent>({
      transform(chunk, controller) {
        current();
        total += chunk.length;
        if (total > 4 * 1024 * 1024)
          throw new ChatgptRequestError("stream_too_large");
        pending += decoder.decode(chunk, { stream: true });
        if (pending.length > 1024 * 1024)
          throw new ChatgptRequestError("stream_event_too_large");
        for (;;) {
          const match = /\r?\n\r?\n/.exec(pending);
          if (!match) break;
          const value = event(pending.slice(0, match.index));
          pending = pending.slice(match.index + match[0].length);
          if (value) controller.enqueue(value);
        }
      },
      flush(controller) {
        current();
        pending += decoder.decode();
        if (pending.trim()) {
          const value = event(pending);
          if (value) controller.enqueue(value);
        }
        if (!completed) throw new ChatgptRequestError("missing_completion");
      },
    }),
  );
}
function observedUsage(response: Record<string, unknown>) {
  const raw: Record<string, unknown> = record(response.usage)
    ? response.usage
    : {};
  const details: Record<string, unknown> = record(raw.input_tokens_details)
    ? raw.input_tokens_details
    : {};
  const input = counter(raw.input_tokens);
  const output = counter(raw.output_tokens);
  const cached = counter(details.cached_tokens);
  const cacheWrite = counter(details.cache_write_tokens);
  return {
    inputTokens: {
      total: input,
      noCache: undefined,
      cacheRead: cached,
      cacheWrite,
    },
    outputTokens: { total: output, text: undefined, reasoning: undefined },
    raw: {
      ...(input !== undefined ? { input_tokens: input } : {}),
      ...(output !== undefined ? { output_tokens: output } : {}),
      input_tokens_details: {
        ...(cached !== undefined ? { cached_tokens: cached } : {}),
        ...(cacheWrite !== undefined ? { cache_write_tokens: cacheWrite } : {}),
      },
    },
  };
}
type OpenMessage = {
  kind: "message";
  partId: string;
  itemId?: string;
  text: string;
};
type OpenCall = {
  kind: "call";
  callId: string;
  name: string;
  itemId?: string;
  arguments: string;
  streamed: boolean;
};
const itemIdOf = (item: Record<string, unknown>): string | undefined => {
  if (item.id === undefined) return undefined;
  if (typeof item.id !== "string")
    throw new ChatgptRequestError("malformed_stream");
  return item.id;
};
const messageMetadata = (itemId: string | undefined) =>
  itemId === undefined ? undefined : { openai: { itemId } };
const callMetadata = (itemId: string | undefined) => ({
  openai: {
    namespace: CHATGPT_NAMESPACE,
    ...(itemId === undefined ? {} : { itemId }),
  },
});
const sameTarget = (expected: string | undefined, actual: unknown) =>
  actual === undefined || expected === undefined || actual === expected;
function responseDecoder(names: Set<string>) {
  const open = new Map<number, OpenMessage | OpenCall>();
  const finished = new Map<number, Record<string, unknown>>();
  const streamedText = new Map<number, string>();
  let completion:
    { usage: ReturnType<typeof observedUsage>; calls: boolean } | undefined;
  const indexOf = (value: unknown): number => {
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > 4096
    )
      throw new ChatgptRequestError("malformed_stream");
    return value;
  };
  const finishedItems = () =>
    [...finished.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
  function startCall(
    index: number,
    item: Record<string, unknown>,
  ): { call: OpenCall; part: ChatgptStreamPart } {
    if (typeof item.call_id !== "string" || !CALL_ID.test(item.call_id))
      throw new ChatgptRequestError("unsupported_tool_call");
    const call: OpenCall = {
      kind: "call",
      callId: item.call_id,
      name: String(item.name),
      itemId: itemIdOf(item),
      arguments: "",
      streamed: false,
    };
    open.set(index, call);
    return {
      call,
      part: { type: "tool-input-start", id: call.callId, toolName: call.name },
    };
  }
  function metadata(value: unknown): ChatgptStreamPart[] {
    if (!record(value)) return [];
    const response = value.response;
    if (
      !record(response) ||
      typeof response.id !== "string" ||
      typeof response.created_at !== "number" ||
      !Number.isFinite(response.created_at) ||
      typeof response.model !== "string"
    )
      return [];
    return [
      {
        type: "response-metadata",
        id: response.id,
        timestamp: new Date(response.created_at * 1000),
        modelId: response.model,
      },
    ];
  }
  function added(value: ValidatedEvent): ChatgptStreamPart[] {
    const index = indexOf(value.output_index);
    const item = value.item as Record<string, unknown>;
    if (open.has(index) || finished.has(index))
      throw new ChatgptRequestError("malformed_stream");
    if (item.type === "message") {
      const message: OpenMessage = {
        kind: "message",
        partId: `message-${index}`,
        itemId: itemIdOf(item),
        text: "",
      };
      open.set(index, message);
      return [
        {
          type: "text-start",
          id: message.partId,
          providerMetadata: messageMetadata(message.itemId),
        },
      ];
    }
    if (item.type === "function_call") return [startCall(index, item).part];
    return [];
  }
  function deltaTarget(value: ValidatedEvent): OpenMessage | OpenCall {
    const entry =
      value.output_index === undefined
        ? [...open.values()].find(
            (candidate) =>
              candidate.itemId !== undefined &&
              candidate.itemId === value.item_id,
          )
        : open.get(indexOf(value.output_index));
    if (!entry || !sameTarget(entry.itemId, value.item_id))
      throw new ChatgptRequestError("malformed_stream");
    return entry;
  }
  function textDelta(value: ValidatedEvent): ChatgptStreamPart[] {
    const entry = deltaTarget(value);
    if (entry.kind !== "message" || typeof value.delta !== "string")
      throw new ChatgptRequestError("malformed_stream");
    entry.text += value.delta;
    return [{ type: "text-delta", id: entry.partId, delta: value.delta }];
  }
  function argumentsDelta(value: ValidatedEvent): ChatgptStreamPart[] {
    const entry = deltaTarget(value);
    if (entry.kind !== "call" || typeof value.delta !== "string")
      throw new ChatgptRequestError("malformed_stream");
    entry.arguments += value.delta;
    entry.streamed = true;
    return [{ type: "tool-input-delta", id: entry.callId, delta: value.delta }];
  }
  function itemDone(value: ValidatedEvent): ChatgptStreamPart[] {
    const index = indexOf(value.output_index);
    if (finished.has(index)) throw new ChatgptRequestError("malformed_stream");
    const item = value.item as Record<string, unknown>;
    const entry = open.get(index);
    finished.set(index, item);
    if (item.type === "message") {
      if (entry?.kind !== "message")
        throw new ChatgptRequestError("malformed_stream");
      open.delete(index);
      streamedText.set(index, entry.text);
      return [
        {
          type: "text-end",
          id: entry.partId,
          providerMetadata: messageMetadata(entry.itemId),
        },
      ];
    }
    if (item.type === "function_call") {
      const parts: ChatgptStreamPart[] = [];
      let call: OpenCall;
      if (entry === undefined) {
        const started = startCall(index, item);
        call = started.call;
        parts.push(started.part);
      } else if (entry.kind === "call") call = entry;
      else throw new ChatgptRequestError("malformed_stream");
      open.delete(index);
      if (item.call_id !== call.callId || item.name !== call.name)
        throw new ChatgptRequestError("malformed_stream");
      if (typeof item.arguments !== "string")
        throw new ChatgptRequestError("unsupported_tool_call");
      if (call.streamed && item.arguments !== call.arguments)
        throw new ChatgptRequestError("malformed_completion");
      parts.push(
        {
          type: "tool-input-end",
          id: call.callId,
          providerMetadata: callMetadata(call.itemId),
        },
        {
          type: "tool-call",
          toolCallId: call.callId,
          toolName: call.name,
          input: item.arguments,
          providerMetadata: callMetadata(call.itemId),
        },
      );
      return parts;
    }
    if (entry !== undefined) throw new ChatgptRequestError("malformed_stream");
    return [];
  }
  function complete(value: ValidatedEvent): void {
    if (open.size) throw new ChatgptRequestError("malformed_completion");
    const response = value.response as Record<string, unknown>;
    const terminal = response.output;
    const emptyTerminal =
      terminal === undefined || (Array.isArray(terminal) && !terminal.length);
    const output = emptyTerminal ? finishedItems() : terminal;
    validateCalls(output, names);
    const items = output as Record<string, unknown>[];
    const text = items
      .filter((item) => item.type === "message")
      .flatMap((item) => (Array.isArray(item.content) ? item.content : []))
      .filter((part: unknown) => record(part) && part.type === "output_text")
      .map((part: { text?: unknown }) =>
        typeof part.text === "string" ? part.text : "",
      )
      .join("");
    const streamed = [...streamedText.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, value]) => value)
      .join("");
    if (text !== streamed)
      throw new ChatgptRequestError("malformed_completion");
    const callsOf = (list: Record<string, unknown>[]) =>
      list
        .filter((item) => item.type === "function_call")
        .map((item) => ({
          call_id: item.call_id,
          name: item.name,
          arguments: item.arguments,
        }));
    if (
      JSON.stringify(callsOf(items)) !==
      JSON.stringify(callsOf(finishedItems()))
    )
      throw new ChatgptRequestError("malformed_completion");
    completion = {
      usage: observedUsage(response),
      calls: items.some((item) => item.type === "function_call"),
    };
  }
  return {
    accept(value: ValidatedEvent): ChatgptStreamPart[] {
      switch (value.type) {
        case "response.created":
          return metadata(value.response);
        case "response.output_item.added":
          return added(value);
        case "response.output_text.delta":
          return textDelta(value);
        case "response.function_call_arguments.delta":
          return argumentsDelta(value);
        case "response.output_item.done":
          return itemDone(value);
        case "response.completed":
          complete(value);
          return [];
        default:
          return [];
      }
    },
    end(): ChatgptStreamPart[] {
      if (!completion) throw new ChatgptRequestError("missing_completion");
      return [
        {
          type: "finish",
          usage: completion.usage,
          finishReason: {
            unified: completion.calls ? "tool-calls" : "stop",
            raw: undefined,
          },
        },
      ];
    },
  };
}
function chatgptFetch(
  admission: ChatgptAdmission,
  assertCurrent: () => void = () => {},
  transport: typeof fetch = fetch,
  credential = nativeChatgptCredential,
  publish: (value: StreamHandoff) => void = () => {},
  observe: (value: Partial<ProviderFailureDiagnostic>) => void = () => {},
): typeof fetch {
  return async (url, init) => {
    const started = performance.now();
    let responseStatus: number | undefined;
    let requestId: string | undefined;
    let responseCorrelation: ProviderFailureDiagnostic["responseCorrelation"];
    let createdSeen = false,
      correlationInvalid = false;
    const context = () => ({
      status: responseStatus,
      requestId,
      responseCorrelation,
    });
    const created = (value: unknown) => {
      const correlation =
        record(value) &&
        typeof value.created_at === "number" &&
        Number.isFinite(value.created_at) &&
        typeof value.model === "string"
          ? safeFailureDiagnostic({
              category: "request_failed",
              stage: "sdk_decode",
              responseCorrelation: { source: "response.created", id: value.id },
            })?.responseCorrelation
          : undefined;
      if (
        !correlation ||
        (createdSeen && correlation.id !== responseCorrelation?.id)
      )
        correlationInvalid = true;
      createdSeen = true;
      responseCorrelation = correlationInvalid ? undefined : correlation;
      observe(context());
    };
    let invalidation: ChatgptRequestError | undefined;
    const failure = (
      error: unknown,
      stage: ProviderFailureDiagnostic["stage"],
    ) => {
      const typed = error instanceof ChatgptRequestError ? error : undefined;
      const origin =
        typed?.failure.stage !== "generation"
          ? typed?.failure.stage
          : undefined;
      return new ChatgptRequestError(
        typed?.code ??
          (stage === "upstream_read"
            ? "stream_interrupted"
            : "request_interrupted"),
        typed?.status ?? responseStatus,
        typed?.requestId ?? requestId,
        {
          ...typed?.failure,
          responseCorrelation,
          stage: origin ?? stage,
          elapsedMs: Math.floor(performance.now() - started),
        },
      );
    };
    const admissionCurrent = () => {
      try {
        assertCurrent();
      } catch {
        throw failure(
          new ChatgptRequestError("admission_invalidated"),
          "local_admission",
        );
      }
    };
    if (
      String(url) !== "https://api.openai.com/v1/responses" ||
      init?.method !== "POST" ||
      typeof init.body !== "string" ||
      init.body.length > 1024 * 1024
    )
      throw new ChatgptRequestError("unsupported_request");
    const body: unknown = JSON.parse(init.body);
    const allowed = [
      "model",
      "input",
      "instructions",
      "store",
      "stream",
      "tools",
      "tool_choice",
      "parallel_tool_calls",
      "text",
      "include",
      "reasoning",
    ];
    if (
      !record(body) ||
      Object.keys(body).some((key) => !allowed.includes(key)) ||
      (body.reasoning !== undefined &&
        (!record(body.reasoning) ||
          Object.keys(body.reasoning).join() !== "effort" ||
          !["none", "low"].includes(body.reasoning.effort as string))) ||
      (body.include !== undefined &&
        (body.reasoning === undefined ||
          JSON.stringify(body.include) !==
            '["reasoning.encrypted_content"]')) ||
      body.model !== admission.model ||
      body.store !== false ||
      body.stream !== true ||
      !Array.isArray(body.input) ||
      body.input.some(
        (item) =>
          !record(item) ||
          item.role === "system" ||
          ![
            undefined,
            "message",
            "function_call",
            "function_call_output",
            "reasoning",
          ].includes(item.type as string | undefined),
      )
    )
      throw new ChatgptRequestError("unsupported_request");
    const names = new Set<string>();
    if (body.tools !== undefined) {
      if (!Array.isArray(body.tools) || body.tools.length !== 1)
        throw new ChatgptRequestError("unsupported_tools");
      const namespace: unknown = body.tools[0];
      if (
        !record(namespace) ||
        namespace.type !== "namespace" ||
        namespace.name !== CHATGPT_NAMESPACE ||
        !Array.isArray(namespace.tools)
      )
        throw new ChatgptRequestError("unsupported_tools");
      for (const tool of namespace.tools) {
        if (
          !record(tool) ||
          tool.type !== "function" ||
          typeof tool.name !== "string" ||
          !Object.hasOwn(trainerToolContracts, tool.name) ||
          names.has(tool.name)
        )
          throw new ChatgptRequestError("unsupported_tools");
        names.add(tool.name);
      }
    }
    for (const item of body.input) {
      if (
        record(item) &&
        item.type === "function_call" &&
        (item.namespace !== CHATGPT_NAMESPACE ||
          typeof item.name !== "string" ||
          !Object.hasOwn(trainerToolContracts, item.name) ||
          (names.size && !names.has(item.name)))
      )
        throw new ChatgptRequestError("unsupported_tool_call");
    }
    admissionCurrent();
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      init.signal ?? AbortSignal.timeout(180000),
    ]);
    let polling = false;
    let stopped = false;
    let pollController: AbortController | undefined;
    const current = () => {
      if (signal.aborted)
        throw (
          invalidation ??
          failure(new ChatgptRequestError("request_aborted"), "aborted")
        );
      admissionCurrent();
    };
    let accessToken: string | undefined;
    try {
      ({ accessToken } = await credential(
        "credential",
        admission.registrationId,
        admission.epoch,
        signal,
      ));
    } catch {
      if (signal.aborted) current();
      throw failure(
        new ChatgptRequestError("connection_unavailable"),
        "native_credential",
      );
    }
    current();
    const timer = setInterval(() => {
      if (polling) return;
      polling = true;
      pollController = new AbortController();
      const pollSignal = AbortSignal.any([signal, pollController.signal]);
      credential(
        "current",
        admission.registrationId,
        admission.epoch,
        pollSignal,
      )
        .catch(() => {
          if (signal.aborted || stopped) return;
          invalidation = failure(
            new ChatgptRequestError("connection_invalidated"),
            "native_poll",
          );
          controller.abort(invalidation);
        })
        .finally(() => {
          polling = false;
        });
    }, 1000);
    const stop = () => {
      stopped = true;
      clearInterval(timer);
      pollController?.abort();
      signal.removeEventListener("abort", stop);
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      const response = await transport("https://api.openai.com/v1/responses", {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          Accept: "text/event-stream",
        },
        body: init.body,
        signal,
      });
      responseStatus = response.status;
      requestId = response.headers.get("x-request-id") ?? undefined;
      observe(context());
      current();
      if (!response.ok) {
        stop();
        let code = `http_${response.status}`;
        const reader = response.body?.getReader();
        if (reader) {
          let bytes = 0,
            text = "";
          try {
            for (;;) {
              const part = await reader.read();
              if (part.done) break;
              bytes += part.value.length;
              if (bytes > 16384) break;
              text += new TextDecoder().decode(part.value);
            }
            const value: unknown = JSON.parse(text);
            if (record(value) && record(value.error))
              code = safeCode(value.error.code);
          } catch {
            code = `http_${response.status}`;
          } finally {
            await cancelWithoutMaskingOutcome(reader);
            reader.releaseLock();
          }
        }
        throw new ChatgptRequestError(
          code,
          response.status,
          response.headers.get("x-request-id") ?? undefined,
        );
      }
      const media = response.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase();
      if (!response.body || (media && media !== "text/event-stream"))
        throw await unsupportedResponse(response);
      const reader = validatedEvents(
        response,
        names,
        current,
        created,
        (error, stage) =>
          signal.aborted
            ? failure(
                invalidation ?? new ChatgptRequestError("request_aborted"),
                "aborted",
              )
            : failure(error, stage),
      ).getReader();
      const finalize = async () => {
        stop();
        try {
          await credential(
            "current",
            admission.registrationId,
            admission.epoch,
            signal,
          );
        } catch {
          if (signal.aborted) current();
          throw failure(
            new ChatgptRequestError("connection_invalidated"),
            "native_final_current",
          );
        }
        current();
        stop();
      };
      publish({
        events: reader,
        names,
        finalize,
        stop,
        abort: () => controller.abort(),
        fail: (error) =>
          signal.aborted
            ? failure(
                invalidation ?? new ChatgptRequestError("request_aborted"),
                "aborted",
              )
            : failure(error, "stream_validation"),
      });
      const minimal = new ReadableStream<Uint8Array>({
        start(out) {
          out.close();
        },
      });
      const headers = new Headers(response.headers);
      headers.set("content-type", "text/event-stream");
      return new Response(minimal, {
        status: response.status,
        headers,
      });
    } catch (error) {
      stop();
      throw signal.aborted
        ? failure(
            invalidation ?? new ChatgptRequestError("request_aborted"),
            "aborted",
          )
        : failure(
            responseStatus === undefined && connectPhaseFailed(error)
              ? new ChatgptRequestError(
                  "request_interrupted",
                  undefined,
                  undefined,
                  {
                    stage: "upstream_request",
                    connectFailed: true,
                  },
                )
              : error,
            "upstream_request",
          );
    }
  };
}
export function chatgptModel(
  admission: ChatgptAdmission,
  assertCurrent?: () => void,
  transport?: typeof fetch,
  credential = nativeChatgptCredential,
) {
  const identity = createOpenAI({
    name: "chatgpt",
    apiKey: "native-owned-not-an-api-key",
  }).responses(admission.model);
  const doStream: typeof identity.doStream = async (options) => {
    const started = performance.now();
    const channel: { handoff?: StreamHandoff } = {};
    let context: Partial<ProviderFailureDiagnostic> = {};
    const diagnostic = (error: unknown) => {
      const failure = chatgptGenerationFailure(error);
      return new ChatgptRequestError(
        failure.code,
        failure.status ?? context.status,
        failure.requestId ?? context.requestId,
        {
          ...context,
          ...failure.failure,
          elapsedMs: Math.floor(performance.now() - started),
        },
      );
    };
    const model = createOpenAI({
      name: "chatgpt",
      apiKey: "native-owned-not-an-api-key",
      fetch: chatgptFetch(
        admission,
        assertCurrent,
        transport,
        credential,
        (value) => {
          channel.handoff = value;
        },
        (value) => {
          context = value;
        },
      ),
    }).responses(admission.model);
    const result = await model.doStream(options);
    const source = channel.handoff;
    if (!source) throw new ChatgptRequestError("generation_failed");
    const decoder = responseDecoder(source.names);
    return {
      ...result,
      stream: new ReadableStream<ChatgptStreamPart>({
        start(out) {
          out.enqueue({ type: "stream-start", warnings: [] });
        },
        async pull(out) {
          try {
            for (;;) {
              const next = await source.events.read();
              if (next.done) {
                await source.finalize();
                for (const part of decoder.end()) out.enqueue(part);
                out.close();
                return;
              }
              const parts = decoder.accept(next.value);
              if (parts.length) {
                for (const part of parts) out.enqueue(part);
                return;
              }
            }
          } catch (error) {
            source.stop();
            await cancelWithoutMaskingOutcome(source.events);
            out.error(diagnostic(source.fail(error)));
          }
        },
        async cancel(reason) {
          source.stop();
          source.abort();
          await cancelWithoutMaskingOutcome(source.events, reason);
        },
      }),
    };
  };
  return {
    specificationVersion: identity.specificationVersion,
    provider: identity.provider,
    modelId: identity.modelId,
    supportedUrls: identity.supportedUrls,
    doStream,
    doGenerate: async () => {
      throw new ChatgptRequestError("streaming_required");
    },
  };
}
export function isChatgptModel(model: unknown): boolean {
  return Boolean(
    model &&
    typeof model === "object" &&
    (model as { provider?: string }).provider === "chatgpt.responses",
  );
}
