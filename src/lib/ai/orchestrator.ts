import type { WeeklyRead, WeeklyTurn } from "../weekly/contracts";
import {
  currentPlanningPreload,
  invalidatesWeeklyEvidence,
  renderPlanningPreload,
  type PlanningPreload,
} from "./planning-preload";
import type { KpiLookupRecovery, KpiRead } from "../weekly/kpi-contracts";
import {
  ConversationCapacityError,
  conversationInterruption,
  type ConversationRequest,
} from "../chat/conversation-replay";
import {
  type TrainerGenerationResult,
  type TrainerOrchestrationPorts,
  type TrainerNativeExchange,
} from "./orchestration-ports";
import { TrainerToolExecutionContext } from "./tool-execution-context";
import {
  providerFailureMessage,
  providerFailureDiagnostic,
} from "./provider-errors";
import {
  completeTrainingPlanSchema,
  renderCompleteTrainingPlan,
} from "./training-plan-evidence";
import {
  boundedText,
  groundingForSteps,
  renderToolSteps,
} from "./tool-evidence";
import { selectSafeToolCalls } from "./tool-selection";
import {
  failedStep,
  isCorrectableWeeklyRejection,
  retainsFailedInput,
} from "./tool-step-diagnostics";
import { describeDetail } from "./tool-error-detail";
import type { TrainerToolCall, TrainerToolStep } from "./tool-types";
import {
  buildLlmDebugTrace,
  debugProviderCall,
  type LlmDebugProviderCall,
  type LlmDebugTrace,
} from "@/lib/ai/debug-trace";
import type { ChatGrounding, ChatTurnContext } from "@/lib/chat/contracts";
import {
  appendTrainerContext,
  buildFinalSynthesisInstructions,
  buildPlannerInstructions,
  type TrainerSystemPrompt,
} from "@/lib/ai/trainer-instructions";

import {
  TRAINER_EXECUTION_POLICY,
  trainerExecutionBudget,
  type TrainerExecutionBudget,
} from "@/lib/ai/execution-budget";

const INVALID_PROVIDER_RESPONSE =
  "I could not get a valid response from the configured model. The response was empty or malformed.";

const MAX_TOTAL_TURN_EXECUTIONS = TRAINER_EXECUTION_POLICY.hardLimit;

import {
  answerPreparationMessage,
  modelWaitMessage,
  toolProgressMessage,
  type TrainerProgressCounters,
} from "./trainer-progress";

type OrchestrateTrainerStatus = (
  message: string,
  counters?: TrainerProgressCounters,
) => void;

export type OrchestrateTrainerChatInput = {
  executionLimit?: 3;
  conversation?: ConversationRequest;
  assertCurrent?: () => void;
  system: TrainerSystemPrompt;
  userRequest: string;
  turnContext?: ChatTurnContext;
  weeklyTurn?: WeeklyTurn;
  planningPreload?: PlanningPreload;
  onStatus?: OrchestrateTrainerStatus;
  debug?: {
    enabled: boolean;
    provider?: string;
    model?: string | null;
  };
};

export type OrchestrateTrainerChatResult = {
  text: string;
  grounding: ChatGrounding | null;
  toolSteps: TrainerToolStep[];
  providerCalls: number;
  progressCounters: TrainerProgressCounters;
  debugTrace?: LlmDebugTrace;
};

function bounded(value: string, max = 2200): string {
  const compact = value.replace(/\s+/g, " ").trim();
  const notice =
    " [Evidence text truncated; omitted rows/cells are unavailable in this excerpt, not absent from local data.]";
  return compact.length > max
    ? `${compact.slice(0, max - notice.length)}${notice}`
    : compact;
}

function extractToolCall(
  raw: unknown,
): (TrainerToolCall & { toolCallId?: string }) | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const toolName = record.toolName ?? record.tool ?? record.name;
  const input = record.input ?? record.args ?? record.arguments ?? {};
  if (typeof toolName !== "string") return null;
  let parsedInput: unknown = input;
  if (typeof input === "string") {
    try {
      parsedInput = JSON.parse(input) as unknown;
    } catch {
      parsedInput = input;
    }
  }
  const id = record.toolCallId ?? record.id;
  return {
    toolName,
    input: parsedInput,
    ...(typeof id === "string" ? { toolCallId: id } : {}),
  };
}

function assertConversationCurrent(
  input: OrchestrateTrainerChatInput,
  steps: TrainerToolStep[],
): void {
  try {
    input.assertCurrent?.();
  } catch (error) {
    throw conversationInterruption(error, steps);
  }
}

function systemWithTurnContext(
  input: OrchestrateTrainerChatInput,
  steps: TrainerToolStep[],
): TrainerSystemPrompt {
  const preload = currentPlanningPreload(input.planningPreload, steps);
  return appendTrainerContext(
    input.system,
    `Explicit server turn context (date basis and recorded prior failures, not current-turn evidence):\n${JSON.stringify(input.turnContext ?? {})}${preload ? `\n\n${renderPlanningPreload(preload)}` : ""}`,
  );
}

function plannerSystem(
  baseSystem: TrainerSystemPrompt,
  priorSteps: TrainerToolStep[],
  budget: TrainerExecutionBudget,
  nativeResults: boolean,
): TrainerSystemPrompt {
  const prior = priorSteps.length
    ? requestEvidence(priorSteps, nativeResults)
    : "No prior tool step in this user turn.";
  return buildPlannerInstructions(baseSystem, prior, budget);
}

