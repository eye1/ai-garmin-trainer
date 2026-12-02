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

const MUTATION_TOOLS: readonly string[] = [
  "saveTrainingPlan",
  "saveWeeklyDocuments",
  "saveWeeklyKpis",
  "saveKpiRecipes",
];
export function isMutationTool(tool: string): boolean {
  return MUTATION_TOOLS.includes(tool);
}
export function retainsFailedInput(tool: string): boolean {
  return isMutationTool(tool) && tool !== "saveTrainingPlan";
}

export function isCorrectableWeeklyRejection(step: TrainerToolStep): boolean {
  return (
    (step.tool === "saveWeeklyKpis" || step.tool === "saveWeeklyDocuments") &&
    step.status === "rejected" &&
    step.correctionAllowed === true
  );
}
