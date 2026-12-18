import { randomUUID } from "node:crypto";
import { getDatabase, openReadOnlyDatabase } from "../db/connection";
import { createWeeklyStore } from "../db/weekly-repository";
import { createKpiRecipeExecution } from "../ai/analytics/recipe-execution";
import { createWeekly } from "./application";
import { createKpiMeasurements } from "./measurements";
import { createKpiComparison } from "./comparison";
const weeklyStore = createWeeklyStore(getDatabase);
export const weekly = createWeekly(weeklyStore, () => new Date(), randomUUID);
const execution = createKpiRecipeExecution();
export const kpiMeasurements = createKpiMeasurements(
  weeklyStore,
  execution,
  () => new Date(),
  randomUUID,
);
export const compareWeeklyKpis = createKpiComparison(() => {
  const db = openReadOnlyDatabase();
  try {
    const version = db.pragma("data_version", { simple: true });
    return {
      store: createWeeklyStore(() => db),
      changed: () => db.pragma("data_version", { simple: true }) !== version,
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}, execution);