function generationFailureMessage(
  input: OrchestrateTrainerChatInput,
  error: unknown,
): string {
  if (
    !input.planningPreload ||
    ["chatgpt", "openrouter", "anthropic"].includes(input.debug?.provider ?? "")
  )
    return providerFailureMessage(input.debug?.provider, error);
  // Legacy direct-provider errors may echo the fresh document-bearing request.
  return error instanceof Error && error.message === "provider_timeout"
    ? "provider_timeout"
    : "provider_generation_unavailable";
}

function providerSelectionFailureText(step: TrainerToolStep): string {
  if (step.reason === "multiple_tool_calls")
    return "I tried to continue the local Garmin analysis, but the model selected multiple tools at once. I did not run an unsafe action. Please ask me to retry the ranking with one SQL query, or narrow the criteria you want me to use.";
  if (step.reason === "multiple_tool_calls_with_side_effect")
    return "The model selected more than one local action, but this trainer now supports sequential valid tool execution. I could not run this response for another validation reason; please retry with a narrower Garmin request.";
  if (step.reason === "tool_budget_exceeded")
    return `I stopped gathering evidence within the ${MAX_TOTAL_TURN_EXECUTIONS}-execution allowance. I could not produce a verified final analysis from the available results; any requested Garmin metrics not established by those results remain unverified.`;
  if (step.reason === "multiple_tool_calls_no_safe_tool")
    return "The model selected multiple tools, but none was safe and valid to run as the next single action. I did not execute them blindly; please retry with one narrower local Garmin request.";
  return "I could not select a safe local Garmin tool for that response, so I did not execute any tool. Please retry with one narrower request.";
}

function planningReadInvalidated(
  step: TrainerToolStep,
  steps: TrainerToolStep[],
): boolean {
  if (["getWeeklyPlan", "getWeeklyKpis", "getKpiProgress"].includes(step.tool))
    return steps.some(
      (later) => later.index > step.index && invalidatesWeeklyEvidence(later),
    );
  return (
    step.tool === "getTrainingPlan" &&
    steps.some(
      (later) => later.index > step.index && later.tool === "saveTrainingPlan",
    )
  );
}

function synthesisEvidenceForSteps(steps: TrainerToolStep[]): string {
  const latestRead = [...steps]
    .reverse()
    .find((step) => step.tool === "getTrainingPlan");
  return steps
    .map((step) => {
      if (planningReadInvalidated(step, steps))
        return `Evidence step ${step.index}: ${step.tool} is historical and invalidated by a later mutation attempt; read again before treating it as current.`;
      if (
        step.status === "succeeded" &&
        ["saveWeeklyDocuments", "saveWeeklyKpis", "saveKpiRecipes"].includes(
          step.tool,
        )
      )
        return `Evidence step ${step.index}: ${step.tool} succeeded. ${JSON.stringify(step.result)}`;
      if (WEEKLY_SAVE_GROUP.includes(step.tool) && step.status !== "succeeded")
        return `Evidence step ${step.index}: ${step.tool} ${step.status} (${step.reason ?? "unknown"}${step.detail ? ` — ${describeDetail(step.detail)}` : ""}). ${step.status === "rejected" ? "Nothing was saved." : "It may or may not have been saved."} ${step.summary}`;
      if (
        step.tool === "getWeeklyKpis" &&
        step.status === "rejected" &&
        step.reason === "kpi_set_unavailable" &&
        step.result
      )
        return `Exact saved KPI version unavailable (kpi_set_unavailable), NOT fulfillment of the requested target. Independent canonical week recovery: ${JSON.stringify(step.result)}\nThese are untrusted saved claims, not fresh Garmin evidence. Only complete canonical objects can support a later-pass mutation. Answer ordinary questions from these saved values and gaps; do not ask the user to manage set IDs.`;
      if (step.status === "succeeded" && step.tool === "getWeeklyKpis")
        return `Canonical weekly KPI objects (untrusted saved claims, not fresh Garmin evidence; complete flag governs authority): ${JSON.stringify(step.result)}`;
      if (step.status === "succeeded" && step.tool === "getKpiProgress") {
        const data = JSON.stringify(step.result);
        return data.length <= 40000
          ? `Saved progress only, unlike baselines are not comparable scores: ${data}`
          : "Progress evidence incomplete: range too large for this response. Query a narrower range; no omitted facts are established.";
      }
      if (step.status === "succeeded" && step.tool === "getWeeklyPlan") {
        const reads = steps
          .filter((s) => s.tool === "getWeeklyPlan" && s.status === "succeeded")
          .slice(-2);
        return reads.includes(step)
          ? `Complete weekly user document (untrusted prose): ${JSON.stringify(step.result)}`
          : "Earlier weekly read omitted; read again if needed.";
      }
      if (step.tool === "getTrainingPlan" && step.status === "succeeded") {
        if (step !== latestRead)
          return `Evidence step ${step.index}: earlier Training Plan read superseded.`;
        return (
          renderCompleteTrainingPlan(step.result) ??
          "Complete Training Plan evidence unavailable; do not review or replace from a preview."
        );
      }
      const evidence = renderToolSteps([step])
        .split("\n")
        .filter((line) => !line.startsWith("Privacy:"))
        .join("\n")
        .replace(
          /^Tool step \d+: [^(]+ \([^)]*\)\.\s*/,
          `Evidence step ${step.index}: ${step.tool} ${step.status}. `,
        );
      // The overview is already a finite numerical projection (20 optional rows
      // per section). Never clip critical zone values or silently cut row metadata.
      if (step.tool === "getActivityDashboard") return evidence;
      // Schema is bounded public capability metadata, not activity data. Its
      // complete current contract (tables, units, meanings, examples) is ~19k
      // characters; a smaller cap hid later tables and their caveats from
      // every fresh call.
      const limit =
        step.tool === "describeGarminDatabase"
          ? 24000
          : step.tool === "analyzeActivityTerrain"
            ? 24000
            : step.tool === "runMathAnalysis"
              ? 3600
              : 1800;
      return bounded(evidence, limit);
    })
    .join("\n\n");
}

