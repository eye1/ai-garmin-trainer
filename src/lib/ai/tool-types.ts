export type TrainerToolName =
  | "runGarminSync"
  | "getSyncStatus"
  | "verifyActivityReference"
  | "forceRefreshActivityDetail"
  | "getActivityDetailAvailability"
  | "getActivityDetailSlice"
  | "getActivityDashboard"
  | "describeGarminDatabase"
  | "runReadOnlySql"
  | "runMathAnalysis"
  | "analyzeActivityTerrain"
  | "getTrainingPlan"
  | "saveTrainingPlan"
  | "getWeeklyPlan"
  | "saveWeeklyDocuments"
  | "getWeeklyKpis"
  | "saveWeeklyKpis"
  | "getKpiProgress"
  | "saveKpiRecipes"
  | "refreshKpiMeasurements";

export type TrainerToolStepName = TrainerToolName | "providerToolSelection";

export type TrainerToolSelectionMetadata = {
  reason: "multiple_tool_calls";
  count: number;
  toolNames: string[];
  selectedTool?: TrainerToolName;
};

export type TrainerToolStepDetail = {
  path?: string;
  rule?: string;
  issues?: Array<{ path: string; rule: string }>;
  errorClass?: string;
  message?: string;
  code?: string;
};

export type TrainerToolStep = {
  index: number;
  tool: TrainerToolStepName;
  status: "succeeded" | "rejected" | "failed";
  summary: string;
  activityIds?: string[];
  privacy: string;
  reason?: string;
  correctionAllowed?: boolean;
  failureMessage?: string;
  correctionHint?: string;
  detail?: TrainerToolStepDetail;
  validatedInput?: unknown;
  rawInput?: unknown;
  selection?: TrainerToolSelectionMetadata;
  result?: unknown;
};

export type TrainerToolCall = {
  toolName: string;
  input: unknown;
};
