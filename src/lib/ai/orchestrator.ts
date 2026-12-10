import { acceptFailure } from "../diagnostics/accepted-failure";
import type { WeeklyTurn } from "../weekly/contracts";
import {
  currentPlanningPreload,
  invalidatesWeeklyEvidence,
  renderPlanningPreload,
  type PlanningPreload,
} from "./planning-preload";
import { conversationInterruption } from "../chat/conversation-interruption";
import {
  ConversationCapacityError,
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
import { planningSnapshots } from "./planning-snapshots";
import { groundingForSteps } from "./tool-evidence";
import {
  IMAGE_EXCHANGE_EVIDENCE,
  requestEvidence,
  synthesisEvidenceForSteps,
} from "./turn-evidence";
import { hasToolEffect } from "./tool-effects";
import { selectSafeToolCalls } from "./tool-selection";
import {
  failedStep,
  isCorrectableWeeklyRejection,
  retainsFailedInput,
} from "./tool-step-diagnostics";
import {
  INVALID_PROVIDER_RESPONSE,
  budgetWrapUpText,
  savedPlanningResultText,
  toolFailureLimitationText,
  unrecoveredWeeklySave,
  weeklySaveLimitationText,
} from "./turn-fallback-text";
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
  return providerFailureMessage(input.debug?.provider, error);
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
  } catch (error) {
    acceptFailure(
      "A failing progress observer must not affect chat orchestration",
      error,
    );
  }
}

function canOfferSqlCorrectionStep(step: TrainerToolStep): boolean {
  return (
    step.tool === "runReadOnlySql" &&
    step.status !== "succeeded" &&
    step.correctionAllowed === true
  );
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

function correctablePlanRejection(step: TrainerToolStep): boolean {
  return (
    step.tool === "saveTrainingPlan" &&
    step.status === "rejected" &&
    step.correctionAllowed === true
  );
}

function priorSaveBlocks(steps: TrainerToolStep[], tool: string): boolean {
  if (tool === "saveTrainingPlan") {
    const prior = steps.filter((step) => step.tool === "saveTrainingPlan");
    return !(
      prior.length === 0 ||
      (prior.length === 1 && correctablePlanRejection(prior[0]))
    );
  }
  const prior = steps.filter((step) => hasToolEffect(step.tool, "weeklySave"));
  if (!prior.length) return false;
  const weeklyRetry =
    hasToolEffect(tool, "correctableWeeklySave") &&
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
  const budget = () => trainerExecutionBudget(providerCalls, toolAttempts);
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
    const fallback = budgetWrapUpText(steps);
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
          text: `${generationFailureMessage(input, error)} No Garmin tool was executed.`,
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

    const { trainingPlanSnapshot, weeklySnapshots, kpiSnapshots } =
      planningSnapshots(input.planningPreload, steps);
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
        hasToolEffect(accepted.toolName, "planningSave") &&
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
        trainingPlanSnapshot,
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
            ...(step.status !== "succeeded" && step.reason
              ? { reason: step.reason }
              : {}),
            ...(step.status !== "succeeded" && step.detail
              ? { detail: step.detail }
              : {}),
            evidence: input.conversation
              ? synthesisEvidenceForSteps([step])
              : IMAGE_EXCHANGE_EVIDENCE,
          }),
          images: context.activityImages.get(stepIndex),
        });
      if (selected.metadata) step.selection = selected.metadata;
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
          correctablePlanRejection(step) &&
          steps.filter((value) => value.tool === "saveTrainingPlan").length ===
            1
        ) {
          skippedForTurnBudget = 0;
          break;
        }
        if (
          isCorrectableWeeklyRejection(step) &&
          steps.filter((value) => hasToolEffect(value.tool, "weeklySave"))
            .length === 1
        ) {
          skippedForTurnBudget = 0;
          break;
        }
        if (
          step.tool === "getWeeklyKpis" &&
          step.reason === "kpi_set_unavailable" &&
          !kpiReadCorrectionOffered
        ) {
          kpiReadCorrectionOffered = true;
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