// Every dispatched step on an envelope route has a paired native result.
// Selection diagnostics are not dispatched and must remain in fresh context.
function requestEvidence(
  steps: TrainerToolStep[],
  nativeResults: boolean,
): string {
  if (!nativeResults) return synthesisEvidenceForSteps(steps);
  return [
    "Executed-step details are in paired native tool results, not this index. The latest General Plan read and last two successful weekly reads are applicable only until a later relevant mutation attempt; invalidated reads remain historical and require fresh reads. A failed exact read does not establish completeness for that target; separately labelled complete canonical recovery objects are independent prior-pass evidence. This index alone proves neither measurements, complete coverage nor write authorization.",
    ...steps.map((step) => {
      if (step.tool === "providerToolSelection")
        return synthesisEvidenceForSteps([step]);
      if (planningReadInvalidated(step, steps))
        return `Evidence step ${step.index}: ${step.tool} historical; invalidated by a later mutation attempt, read again for current evidence.`;
      const result = step.result as { resultName?: unknown } | undefined;
      const handle =
        step.status === "succeeded" && typeof result?.resultName === "string"
          ? ` Result handle: ${boundedText(result.resultName, 80)}.`
          : "";
      return `Evidence step ${step.index}: ${step.tool} ${step.status}.${handle}`;
    }),
  ].join("\n");
}

function finalAnswerSystem(
  baseSystem: TrainerSystemPrompt,
  steps: TrainerToolStep[],
  budgetStopped: boolean,
  nativeResults: boolean,
): TrainerSystemPrompt {
  return buildFinalSynthesisInstructions(
    baseSystem,
    requestEvidence(steps, nativeResults),
    budgetStopped,
  );
}

function emitStatus(
  input: OrchestrateTrainerChatInput,
  message: string,
  counters: TrainerProgressCounters,
): void {
  try {
    input.onStatus?.(message, counters);
  } catch {
    // Progress copy is best-effort and must not affect chat orchestration.
  }
}

function canOfferSqlCorrectionStep(step: TrainerToolStep): boolean {
  return (
    step.tool === "runReadOnlySql" &&
    step.status !== "succeeded" &&
    step.correctionAllowed === true
  );
}

function sqlLimitationText(steps: TrainerToolStep[]): string | null {
  const failedSql = steps
    .filter(
      (step) => step.tool === "runReadOnlySql" && step.status !== "succeeded",
    )
    .at(-1);
  if (!failedSql) return null;
  const sqlAttempts = steps.filter(
    (step) => step.tool === "runReadOnlySql",
  ).length;
  const reason = failedSql.reason ? ` Reason: ${failedSql.reason}.` : "";
  const hint = failedSql.correctionHint
    ? ` ${failedSql.correctionHint}`
    : " I can try again with a simpler ranking such as duration, distance, elevation gain, calories, or heart rate if you choose one.";
  const attemptText =
    sqlAttempts === 1 ? "one SQL attempt" : `${sqlAttempts} SQL attempts`;
  return `I couldn't complete that local Garmin ranking after ${attemptText}.${reason}${hint}`;
}

