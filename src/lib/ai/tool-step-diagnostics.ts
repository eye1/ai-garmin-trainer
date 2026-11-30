import type { TrainerToolStep, TrainerToolStepName } from "./tool-types";

export function failedStep(
  index: number,
  reason: string,
  tool: TrainerToolStepName = "providerToolSelection",
  summary?: string,
): TrainerToolStep {
  return {
    index,
    tool,
    status: "rejected",
    summary: summary ?? `Provider tool selection was rejected: ${reason}.`,
    privacy:
      "No Garmin connector action or local analytics tool was executed for the rejected provider response.",
    reason,
  };
}

/** Tools whose failure must stay inspectable with their exact input. */
const MUTATION_TOOLS: readonly string[] = [
  "saveTrainingPlan",
  "saveWeeklyDocuments",
  "saveWeeklyKpis",
  "saveKpiRecipes",
];
export function isMutationTool(tool: string): boolean {
  return MUTATION_TOOLS.includes(tool);
}
/**
 * Weekly, KPI and recipe saves keep their full input in the local debug trace
 * when they fail. The General Plan is user prose and keeps its existing
 * omission; its failed step is still retained, with detail.
 */
export function retainsFailedInput(tool: string): boolean {
  return isMutationTool(tool) && tool !== "saveTrainingPlan";
}

/**
 * A weekly/KPI save refused by a typed domain check before any write. It is the
 * only outcome after which one corrected weekly save may follow in the same turn.
 */
export function isCorrectableWeeklyRejection(step: TrainerToolStep): boolean {
  return (
    (step.tool === "saveWeeklyKpis" || step.tool === "saveWeeklyDocuments") &&
    step.status === "rejected" &&
    step.correctionAllowed === true
  );
}
