import type { KpiLookupRecovery } from "../weekly/kpi-contracts";
import { kpiWeekTotal, type KpiWeekTotal } from "../weekly/kpi-scoring";
import type { TrainerToolExecutionInput } from "./tool-execution-input";
import type { TrainerToolPorts } from "./tool-ports";
import type { TrainerToolStep } from "./tool-types";
import {
  describeDetail,
  exceptionDetail,
  isDomainRejection,
  rejectionDetail,
} from "./tool-error-detail";
import { hasToolEffect } from "./tool-effects";
import { WeeklyValidationError } from "../weekly/validation-error";

const KPI_PROGRESS_TOOL_MAX_WEEKS = 12;
export function executeWeeklyTool(
  input: TrainerToolExecutionInput,
  weekly: TrainerToolPorts["weekly"],
): TrainerToolStep {
  const base = {
    index: input.index,
    tool: input.toolName,
    privacy:
      "Weekly documents are user prose, not Garmin evidence; diagnostics contain metadata only.",
  };
  if (!weekly || !input.weeklyTurn)
    return {
      ...base,
      status: "rejected",
      reason: "weekly_turn_required",
      summary:
        "Weekly calendar/conversation context unavailable. No artifact saved.",
    };
  try {
    let result: unknown;
    switch (input.toolName) {
      case "getWeeklyPlan":
        result = {
          ...weekly.read(input.input.weekStart),
          kpis: weekly.readKpis(input.input.weekStart),
        };
        break;
      case "getWeeklyKpis":
        try {
          result = weekly.readKpis(input.input.weekStart, input.input.setId);
        } catch (error) {
          if (
            !isDomainRejection(error) ||
            error.code !== "kpi_set_unavailable" ||
            !input.input.setId
          )
            throw error;
          const canonical = weekly.readKpis(input.input.weekStart);
          return {
            ...base,
            status: "rejected",
            reason: "kpi_set_unavailable",
            summary:
              "The requested saved KPI version is unavailable for this week. Independent canonical week evidence follows; it is not the requested version. This read changed nothing. Missing values are not zero.",
            result: {
              requestedSetId: input.input.setId,
              canonical,
            } satisfies KpiLookupRecovery,
          };
        }
        break;
      case "getKpiProgress":
        result = weekly.progress(
          input.input.from,
          input.input.through,
          KPI_PROGRESS_TOOL_MAX_WEEKS,
        );
        break;
      case "saveWeeklyKpis":
        result = weekly.saveKpis(
          input.input,
          input.weeklyTurn,
          input.kpiSnapshots ?? [],
        );
        break;
      case "saveWeeklyDocuments":
        result = weekly.save(
          input.input.changes,
          input.weeklyTurn,
          input.weeklySnapshots ?? [],
          input.input.kpiChanges ?? [],
          input.kpiSnapshots ?? [],
        );
        break;
      default:
        throw new Error("invalid_weekly_tool");
    }
    return {
      ...base,
      status: "succeeded",
      summary:
        input.toolName === "saveWeeklyKpis"
          ? !input.input.commitment &&
            !input.input.assessments &&
            input.input.presentation
            ? "Weekly scorecard presentation saved; commitments, assessments and measurements were not changed."
            : input.input.presentation
              ? "Structured weekly KPI and scorecard presentation changes saved atomically; saved claims are not fresh Garmin verification."
              : "Structured weekly KPI changes saved atomically; saved claims are not fresh Garmin verification."
          : input.toolName === "saveWeeklyDocuments"
            ? `Weekly bundle saved atomically: ${[...input.input.changes.map(({ weekStart, kind }) => `${kind} ${weekStart}`), ...(input.input.kpiChanges ?? []).map(({ weekStart, presentation }) => `KPIs${presentation ? " + scorecard" : ""} ${weekStart}`)].join(", ")}.`
            : input.toolName === "getWeeklyKpis"
              ? "Canonical KPI read; complete=false requires narrower reads before mutation. Missing is not zero."
              : input.toolName === "getKpiProgress"
                ? "Bounded saved progress with shared declared-rule points; automatic totals remain provisional, gaps and unlike baselines explicit."
                : "Complete selected week read; missing plan means no recorded commitment.",
      result,
    };
  } catch (error) {
    return weeklyFailureStep(base, input, error);
  }
}