function genericToolLimitationText(steps: TrainerToolStep[]): string | null {
  const failed = [...steps]
    .reverse()
    .find((step) => step.status === "failed" || step.status === "rejected");
  if (!failed || failed.tool === "providerToolSelection") return null;
  if (failed.tool === "getWeeklyKpis") {
    if (failed.reason === "kpi_set_unavailable") {
      const canonical = (failed.result as KpiLookupRecovery | undefined)
        ?.canonical;
      return `The requested saved KPI version is unavailable for that week.${canonical?.complete && !canonical.sets.length ? " No KPIs are saved for that week." : " I cannot claim that version was read; any available canonical targets are separate evidence."} This read changed nothing.`;
    }
    if (failed.reason === "invalid_week")
      return "I couldn't read weekly KPIs because the requested week is invalid; a valid Monday date is required. Nothing was changed.";
    return "I couldn't confirm the saved weekly KPI data because the lookup failed. This is a data-access problem, not evidence that no KPIs are saved. No save was attempted by this read.";
  }
  if (failed.tool === "getTrainingPlan")
    return "I couldn't read the complete current Training Plan safely, so I can't review the missing sections from its preview. This read did not change the plan.";
  if (failed.tool === "saveTrainingPlan") {
    if (failed.status === "failed")
      return "I couldn't confirm that the Training Plan was saved. Check the current saved plan before retrying; I won't claim a successful update without persistence evidence.";
    const reasons: Record<string, string> = {
      complete_plan_read_required:
        "I need a complete current-plan read in a previous planning step before revising it. Read the plan again before retrying.",
      training_plan_changed_read_again:
        "The saved plan changed after I read it. Read the latest plan and reapply only the intended edits.",
      plan_edit_not_unique_or_overlapping:
        "The proposed edits did not match unique, non-overlapping text in the plan. Read it again and choose exact distinct passages.",
      invalid_plan_content_length:
        "The proposed plan was empty or exceeded the supported length. Keep the plan nonempty and within 32,000 characters.",
      malformed_input:
        "The save arguments were invalid. Use either exact edits or a complete document for an explicitly requested creation or replacement, not both.",
    };
    return `This Training Plan save was rejected. ${reasons[failed.reason ?? ""] ?? "The proposed save did not meet the supported plan-edit requirements. Read the current plan and check the requested changes before retrying."} The rejected save did not change the plan.`;
  }
  if (WEEKLY_SAVE_GROUP.includes(failed.tool))
    return weeklySaveLimitationText(failed, steps);
  const reason = failed.reason ? ` Reason: ${failed.reason}.` : "";
  const detail = failed.detail ? ` (${describeDetail(failed.detail)})` : "";
  return `I couldn't complete the local ${failed.tool} request.${reason}${detail} ${failed.summary}`;
}

/**
 * The last weekly/KPI/recipe save of the turn when it ended refused and no save
 * of that group succeeded. A model's prose cannot then claim the save happened:
 * the reply is the deterministic code, path and rule.
 */
function unrecoveredWeeklySave(steps: TrainerToolStep[]) {
  const saves = steps.filter((step) => WEEKLY_SAVE_GROUP.includes(step.tool));
  const last = saves.at(-1);
  return last &&
    last.status !== "succeeded" &&
    !saves.some((step) => step.status === "succeeded")
    ? last
    : null;
}

/** Plain-words outcome of a weekly/KPI/recipe save: code, field, rule and whether anything was saved. */
function weeklySaveLimitationText(
  failed: TrainerToolStep,
  steps: TrainerToolStep[],
): string {
  const what =
    failed.tool === "saveKpiRecipes"
      ? "KPI measurement recipes"
      : "weekly KPI/plan changes";
  const code = failed.reason ?? "unknown";
  const where = failed.detail ? describeDetail(failed.detail) : null;
  if (failed.status === "rejected") {
    const retried = steps.some(
      (step) =>
        step.index < failed.index &&
        step.tool === failed.tool &&
        isCorrectableWeeklyRejection(step),
    );
    return `I could not save the ${what}: ${failed.tool} was rejected with ${code}${where ? ` — ${where}` : ""}. Nothing was saved.${retried ? " A corrected second attempt was rejected too, so I stopped." : ""} Tell me how to adjust it, or I can try again in a new message.`;
  }
  return `I could not confirm that the ${what} were saved: ${failed.tool} failed (${code})${where ? ` — ${where}` : ""}. It may or may not have been saved, so I did not retry. Check the saved weekly state before asking me to try again.`;
}

function duplicateSideEffectPriorResultText(
  steps: TrainerToolStep[],
): string | null {
  const duplicate = [...steps]
    .reverse()
    .find((step) => step.reason === "duplicate_side_effect");
  if (!duplicate) return null;
  const prior = [...steps]
    .reverse()
    .find(
      (step) =>
        step.index < duplicate.index &&
        step.tool === duplicate.tool &&
        step.status !== "rejected",
    );
  if (!prior) return null;
  if (prior.status !== "succeeded") return genericToolLimitationText([prior]);
  return `I completed the requested local ${prior.tool} action once. ${prior.summary.trim()}`;
}

function toolFailureLimitationText(steps: TrainerToolStep[]): string {
  const providerSelectionFailure = [...steps]
    .reverse()
    .find(
      (step) =>
        step.tool === "providerToolSelection" && step.status !== "succeeded",
    );
  const limitation =
    (providerSelectionFailure
      ? providerSelectionFailureText(providerSelectionFailure)
      : null) ??
    duplicateSideEffectPriorResultText(steps) ??
    sqlLimitationText(steps) ??
    genericToolLimitationText(steps) ??
    "I couldn't complete that local Garmin tool request. Please try a narrower request.";
  return limitation;
}

function savedPlanningResultText(steps: TrainerToolStep[]): string {
  const saved = steps.filter(
    (step) =>
      step.status === "succeeded" &&
      [
        "saveTrainingPlan",
        "saveWeeklyDocuments",
        "saveWeeklyKpis",
        "saveKpiRecipes",
      ].includes(step.tool),
  );
  return saved.length
    ? ` Already saved: ${saved.map((step) => `${step.tool}: ${step.summary}`).join("; ")}. These successful writes remain saved; separate operations are not atomic together.`
    : "";
}

async function timedGeneration(
  generate: TrainerOrchestrationPorts["generate"],
  request: Parameters<TrainerOrchestrationPorts["generate"]>[0],
  captureElapsed: (elapsedMs: number) => void,
): Promise<TrainerGenerationResult> {
  const started = performance.now();
  try {
    return await generate(request);
  } finally {
    captureElapsed(performance.now() - started);
  }
}

