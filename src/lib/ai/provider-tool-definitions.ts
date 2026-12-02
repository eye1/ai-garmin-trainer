import { asSchema, tool } from "ai";
import {
  trainerToolContracts as contracts,
  trainerToolInputSchemas,
} from "./tool-contracts";

function weeklyTool(name: "saveWeeklyKpis" | "saveWeeklyDocuments") {
  return tool({
    description: contracts[name].description,
    inputSchema: {
      ...asSchema<unknown>(contracts[name].inputSchema),
      validate(value: unknown) {
        const parsed = trainerToolInputSchemas[name].safeParse(value);
        return parsed.success
          ? { success: true as const, value: parsed.data }
          : { success: false as const, error: parsed.error };
      },
    },
  });
}

export const trainerToolDefinitions = {
  getWeeklyKpis: tool(contracts.getWeeklyKpis),
  saveWeeklyKpis: weeklyTool("saveWeeklyKpis"),
  getKpiProgress: tool(contracts.getKpiProgress),
  saveKpiRecipes: tool(contracts.saveKpiRecipes),
  refreshKpiMeasurements: tool(contracts.refreshKpiMeasurements),
  getActivityDashboard: tool(contracts.getActivityDashboard),
  analyzeActivityTerrain: tool(contracts.analyzeActivityTerrain),
  getWeeklyPlan: tool(contracts.getWeeklyPlan),
  saveWeeklyDocuments: weeklyTool("saveWeeklyDocuments"),
  runGarminSync: tool(contracts.runGarminSync),
  getSyncStatus: tool(contracts.getSyncStatus),
  verifyActivityReference: tool(contracts.verifyActivityReference),
  forceRefreshActivityDetail: tool(contracts.forceRefreshActivityDetail),
  getActivityDetailAvailability: tool(contracts.getActivityDetailAvailability),
  getActivityDetailSlice: tool(contracts.getActivityDetailSlice),
  describeGarminDatabase: tool(contracts.describeGarminDatabase),
  runReadOnlySql: tool(contracts.runReadOnlySql),
  runMathAnalysis: tool(contracts.runMathAnalysis),
  getTrainingPlan: tool(contracts.getTrainingPlan),
  saveTrainingPlan: tool(contracts.saveTrainingPlan),
};
