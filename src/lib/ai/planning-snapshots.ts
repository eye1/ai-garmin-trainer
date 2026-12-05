import type { WeeklyRead } from "../weekly/contracts";
import type { KpiLookupRecovery, KpiRead } from "../weekly/kpi-contracts";
import {
  currentPlanningPreload,
  invalidatesWeeklyEvidence,
  type PlanningPreload,
} from "./planning-preload";
import { completeTrainingPlanSchema } from "./training-plan-evidence";
import type { TrainerToolStep } from "./tool-types";

export function planningSnapshots(
  planningPreload: PlanningPreload | undefined,
  steps: TrainerToolStep[],
) {
  const priorPlanRead = [...steps]
    .reverse()
    .find((step) => step.tool === "getTrainingPlan");
  const visiblePreload = currentPlanningPreload(planningPreload, steps);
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
        (step) => step.tool === "getWeeklyPlan" && step.status === "succeeded",
      )
      .slice(-2)
      .map((step) => step.result as WeeklyRead),
  ];
  const kpiSnapshots = [
    ...preloadedKpis,
    ...freshWeeklySteps.flatMap((step) => {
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
  return {
    trainingPlanSnapshot: snapshot?.success ? snapshot.data : undefined,
    weeklySnapshots,
    kpiSnapshots,
  };
}
