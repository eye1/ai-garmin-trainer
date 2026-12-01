import type { KpiLookupRecovery } from "../weekly/kpi-contracts";
import { kpiWeekTotal, type KpiWeekTotal } from "../weekly/kpis";
import type { TrainerToolExecutionInput } from "./tool-execution-input";
import type { TrainerToolPorts } from "./tool-ports";
import type { TrainerToolStep } from "./tool-types";
import {
  describeDetail,
  exceptionDetail,
  isDomainRejection,
  rejectionDetail,
} from "./tool-error-detail";

const MUTATING_WEEKLY_TOOLS = ["saveWeeklyKpis", "saveWeeklyDocuments"];

/** Trainer evidence stays bounded to 12 weeks; the app view may read more. */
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
          // The exact target is still unavailable. Canonical week evidence is
          // obtained now, not delegated to another model-selected correction.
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
          ? "Structured weekly KPI changes saved atomically; saved claims are not fresh Garmin verification."
          : input.toolName === "saveWeeklyDocuments"
            ? `Weekly bundle saved atomically: ${[...input.input.changes.map(({ weekStart, kind }) => `${kind} ${weekStart}`), ...(input.input.kpiChanges ?? []).map(({ weekStart }) => `KPIs ${weekStart}`)].join(", ")}.`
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

/**
 * Typed domain rejection happened before any write: `rejected`, with its exact
 * path and rule, and one corrected attempt may follow. Anything else after the
 * operation began keeps its own safe detail but stays `failed` and is never
 * replayed, because the write may have committed.
 */
function weeklyFailureStep(
  base: Pick<TrainerToolStep, "index" | "tool" | "privacy">,
  input: TrainerToolExecutionInput,
  error: unknown,
): TrainerToolStep {
  const mutation = MUTATING_WEEKLY_TOOLS.includes(input.toolName);
  if (isDomainRejection(error)) {
    const detail = rejectionDetail(error);
    return {
      ...base,
      status: "rejected",
      reason: error.code,
      detail,
      // A superseded turn cannot be corrected; every other typed rejection can.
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

/**
 * Add each affected week's resulting total to a successful save, read from the
 * shared projection after the save (and any best-effort refresh) settled. It
 * never changes the save outcome; a read failure reports the total as pending.
 */
export function attachWeekTotals(
  step: TrainerToolStep,
  weeks: string[],
  weekly: Pick<NonNullable<TrainerToolPorts["weekly"]>, "readKpis">,
) {
  const totals = [...new Set(weeks)].map((weekStart) => {
    try {
      return { weekStart, total: kpiWeekTotal(weekly.readKpis(weekStart)) };
    } catch {
      return { weekStart, total: null };
    }
  });
  if (!totals.length) return;
  const incomplete = totals.some(({ total }) => total?.status !== "available");
  const notice =
    "Say in the reply that this week's total is missing or Partial, name what is missing or counted as 0, and do not call the change done.";
  // Saved-step evidence renders the result, so the notice travels with it.
  step.result = {
    ...(step.result as object),
    weekTotals: totals.map(
      ({ weekStart, total }) => total ?? { weekStart, status: "pending" },
    ),
    ...(incomplete ? { weekTotalNotice: notice } : {}),
  };
  step.summary += ` Resulting week total — ${totals.map(({ weekStart, total }) => describeWeekTotal(total, weekStart)).join("; ")}.${incomplete ? ` ${notice}` : ""}`;
}

/** Measurement-only effects: recipes and stored actuals, never points. */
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
