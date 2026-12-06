import type { KpiLookupRecovery } from "../weekly/kpi-contracts";
import { TRAINER_EXECUTION_POLICY } from "./execution-budget";
import { hasToolEffect } from "./tool-effects";
import { describeDetail } from "./tool-error-detail";
import { isCorrectableWeeklyRejection } from "./tool-step-diagnostics";
import type { TrainerToolStep } from "./tool-types";

export const INVALID_PROVIDER_RESPONSE =
  "I could not get a valid response from the configured model. The response was empty or malformed.";

const MAX_TOTAL_TURN_EXECUTIONS = TRAINER_EXECUTION_POLICY.hardLimit;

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
      return `The requested saved goals version is unavailable for that week.${canonical?.complete && !canonical.sets.length ? " No goals are saved for that week." : " I cannot claim that version was read; any available canonical targets are separate evidence."} This read changed nothing.`;
    }
    if (failed.reason === "invalid_week")
      return "I couldn't read weekly goals because the requested week is invalid; a valid Monday date is required. Nothing was changed.";
    return "I couldn't confirm the saved weekly goal data because the lookup failed. This is a data-access problem, not evidence that no goals are saved. No save was attempted by this read.";
  }
  if (failed.tool === "getTrainingPlan")
    return "I couldn't read the complete current plan safely, so I can't review the missing sections from its preview. This read did not change the plan.";
  if (failed.tool === "saveTrainingPlan") {
    if (failed.status === "failed")
      return "I couldn't confirm that the plan was saved. Check the current saved plan before retrying; I won't claim a successful update without persistence evidence.";
    const reasons: Record<string, string> = {
      complete_plan_read_required:
        "I need a complete current-plan read in a previous planning step before revising it. Read the plan again before retrying.",
      training_plan_changed_read_again:
        "The saved plan changed after I read it. Read the latest plan and reapply only the intended edits.",
      plan_edit_not_unique_or_overlapping:
        "The proposed edits did not match unique, non-overlapping text in the plan. Read it again and choose exact distinct passages.",
      invalid_plan_content_length:
        "The proposed plan was empty or exceeded the supported length. Keep the plan nonempty and within 32,000 characters.",
      plan_save_mode_ambiguous:
        "The save sent both a complete document and edits for the existing plan, so it was unclear which to apply.",
      malformed_input:
        "The save arguments were invalid. Use either exact edits or a complete document for an explicitly requested creation or replacement, not both.",
    };
    return `This plan save was rejected. ${reasons[failed.reason ?? ""] ?? "The proposed save did not meet the supported plan-edit requirements. Read the current plan and check the requested changes before retrying."} The rejected save did not change the plan.`;
  }
  if (hasToolEffect(failed.tool, "weeklySave"))
    return weeklySaveLimitationText(failed, steps);
  const reason = failed.reason ? ` Reason: ${failed.reason}.` : "";
  const detail = failed.detail ? ` (${describeDetail(failed.detail)})` : "";
  return `I couldn't complete the local ${failed.tool} request.${reason}${detail} ${failed.summary}`;
}

export function unrecoveredWeeklySave(steps: TrainerToolStep[]) {
  const saves = steps.filter((step) => hasToolEffect(step.tool, "weeklySave"));
  const last = saves.at(-1);
  return last &&
    last.status !== "succeeded" &&
    !saves.some((step) => step.status === "succeeded")
    ? last
    : null;
}

export function weeklySaveLimitationText(
  failed: TrainerToolStep,
  steps: TrainerToolStep[],
): string {
  const what =
    failed.tool === "saveKpiRecipes"
      ? "goal measurement recipes"
      : "weekly goal/plan changes";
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

export function toolFailureLimitationText(steps: TrainerToolStep[]): string {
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

export function savedPlanningResultText(steps: TrainerToolStep[]): string {
  const saved = steps.filter(
    (step) =>
      step.status === "succeeded" && hasToolEffect(step.tool, "planningSave"),
  );
  return saved.length
    ? ` Already saved: ${saved.map((step) => `${step.tool}: ${step.summary}`).join("; ")}. These successful writes remain saved; separate operations are not atomic together.`
    : "";
}

export function budgetWrapUpText(steps: TrainerToolStep[]): string {
  const completedActions = steps
    .filter(
      (step) =>
        step.status === "succeeded" && hasToolEffect(step.tool, "localAction"),
    )
    .map((step) => step.tool);
  return (
    providerSelectionFailureText(steps[steps.length - 1]) +
    (completedActions.length
      ? ` Completed local actions: ${[...new Set(completedActions)].join(", ")}. These were not repeated during wrap-up.`
      : " No further local actions were run during wrap-up.")
  );
}