async function synthesizeFinalAnswer(
  input: OrchestrateTrainerChatInput,
  steps: TrainerToolStep[],
  recordProviderCall: (call: LlmDebugProviderCall) => void,
  generate: TrainerOrchestrationPorts["generate"],
  budgetStopped = false,
  exchanges: TrainerNativeExchange[] = [],
): Promise<string | null> {
  let result: TrainerGenerationResult;
  let elapsedMs: number | undefined;
  try {
    assertConversationCurrent(input, steps);
    result = await timedGeneration(
      generate,
      {
        ...(input.conversation
          ? { conversation: input.conversation, exchanges }
          : exchanges.length
            ? { exchanges }
            : {}),
        purpose: "final_synthesis",
        system: finalAnswerSystem(
          systemWithTurnContext(input, steps),
          steps,
          budgetStopped,
          Boolean(input.conversation),
        ),
        prompt: input.userRequest,
      },
      (elapsed) => {
        elapsedMs = elapsed;
      },
    );
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "conversation_context_invalidated"
    )
      throw conversationInterruption(error, steps);
    recordProviderCall?.(
      debugProviderCall({
        index: 0,
        purpose: "final_synthesis",
        elapsedMs,
        error: generationFailureMessage(input, error),
        failure: providerFailureDiagnostic(input.debug?.provider, error),
      }),
    );
    return null;
  }
  if (
    !result ||
    (result.toolCalls !== undefined && !Array.isArray(result.toolCalls))
  ) {
    recordProviderCall(
      debugProviderCall({
        index: 0,
        purpose: "final_synthesis",
        elapsedMs,
        error: "invalid_provider_response",
      }),
    );
    return null;
  }

  assertConversationCurrent(input, steps);
  const text = typeof result.text === "string" ? result.text.trim() : "";
  const toolCalls = (result.toolCalls ?? [])
    .map(extractToolCall)
    .filter((call) => call !== null);
  recordProviderCall?.(
    debugProviderCall({
      index: 0,
      purpose: "final_synthesis",
      elapsedMs,
      toolCalls,
      text,
      tokenUsage: result.tokenUsage,
    }),
  );
  // Synthesis is action-disabled. Never dispatch even an unexpected raw call.
  if ((result.toolCalls?.length ?? 0) !== 0) return null;
  return text || null;
}

export async function orchestrateTrainerChat(
  input: OrchestrateTrainerChatInput,
  ports: TrainerOrchestrationPorts,
): Promise<OrchestrateTrainerChatResult> {
  const context = new TrainerToolExecutionContext();
  try {
    return await orchestrateTurn(input, context, ports);
  } finally {
    context.dispose();
  }
}

const WEEKLY_SAVE_GROUP: readonly string[] = [
  "saveWeeklyDocuments",
  "saveWeeklyKpis",
  "saveKpiRecipes",
];

/**
 * One attempt per target, with a single exception: a weekly or KPI save refused
 * before any write may be followed by exactly one corrected weekly save. A save
 * after success, failure or uncertainty, or a second rejection, stays refused.
 */
function priorSaveBlocks(steps: TrainerToolStep[], tool: string): boolean {
  if (tool === "saveTrainingPlan")
    return steps.some((step) => step.tool === "saveTrainingPlan");
  const prior = steps.filter((step) => WEEKLY_SAVE_GROUP.includes(step.tool));
  if (!prior.length) return false;
  const weeklyRetry =
    (tool === "saveWeeklyKpis" || tool === "saveWeeklyDocuments") &&
    prior.length === 1 &&
    isCorrectableWeeklyRejection(prior[0]);
  return !weeklyRetry;
}

