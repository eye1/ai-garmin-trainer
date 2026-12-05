import type { TrainerToolName } from "./tool-types";

type ToolEffect =
  | "planningSave"
  | "weeklySave"
  | "correctableWeeklySave"
  | "retainsFailedInput"
  | "invalidatesWeeklyEvidence"
  | "localAction"
  | "refreshesWeeklyView"
  | "connectorAction"
  | "reportsInterruptionAction";

const toolEffects: Readonly<Record<TrainerToolName, readonly ToolEffect[]>> = {
  runGarminSync: [
    "invalidatesWeeklyEvidence",
    "localAction",
    "connectorAction",
    "reportsInterruptionAction",
  ],
  getSyncStatus: [],
  verifyActivityReference: [],
  forceRefreshActivityDetail: [
    "localAction",
    "connectorAction",
    "reportsInterruptionAction",
  ],
  getActivityDetailAvailability: [],
  getActivityDetailSlice: [],
  getActivityDashboard: [],
  describeGarminDatabase: [],
  runReadOnlySql: [],
  runMathAnalysis: [],
  analyzeActivityTerrain: [],
  getTrainingPlan: [],
  saveTrainingPlan: [
    "planningSave",
    "localAction",
    "reportsInterruptionAction",
  ],
  getWeeklyPlan: [],
  saveWeeklyDocuments: [
    "planningSave",
    "weeklySave",
    "correctableWeeklySave",
    "retainsFailedInput",
    "invalidatesWeeklyEvidence",
    "localAction",
    "refreshesWeeklyView",
    "reportsInterruptionAction",
  ],
  getWeeklyKpis: [],
  saveWeeklyKpis: [
    "planningSave",
    "weeklySave",
    "correctableWeeklySave",
    "retainsFailedInput",
    "invalidatesWeeklyEvidence",
    "localAction",
    "refreshesWeeklyView",
  ],
  getKpiProgress: [],
  saveKpiRecipes: [
    "planningSave",
    "weeklySave",
    "retainsFailedInput",
    "invalidatesWeeklyEvidence",
    "localAction",
    "refreshesWeeklyView",
  ],
  refreshKpiMeasurements: [
    "invalidatesWeeklyEvidence",
    "localAction",
    "refreshesWeeklyView",
  ],
};

export function hasToolEffect(tool: string, effect: ToolEffect): boolean {
  return (
    Object.hasOwn(toolEffects, tool) &&
    toolEffects[tool as TrainerToolName].includes(effect)
  );
}
