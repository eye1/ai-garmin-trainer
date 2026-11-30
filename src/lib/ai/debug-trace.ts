import type { TrainerToolCall, TrainerToolStep } from "@/lib/ai/tool-types";

import type {
  LlmDebugProviderCallPurpose,
  LlmDebugProviderCall,
  LlmDebugTrace,
} from "./debug-types";
export type { LlmDebugProviderCall, LlmDebugTrace } from "./debug-types";
import { safeFailureDiagnostic } from "./provider-errors";
import { isMutationTool } from "./tool-step-diagnostics";

const LLM_DEBUG_TRACE_CAPS = {
  string: 1200,
  finalAnswer: 4000,
  userRequest: 2000,
  arrayItems: 20,
  objectKeys: 40,
  depth: 5,
  providerCalls: 30,
  toolSteps: 4,
} as const;

/**
 * A rejected or failed mutation is the evidence of a failure, so it is kept
 * whatever its position, with its full admitted input. Depth is wider than the
 * general cap because a KPI commitment nests deeper than ordinary results.
 */
const MUTATION_INPUT_DEPTH = 12;

type BoundedResult = { value: unknown; truncated: boolean };
type DebuggableToolStep = Pick<
  TrainerToolStep,
  "index" | "status" | "summary" | "privacy"
> & {
  tool: string;
  reason?: string;
  result?: unknown;
  selection?: unknown;
  detail?: unknown;
  validatedInput?: unknown;
  rawInput?: unknown;
};

function failedMutation(step: DebuggableToolStep): boolean {
  return step.status !== "succeeded" && isMutationTool(step.tool);
}

function compactString(value: string, max: number): BoundedResult {
  const compact = value.replace(/\s+/g, " ").trim();
  if (compact.length <= max) return { value: compact, truncated: false };
  return { value: `${compact.slice(0, max - 1)}…`, truncated: true };
}

function boundedDebugValue(
  value: unknown,
  depth: number = LLM_DEBUG_TRACE_CAPS.depth,
): BoundedResult {
  if (typeof value === "string")
    return compactString(value, LLM_DEBUG_TRACE_CAPS.string);
  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return { value, truncated: false };
  }
  if (typeof value === "undefined" || typeof value === "function") {
    return { value: undefined, truncated: true };
  }
  if (depth <= 0) return { value: "[capped-depth]", truncated: true };
  if (Array.isArray(value)) {
    let truncated = value.length > LLM_DEBUG_TRACE_CAPS.arrayItems;
    const items = value
      .slice(0, LLM_DEBUG_TRACE_CAPS.arrayItems)
      .map((item) => {
        const bounded = boundedDebugValue(item, depth - 1);
        truncated = truncated || bounded.truncated;
        return bounded.value;
      });
    return { value: items, truncated };
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    let truncated = entries.length > LLM_DEBUG_TRACE_CAPS.objectKeys;
    const out: Record<string, unknown> = {};
    for (const [key, item] of entries.slice(
      0,
      LLM_DEBUG_TRACE_CAPS.objectKeys,
    )) {
      const bounded = boundedDebugValue(item, depth - 1);
      if (typeof bounded.value !== "undefined") out[key] = bounded.value;
      truncated = truncated || bounded.truncated;
    }
    return { value: out, truncated };
  }
  return { value: String(value), truncated: true };
}

