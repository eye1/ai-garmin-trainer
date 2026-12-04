import { randomUUID } from "node:crypto";
import { getDatabase } from "../db/connection";
import { createWeeklyStore } from "../db/weekly-repository";
import { createKpiRecipeExecution } from "../ai/analytics/recipe-execution";
import { createWeekly } from "./application";
import { createKpiMeasurements } from "./measurements";
const weeklyStore = createWeeklyStore(getDatabase);
export const weekly = createWeekly(weeklyStore, () => new Date(), randomUUID);
export const kpiMeasurements = createKpiMeasurements(
  weeklyStore,
  createKpiRecipeExecution(),
  () => new Date(),
  randomUUID,
);