export function executeVerifiedWeeklySave(
  input: TrainerToolExecutionInput,
  ports: Pick<TrainerToolPorts, "weekly" | "measurements">,
): TrainerToolStep | Promise<TrainerToolStep> | null {
  const bundle = input.toolName === "saveWeeklyDocuments";
  if ((!bundle && input.toolName !== "saveWeeklyKpis") || !input.weeklyTurn)
    return null;
  const base = {
    index: input.index,
    tool: input.toolName,
    privacy:
      "Measured actuals use local imported data; diagnostics contain metadata only.",
  };
  try {
    const recipes = bundle ? (input.input.recipes ?? []) : [];
    const edit = ports.weekly?.prepareLiveAdaptation?.(
      bundle ? input.input.changes : [],
      input.weeklyTurn,
      input.weeklySnapshots ?? [],
      bundle ? (input.input.kpiChanges ?? []) : [input.input],
      input.kpiSnapshots ?? [],
      recipes.length > 0,
      bundle,
    );
    if (!edit && !recipes.length) return null;
    if (!edit || !ports.measurements?.saveLiveAdaptation)
      throw new WeeklyValidationError(
        "live_scoring_verification_unavailable",
        "recipes",
        "live scoring verification is unavailable; nothing was saved",
      );
    return ports.measurements.saveLiveAdaptation(edit, recipes).then(
      (result) => {
        const gaps = result.coverage.filter(
          (outcome) => outcome.status === "incomplete",
        );
        const hasPresentation = bundle
          ? Boolean(
              input.input.kpiChanges?.some(({ presentation }) => presentation),
            )
          : Boolean(input.input.presentation);
        return {
          ...base,
          status: "succeeded",
          result,
          summary: `Saved the ${edit.weekStart} scoring change${hasPresentation ? " and scorecard presentation" : ""} with verified calculations.${gaps.length ? ` Imported evidence is incomplete for ${gaps.map((gap) => gap.conceptId).join(", ")}; report known contributions and do not claim complete coverage.` : ""}`,
        };
      },
      (error: unknown) => weeklyFailureStep(base, input, error),
    );
  } catch (error) {
    return weeklyFailureStep(base, input, error);
  }
}

function weeklyFailureStep(
  base: Pick<TrainerToolStep, "index" | "tool" | "privacy">,
  input: TrainerToolExecutionInput,
  error: unknown,
): TrainerToolStep {
  const mutation = hasToolEffect(input.toolName, "correctableWeeklySave");
  if (isDomainRejection(error)) {
    const detail = rejectionDetail(error);
    return {
      ...base,
      status: "rejected",
      reason: error.code,
      detail,
      ...(mutation && error.code !== "weekly_turn_superseded"
        ? { correctionAllowed: true }
        : {}),
      summary: mutation
        ? `Weekly save rejected before anything was saved (${error.code} — ${describeDetail(detail)}). Nothing changed.${error.code === "weekly_turn_superseded" ? "" : " Correct exactly that field and save once more; a second rejection ends the turn."}`
        : `Weekly read rejected (${error.code} — ${describeDetail(detail)}). Nothing changed.`,
    };
  }
  const detail = exceptionDetail(error);
  return {
    ...base,
    status: "failed",
    reason: "weekly_persistence_uncertain",
    detail,
    summary: mutation
      ? `Weekly operation did not return confirmed success (${describeDetail(detail)}). It may or may not have been saved. Re-read current state before a future attempt; no repeated weekly save in this turn.`
      : `Weekly read did not complete (${describeDetail(detail)}). Nothing was changed.`,
  };
}

function describeWeekTotal(total: KpiWeekTotal | null, weekStart: string) {
  if (!total) return `${weekStart}: pending (could not be read)`;
  const missing = total.missing
    .map((m) => `${m.kpi}${m.trackKey ? ` · ${m.trackKey}` : ""}`)
    .join(", ");
  const points = `${total.total} / ${total.available} points${total.provisional ? " (provisional)" : ""}`;
  return total.status === "available"
    ? `${weekStart}: ${points}`
    : total.status === "partial"
      ? `${weekStart}: Partial ${points} — unknown tracks counted as 0: ${missing}`
      : `${weekStart}: ${total.status}${missing ? ` — missing ${missing}` : total.reason ? ` — ${total.reason}` : ""}`;
}