export function debugProviderCall(input: {
  index: number;
  purpose: LlmDebugProviderCallPurpose;
  elapsedMs?: number;
  tokenUsage?: LlmDebugProviderCall["tokenUsage"];
  toolCalls?: TrainerToolCall[];
  text?: string;
  error?: string;
  failure?: LlmDebugProviderCall["failure"];
}): LlmDebugProviderCall {
  let truncated = false;
  const text = input.text
    ? compactString(input.text, LLM_DEBUG_TRACE_CAPS.string)
    : null;
  const error = input.error
    ? compactString(input.error, LLM_DEBUG_TRACE_CAPS.string)
    : null;
  const toolCalls = input.toolCalls?.map((call) => {
    const bounded = boundedDebugValue(
      // An obsolete or unexpected certificate must not leak answer/claim content.
      call.toolName === "completeTrainerTurn"
        ? { historicalResponseContent: "omitted" }
        : [
              "saveTrainingPlan",
              "saveWeeklyDocuments",
              "saveWeeklyKpis",
              "saveKpiRecipes",
              "proposeWeeklyDocuments",
              "applyWeeklyProposal",
            ].includes(call.toolName)
          ? { documentContent: "omitted" }
          : call.input,
    );
    truncated = truncated || bounded.truncated;
    return {
      toolName: call.toolName,
      input: bounded.value,
      truncated: bounded.truncated || undefined,
    };
  });
  truncated =
    truncated || Boolean(text?.truncated) || Boolean(error?.truncated);
  return {
    index: input.index,
    purpose: input.purpose,
    ...(typeof input.elapsedMs === "number" &&
    Number.isFinite(input.elapsedMs) &&
    input.elapsedMs >= 0
      ? {
          elapsedMs: Math.floor(input.elapsedMs),
          outcome: input.error ? ("failed" as const) : ("returned" as const),
        }
      : {}),
    ...(input.tokenUsage ? { tokenUsage: input.tokenUsage } : {}),
    ...(toolCalls?.length ? { toolCalls } : {}),
    ...(text ? { text: text.value as string } : {}),
    unavailable: ["raw provider request", "raw provider response"],
    ...(error ? { error: error.value as string } : {}),
    ...(input.failure ? { failure: safeFailureDiagnostic(input.failure) } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

export function buildLlmDebugTrace(input: {
  provider?: string;
  model?: string | null;
  userRequest: string;
  providerCalls: LlmDebugProviderCall[];
  toolSteps: DebuggableToolStep[];
  finalAnswer: string;
  finalAnswerSource?: LlmDebugTrace["finalAnswerSource"];
  capturedAt?: string;
  planningPreloaded?: boolean;
}): LlmDebugTrace {
  let truncated = false;
  const weeklyTurn = input.toolSteps.some((step) =>
    [
      "getWeeklyPlan",
      "getWeeklyKpis",
      "getKpiProgress",
      "saveWeeklyKpis",
      "saveKpiRecipes",
      "refreshKpiMeasurements",
      "saveWeeklyDocuments",
      "proposeWeeklyDocuments",
      "applyWeeklyProposal",
    ].includes(step.tool),
  );
  const documentContext = weeklyTurn || input.planningPreloaded;
  const userRequest = compactString(
    documentContext ? "Weekly turn content omitted" : input.userRequest,
    LLM_DEBUG_TRACE_CAPS.userRequest,
  );
  const finalAnswer = compactString(
    documentContext
      ? "Planning-context answer content omitted"
      : input.finalAnswer,
    LLM_DEBUG_TRACE_CAPS.finalAnswer,
  );
  truncated = userRequest.truncated || finalAnswer.truncated;
  const providerCalls = input.providerCalls
    .slice(0, LLM_DEBUG_TRACE_CAPS.providerCalls)
    .map((call) =>
      documentContext
        ? {
            ...call,
            text: undefined,
            ...(input.planningPreloaded
              ? {
                  toolCalls: call.toolCalls?.map(({ toolName }) => ({
                    toolName,
                    input: "omitted for planning context",
                  })),
                }
              : {}),
          }
        : call,
    );
  truncated =
    truncated ||
    input.providerCalls.length > providerCalls.length ||
    providerCalls.some((call) => call.truncated);
  const keptSteps = input.toolSteps.filter(
    (step, position) =>
      position < LLM_DEBUG_TRACE_CAPS.toolSteps || failedMutation(step),
  );
  const toolSteps = keptSteps.map((step) => {
    const result = boundedDebugValue(
      input.planningPreloaded
        ? {
            resultContent:
              "omitted for planning context; see compact step summary",
          }
        : [
              "getTrainingPlan",
              "getWeeklyPlan",
              "getWeeklyKpis",
              "getKpiProgress",
              "proposeWeeklyDocuments",
            ].includes(step.tool)
          ? { documentContent: "omitted; see compact step summary" }
          : step.result,
    );
    const input_ =
      step.validatedInput !== undefined
        ? boundedDebugValue(step.validatedInput, MUTATION_INPUT_DEPTH)
        : null;
    const rawInput =
      step.rawInput !== undefined
        ? boundedDebugValue(step.rawInput, MUTATION_INPUT_DEPTH)
        : null;
    const detail =
      step.detail !== undefined
        ? boundedDebugValue(step.detail, MUTATION_INPUT_DEPTH)
        : null;
    truncated =
      truncated ||
      result.truncated ||
      Boolean(input_?.truncated) ||
      Boolean(rawInput?.truncated) ||
      Boolean(detail?.truncated);
    const summary = compactString(step.summary, LLM_DEBUG_TRACE_CAPS.string);
    const privacy = compactString(step.privacy, LLM_DEBUG_TRACE_CAPS.string);
    const reason = step.reason
      ? compactString(step.reason, LLM_DEBUG_TRACE_CAPS.string)
      : null;
    truncated =
      truncated ||
      summary.truncated ||
      privacy.truncated ||
      Boolean(reason?.truncated);
    return {
      index: step.index,
      tool: step.tool,
      status: step.status,
      result: result.value,
      ...(input_ ? { validatedInput: input_.value } : {}),
      ...(rawInput ? { rawInput: rawInput.value } : {}),
      ...(detail ? { detail: detail.value } : {}),
      summary: summary.value as string,
      privacy: privacy.value as string,
      ...(reason ? { reason: reason.value as string } : {}),
      ...(step.selection ? { selection: step.selection } : {}),
      ...(result.truncated ||
      input_?.truncated ||
      rawInput?.truncated ||
      detail?.truncated ||
      summary.truncated ||
      privacy.truncated ||
      reason?.truncated
        ? { truncated: true }
        : {}),
    };
  });
  truncated = truncated || input.toolSteps.length > toolSteps.length;
  return {
    schemaVersion: 1,
    capturedAt: input.capturedAt ?? new Date().toISOString(),
    provider: input.provider,
    model: input.model,
    userRequest: userRequest.value as string,
    providerCalls,
    toolSteps,
    finalAnswer: finalAnswer.value as string,
    finalAnswerSource: input.finalAnswerSource,
    caps: { ...LLM_DEBUG_TRACE_CAPS },
    ...(truncated ? { truncated: true } : {}),
  };
}

export function fallbackLlmDebugTrace(input: {
  provider?: string;
  model?: string | null;
  userRequest: string;
  finalAnswer: string;
  toolSteps?: DebuggableToolStep[];
  reason: string;
}): LlmDebugTrace {
  return buildLlmDebugTrace({
    provider: input.provider,
    model: input.model,
    userRequest: input.userRequest,
    providerCalls: [
      debugProviderCall({
        index: 1,
        purpose: "failure_fallback",
        text: input.reason,
      }),
    ],
    toolSteps: input.toolSteps ?? [],
    finalAnswer: input.finalAnswer,
    finalAnswerSource: "deterministic_fallback",
  });
}