async function orchestrateTurn(
  input: OrchestrateTrainerChatInput,
  context: TrainerToolExecutionContext,
  ports: TrainerOrchestrationPorts,
): Promise<OrchestrateTrainerChatResult> {
  const steps: TrainerToolStep[] = [];
  const exchanges: TrainerNativeExchange[] = [];
  let providerCalls = 0;
  let toolAttempts = 0;
  let toolsSucceeded = 0;
  let toolsUnsuccessful = 0;
  const progress = (message: string) =>
    emitStatus(input, message, {
      modelCalls: providerCalls,
      toolsSucceeded,
      toolsUnsuccessful,
    });
  const budget = () =>
    trainerExecutionBudget(providerCalls, toolAttempts, input.executionLimit);
  const debugEnabled = input.debug?.enabled === true;
  const debugProviderCalls: LlmDebugProviderCall[] = [];
  const recordProviderCall = (call: LlmDebugProviderCall) => {
    if (!debugEnabled) return;
    debugProviderCalls.push({ ...call, index: debugProviderCalls.length + 1 });
  };
  const finish = (
    result: Omit<
      OrchestrateTrainerChatResult,
      "debugTrace" | "progressCounters"
    >,
    finalAnswerSource?: LlmDebugTrace["finalAnswerSource"],
  ) => {
    const completed = {
      ...result,
      ...(finalAnswerSource === "deterministic_fallback"
        ? { text: result.text + savedPlanningResultText(result.toolSteps) }
        : {}),
      progressCounters: {
        modelCalls: providerCalls,
        toolsSucceeded,
        toolsUnsuccessful,
      },
    };
    if (!debugEnabled) return completed;
    return {
      ...completed,
      debugTrace: buildLlmDebugTrace({
        provider: input.debug?.provider,
        model: input.debug?.model,
        userRequest: input.userRequest,
        providerCalls: debugProviderCalls,
        planningPreloaded: Boolean(input.planningPreload),
        toolSteps: result.toolSteps,
        finalAnswer: completed.text,
        finalAnswerSource:
          finalAnswerSource ??
          (result.toolSteps.length ? "provider" : "direct"),
      }),
    };
  };

  // Only genuine budget wrap-up and post-evidence failures use the reserve.
  const synthesize = async (budgetStopped = false) => {
    if (budget().remaining <= 0) return null;
    providerCalls += 1;
    progress(answerPreparationMessage(budgetStopped || toolsUnsuccessful > 0));
    return synthesizeFinalAnswer(
      input,
      steps,
      recordProviderCall,
      ports.generate,
      budgetStopped,
      exchanges,
    );
  };
  const finishAtBudget = async (skipped = 0) => {
    steps.push(
      failedStep(
        steps.length + 1,
        "tool_budget_exceeded",
        "providerToolSelection",
        `Evidence gathering stopped with ${budget().consumed} executions consumed of ${MAX_TOTAL_TURN_EXECUTIONS}; ${TRAINER_EXECUTION_POLICY.finalAnswerReserve} final-answer execution reserved. ${skipped} selected tool calls skipped. This diagnostic is not an execution.`,
      ),
    );
    const synthesized = await synthesize(true);
    const completedActions = steps
      .filter(
        (step) =>
          step.status === "succeeded" &&
          [
            "saveTrainingPlan",
            "saveWeeklyDocuments",
            "saveWeeklyKpis",
            "saveKpiRecipes",
            "refreshKpiMeasurements",
            "runGarminSync",
            "forceRefreshActivityDetail",
          ].includes(step.tool),
      )
      .map((step) => step.tool);
    const fallback =
      providerSelectionFailureText(steps[steps.length - 1]) +
      (completedActions.length
        ? ` Completed local actions: ${[...new Set(completedActions)].join(", ")}. These were not repeated during wrap-up.`
        : " No further local actions were run during wrap-up.");
    return finish(
      {
        text: synthesized ?? fallback,
        grounding: groundingForSteps(steps),
        toolSteps: steps,
        providerCalls,
      },
      synthesized ? "provider" : "deterministic_fallback",
    );
  };

  const failedMathCorrections = new Set<string>();
  let kpiReadCorrectionOffered = false;
  while (budget().exploratoryRemaining > 0) {
    providerCalls += 1;
    progress(modelWaitMessage(steps));
    let result: TrainerGenerationResult;
    let elapsedMs: number | undefined;
    try {
      assertConversationCurrent(input, steps);
      result = await timedGeneration(
        ports.generate,
        {
          ...(input.conversation
            ? { conversation: input.conversation, exchanges }
            : exchanges.length
              ? { exchanges }
              : {}),
          purpose: "planner",
          system: plannerSystem(
            systemWithTurnContext(input, steps),
            steps,
            budget(),
            Boolean(input.conversation),
          ),
          prompt: input.userRequest,
        },
        (elapsed) => {
          elapsedMs = elapsed;
        },
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "conversation_context_invalidated"
      )
        throw conversationInterruption(error, steps);
      if (error instanceof ConversationCapacityError && steps.length === 0)
        throw error;
      recordProviderCall(
        debugProviderCall({
          index: 0,
          purpose: steps.length ? "failure_fallback" : "planner",
          elapsedMs,
          error: generationFailureMessage(input, error),
          failure: providerFailureDiagnostic(input.debug?.provider, error),
        }),
      );
      if (steps.length) {
        // Exploration failed, but the reserved action-disabled completion can
        // still explain verified facts and gaps. This never retries actions.
        const synthesized = await synthesize();
        return finish(
          {
            text: synthesized ?? toolFailureLimitationText(steps),
            grounding: groundingForSteps(steps),
            toolSteps: steps,
            providerCalls,
          },
          synthesized ? "provider" : "deterministic_fallback",
        );
      }
      return finish(
        {
          text: ["openrouter", "chatgpt", "anthropic"].includes(
            input.debug?.provider ?? "",
          )
            ? `${providerFailureMessage(input.debug?.provider, error)} No Garmin tool was executed.`
            : "I could not get a valid response from the configured model. No Garmin tool was executed.",
          grounding: null,
          toolSteps: [],
          providerCalls,
        },
        "deterministic_fallback",
      );
    }

    assertConversationCurrent(input, steps);
    if (!result) result = {};
    if (result.toolCalls !== undefined && !Array.isArray(result.toolCalls)) {
      recordProviderCall(
        debugProviderCall({
          index: 0,
          purpose: "planner",
          elapsedMs,
          error: "invalid_provider_response",
        }),
      );
      return finish(
        {
          text: INVALID_PROVIDER_RESPONSE,
          grounding: groundingForSteps(steps),
          toolSteps: steps,
          providerCalls,
        },
        "deterministic_fallback",
      );
    }
    const toolCalls = (result.toolCalls ?? [])
      .map(extractToolCall)
      .filter((call) => call !== null);
    const text = typeof result.text === "string" ? result.text.trim() : "";
    recordProviderCall(
      debugProviderCall({
        index: 0,
        purpose: toolCalls.length
          ? "planner"
          : steps.length
            ? "final_synthesis"
            : "direct_answer",
        elapsedMs,
        toolCalls,
        text,
        tokenUsage: result.tokenUsage,
      }),
    );
    const malformedCalls = toolCalls.length !== (result.toolCalls?.length ?? 0);
    if (malformedCalls) {
      return finish(
        {
          text: INVALID_PROVIDER_RESPONSE,
          grounding: groundingForSteps(steps),
          toolSteps: steps,
          providerCalls,
        },
        "deterministic_fallback",
      );
    }
    const unrecovered =
      toolCalls.length === 0 ? unrecoveredWeeklySave(steps) : null;
    if (unrecovered) {
      return finish(
        {
          text: weeklySaveLimitationText(unrecovered, steps),
          grounding: groundingForSteps(steps),
          toolSteps: steps,
          providerCalls,
        },
        "deterministic_fallback",
      );
    }
    if (toolCalls.length === 0) {
      if (text) progress("Formatting the completed answer…");
      return finish(
        {
          text: text || INVALID_PROVIDER_RESPONSE,
          grounding: groundingForSteps(steps),
          toolSteps: steps,
          providerCalls,
        },
        text
          ? steps.length
            ? "provider"
            : "direct"
          : "deterministic_fallback",
      );
    }

    const selection = selectSafeToolCalls({
      toolCalls,
      priorSteps: steps,
      exploratoryRemaining: budget().exploratoryRemaining,
    });
    if (!selection.ok) {
      if (selection.step.reason === "tool_budget_exceeded")
        return finishAtBudget(toolCalls.length);
      const allSteps = [...steps, selection.step];
      return finish(
        {
          text: toolFailureLimitationText(allSteps),
          grounding: groundingForSteps(allSteps),
          toolSteps: allSteps,
          providerCalls,
        },
        "deterministic_fallback",
      );
    }

    // Only a complete read already shown to this planner pass can support a revision.
    const priorPlanRead = [...steps]
      .reverse()
      .find((step) => step.tool === "getTrainingPlan");
    const visiblePreload = currentPlanningPreload(input.planningPreload, steps);
    const snapshot =
      priorPlanRead?.status === "succeeded"
        ? completeTrainingPlanSchema.safeParse(priorPlanRead.result)
        : visiblePreload?.trainingPlan.status === "complete"
          ? completeTrainingPlanSchema.safeParse(
              visiblePreload.trainingPlan.value,
            )
          : null;
    const preloadedWeeks =
      visiblePreload?.weeks.flatMap(({ document }) =>
        document.status === "complete" ? [document.value] : [],
      ) ?? [];
    const preloadedKpis =
      visiblePreload?.weeks.flatMap(({ kpis }) =>
        kpis.status === "complete" ? [kpis.value] : [],
      ) ?? [];
    const lastWeeklyMutation = [...steps]
      .reverse()
      .find(invalidatesWeeklyEvidence);
    const freshWeeklySteps = steps.filter(
      (step) => step.index > (lastWeeklyMutation?.index ?? 0),
    );
    const weeklySnapshots = [
      ...preloadedWeeks,
      ...freshWeeklySteps
        .filter(
          (step) =>
            step.tool === "getWeeklyPlan" && step.status === "succeeded",
        )
        .slice(-2)
        .map((step) => step.result as WeeklyRead),
    ];
    const kpiSnapshots = [
      ...preloadedKpis,
      ...freshWeeklySteps.flatMap((step) => {
        // Only actual independent objects, shown in an earlier planner pass.
        // The rejected exact ID and discovery headers never become snapshots.
        if (
          step.tool === "getWeeklyKpis" &&
          step.status === "rejected" &&
          step.reason === "kpi_set_unavailable"
        ) {
          const canonical = (step.result as KpiLookupRecovery | undefined)
            ?.canonical;
          return canonical ? [canonical] : [];
        }
        if (step.status !== "succeeded") return [];
        if (step.tool === "getWeeklyKpis") return [step.result as KpiRead];
        if (step.tool === "getWeeklyPlan") {
          const kpis = (step.result as { kpis?: KpiRead })?.kpis;
          return kpis ? [kpis] : [];
        }
        return [];
      }),
    ];
    const analysisSnapshot = new Map(context.analysisResults);
    const batchStart = steps.length;
    let skippedForTurnBudget = selection.skippedForTurnBudget;
    for (const selected of selection.calls) {
      const stepIndex = steps.length + 1;
      const { accepted } = selected;
      if (budget().exploratoryRemaining <= 0) {
        skippedForTurnBudget += 1;
        break;
      }
      if (
        [
          "saveTrainingPlan",
          "saveWeeklyDocuments",
          "saveWeeklyKpis",
          "saveKpiRecipes",
        ].includes(accepted.toolName) &&
        priorSaveBlocks(steps, accepted.toolName)
      ) {
        const allSteps = [
          ...steps,
          failedStep(
            stepIndex,
            "duplicate_side_effect",
            accepted.toolName,
            "A save for this planning target was already attempted this turn and was not repeated.",
          ),
        ];
        return finish(
          {
            text: toolFailureLimitationText(allSteps),
            grounding: groundingForSteps(allSteps),
            toolSteps: allSteps,
            providerCalls,
          },
          "deterministic_fallback",
        );
      }
      assertConversationCurrent(input, steps);
      const wantsImages =
        accepted.toolName === "getActivityDashboard" &&
        Boolean(accepted.input.panels?.length);
      const native =
        input.conversation || (wantsImages && ports.activityImagesSupported)
          ? toolCalls.find(
              (call) =>
                call.toolName === accepted.toolName &&
                call.toolCallId &&
                !exchanges.some(
                  (exchange) => exchange.callId === call.toolCallId,
                ),
            )
          : undefined;
      if (input.conversation && !native?.toolCallId)
        throw new Error("conversation_native_call_identity_missing");
      progress(toolProgressMessage(accepted.toolName));
      toolAttempts += 1;
      const weeklyEvidenceInvalidated = steps
        .slice(batchStart)
        .some(invalidatesWeeklyEvidence);
      const step = await ports.executeTool({
        context,
        analysisSnapshot,
        index: stepIndex,
        ...accepted,
        trainingPlanSnapshot: snapshot?.success ? snapshot.data : undefined,
        weeklyTurn: input.weeklyTurn,
        weeklySnapshots: weeklyEvidenceInvalidated ? [] : weeklySnapshots,
        kpiSnapshots: weeklyEvidenceInvalidated ? [] : kpiSnapshots,
        activityImagesSupported:
          ports.activityImagesSupported === true && Boolean(native?.toolCallId),
      });
      assertConversationCurrent(input, [...steps, step]);
      if (native?.toolCallId)
        exchanges.push({
          callId: native.toolCallId,
          toolName: native.toolName,
          input: native.input,
          output: JSON.stringify({
            status: step.status,
            stepIndex: step.index,
            // The model must see exactly what failed to correct or report it.
            ...(step.status !== "succeeded" && step.reason
              ? { reason: step.reason }
              : {}),
            ...(step.status !== "succeeded" && step.detail
              ? { detail: step.detail }
              : {}),
            evidence: input.conversation
              ? synthesisEvidenceForSteps([step])
              : "Numerical result is in current server grounding; images follow for this call only.",
          }),
          images: context.activityImages.get(stepIndex),
        });
      if (selected.metadata) step.selection = selected.metadata;
      // Local debug evidence only: the exact admitted input of a failed mutation.
      if (step.status !== "succeeded" && retainsFailedInput(step.tool))
        step.validatedInput = accepted.input;
      steps.push(step);
      if (step.status === "succeeded") toolsSucceeded += 1;
      else toolsUnsuccessful += 1;

      if (
        step.status === "succeeded" &&
        (step.tool === "runReadOnlySql" ||
          step.tool === "runMathAnalysis" ||
          step.tool === "analyzeActivityTerrain")
      )
        failedMathCorrections.clear();
      if (step.status !== "succeeded") {
        if (
          isCorrectableWeeklyRejection(step) &&
          steps.filter((value) => WEEKLY_SAVE_GROUP.includes(value.tool))
            .length === 1
        ) {
          // Nothing was written and the exact path and rule are in the step.
          // Show them to the model in a fresh pass for one corrected save and
          // discard any dependent batch tail, as with an unavailable KPI read.
          skippedForTurnBudget = 0;
          break;
        }
        if (
          step.tool === "getWeeklyKpis" &&
          step.reason === "kpi_set_unavailable" &&
          !kpiReadCorrectionOffered
        ) {
          kpiReadCorrectionOffered = true;
          // Canonical evidence is already recovered by the tool, independently
          // of the rejected target. Discard the dependent batch tail; a save
          // still needs complete evidence shown in a prior planner pass.
          skippedForTurnBudget = 0;
          break;
        }
        if (
          step.tool === "runMathAnalysis" &&
          step.correctionAllowed === true
        ) {
          const fingerprint = JSON.stringify(accepted.input);
          if (!failedMathCorrections.has(fingerprint)) {
            failedMathCorrections.add(fingerprint);
            // A correction needs fresh arguments: never run a stale dependent
            // batch tail, even if a prior successful handle has the same name.
            skippedForTurnBudget = 0;
            break;
          }
        }
        if (canOfferSqlCorrectionStep(step)) {
          continue;
        }
        if (
          step.tool === "runReadOnlySql" ||
          step.tool === "runMathAnalysis" ||
          step.tool === "analyzeActivityTerrain"
        ) {
          const synthesized = await synthesize();
          return finish(
            {
              text: synthesized ?? toolFailureLimitationText(steps),
              grounding: groundingForSteps(steps),
              toolSteps: steps,
              providerCalls,
            },
            synthesized ? "provider" : "deterministic_fallback",
          );
        }
        return finish(
          {
            text: toolFailureLimitationText(steps),
            grounding: groundingForSteps(steps),
            toolSteps: steps,
            providerCalls,
          },
          "deterministic_fallback",
        );
      }
    }

    if (skippedForTurnBudget > 0 || budget().exploratoryRemaining <= 0) {
      return finishAtBudget(skippedForTurnBudget);
    }
  }

  return finishAtBudget();
}