export function attachWeekTotals(
  step: TrainerToolStep,
  weeks: string[],
  weekly: Pick<NonNullable<TrainerToolPorts["weekly"]>, "readKpis">,
) {
  const { verifiedScoringEdit, kpiTargets } = step.result as {
    verifiedScoringEdit?: boolean;
    kpiTargets?: { weekStart: string; revision: string }[];
  };
  const totals = [...new Set(weeks)].map((weekStart) => {
    try {
      const read = weekly.readKpis(weekStart);
      if (
        verifiedScoringEdit &&
        read.revision !==
          kpiTargets?.find((target) => target.weekStart === weekStart)?.revision
      )
        return { weekStart, total: null };
      return { weekStart, total: kpiWeekTotal(read) };
    } catch {
      return { weekStart, total: null };
    }
  });
  if (!totals.length) return;
  const incomplete = totals.some(({ total }) => total?.status !== "available");
  const notice = verifiedScoringEdit
    ? "The scoring edit saved; distinguish its saved outcome from the partial or missing score. Name what evidence is missing; unknown is not a measured zero."
    : "Say in the reply that this week's total is missing or Partial, name what is missing or counted as 0, and do not call the change done.";
  step.result = {
    ...(step.result as object),
    weekTotals: totals.map(
      ({ weekStart, total }) => total ?? { weekStart, status: "pending" },
    ),
    ...(incomplete ? { weekTotalNotice: notice } : {}),
  };
  step.summary += ` Resulting week total — ${totals.map(({ weekStart, total }) => describeWeekTotal(total, weekStart)).join("; ")}.${incomplete ? ` ${notice}` : ""}`;
}

export async function executeMeasurementTool(
  input: TrainerToolExecutionInput,
  measurements: TrainerToolPorts["measurements"],
): Promise<TrainerToolStep> {
  const base = {
    index: input.index,
    tool: input.toolName,
    privacy:
      "Measured actuals come from local imported data; diagnostics contain metadata only.",
  };
  if (!measurements || !input.weeklyTurn)
    return {
      ...base,
      status: "rejected",
      reason: "weekly_turn_required",
      summary:
        "Weekly calendar/conversation context unavailable. Nothing saved.",
    };
  try {
    if (input.toolName === "saveKpiRecipes") {
      const result = await measurements.saveRecipes(
        input.input.weekStart,
        input.input.recipes,
        input.weeklyTurn,
        input.kpiSnapshots ?? [],
      );
      return {
        ...base,
        status: result.status === "saved" ? "succeeded" : "rejected",
        reason:
          result.status === "saved" ? undefined : "recipe_verification_failed",
        summary:
          result.status === "saved"
            ? `KPI measurement recipes verified and saved: ${result.saved.map((r) => `${r.conceptId} v${r.version}`).join(", ") || "none changed"}. Reviewed points are unchanged; declared rules may advance provisional points.`
            : `Recipe verification failed; nothing was saved and the previous recipes/values remain. ${result.failures.map((failure) => `${failure.conceptId}: ${failure.reason}`).join("; ")}`,
        result,
      };
    }
    if (input.toolName === "refreshKpiMeasurements") {
      const result =
        input.input.weekStart !== undefined
          ? await measurements.refresh(
              input.weeklyTurn.timeZone,
              input.input.weekStart,
            )
          : await measurements.refresh(input.weeklyTurn.timeZone);
      const weeks =
        "current" in result ? [result.current, result.previous] : [result];
      return {
        ...base,
        status: weeks.some((week) => week.status === "failed")
          ? "failed"
          : "succeeded",
        summary: `Measured actuals — ${weeks.map((week) => `${week.weekStart}: ${week.status}${week.failed.length ? `; failed: ${week.failed.join(", ")} (prior values kept)` : ""}`).join("; ")}. Reviewed points are unchanged; declared rules may advance provisional points.`,
        result,
      };
    }
    throw new Error("invalid_measurement_tool");
  } catch (error) {
    if (isDomainRejection(error)) {
      const detail = rejectionDetail(error);
      return {
        ...base,
        status: "rejected",
        reason: error.code,
        detail,
        summary: `Measurement operation rejected before anything was saved (${error.code} — ${describeDetail(detail)}). Nothing changed.`,
      };
    }
    const detail = exceptionDetail(error);
    return {
      ...base,
      status: "failed",
      reason: "measurement_outcome_uncertain",
      detail,
      summary: `Measurement operation did not return confirmed success (${describeDetail(detail)}). Re-read progress before a future attempt; no repeated save in this turn.`,
    };
  }
}
