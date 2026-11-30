import {
  attachWeekTotals,
  executeMeasurementTool,
  executeWeeklyTool,
} from "./tool-weekly";
import { addDays, weeklyCalendar } from "../weekly/calendar";
import { executeAnalyticsTool } from "./tool-analytics";
import { executeLocalDataTool } from "./tool-local-data";
import { executeTrainingPlanTool } from "./tool-training-plan";
import type { TrainerToolExecutionInput } from "./tool-execution-input";
import type { TrainerToolStep } from "./tool-types";
import type { TrainerToolPorts } from "./tool-ports";
import { describeDetail, exceptionDetail } from "./tool-error-detail";

/** Executes an admitted, parsed call; orchestration retains all admission policy. */
export async function executeTrainerTool(
  input: TrainerToolExecutionInput,
  ports: TrainerToolPorts,
): Promise<TrainerToolStep> {
  try {
    switch (input.toolName) {
      case "getWeeklyPlan":
      case "getWeeklyKpis":
      case "getKpiProgress":
        return executeWeeklyTool(input, ports.weekly);
      case "saveWeeklyDocuments":
      case "saveWeeklyKpis": {
        const step = executeWeeklyTool(input, ports.weekly);
        if (
          step.status === "succeeded" &&
          input.weeklyTurn &&
          ports.weekly &&
          ports.measurements
        ) {
          // Save already committed. This one best-effort effect must never
          // change its result or cause an uncertain/repeated weekly save; a
          // refresh failure is only noted in the summary.
          const changes =
            input.toolName === "saveWeeklyKpis"
              ? [input.input]
              : (input.input.kpiChanges ?? []);
          try {
            const current = weeklyCalendar(
              new Date(),
              input.weeklyTurn.timeZone,
            ).weekStart;
            const eligibleWeeks = [current, addDays(current, -7)];
            for (const week of eligibleWeeks) {
              if (
                changes.some(
                  (change) =>
                    change.weekStart === week &&
                    change.commitment &&
                    change.commitment.origin !== "review-defined",
                ) &&
                ports.weekly.readKpis(week).latestId !==
                  input.kpiSnapshots?.find((read) => read.weekStart === week)
                    ?.latestId
              )
                await ports.measurements.refresh(
                  input.weeklyTurn.timeZone,
                  week,
                );
            }
          } catch (error) {
            step.summary += ` The saved change stands; the follow-up measurement refresh did not complete (${describeDetail(exceptionDetail(error))}).`;
          }
        }
        // Read after the refresh settled; the status never changes the save.
        if (step.status === "succeeded" && ports.weekly)
          attachWeekTotals(
            step,
            input.toolName === "saveWeeklyKpis"
              ? [input.input.weekStart]
              : (input.input.kpiChanges ?? []).map((c) => c.weekStart),
            ports.weekly,
          );
        return step;
      }
      case "saveKpiRecipes": {
        const step = await executeMeasurementTool(input, ports.measurements);
        if (step.status === "succeeded" && ports.weekly)
          attachWeekTotals(step, [input.input.weekStart], ports.weekly);
        return step;
      }
      case "refreshKpiMeasurements":
        return await executeMeasurementTool(input, ports.measurements);
      case "analyzeActivityTerrain":
      case "describeGarminDatabase":
      case "runReadOnlySql":
      case "runMathAnalysis":
        return executeAnalyticsTool(input, ports.analytics);
      case "runGarminSync":
      case "getSyncStatus":
      case "verifyActivityReference":
      case "forceRefreshActivityDetail":
      case "getActivityDetailAvailability":
      case "getActivityDashboard":
      case "getActivityDetailSlice":
        return await executeLocalDataTool(input, ports.localData);
      case "getTrainingPlan":
      case "saveTrainingPlan":
        return executeTrainingPlanTool(input, ports.trainingPlan);
    }
  } catch (error) {
    // Garmin connector errors can carry credentials; their detail is class/code only.
    const detail = exceptionDetail(
      error,
      input.toolName === "runGarminSync" ||
        input.toolName === "forceRefreshActivityDetail",
    );
    const mutating = [
      "saveWeeklyDocuments",
      "saveWeeklyKpis",
      "saveKpiRecipes",
      "saveTrainingPlan",
    ].includes(input.toolName);
    return {
      index: input.index,
      tool: input.toolName,
      status: "failed",
      summary: `${input.toolName} failed before returning bounded evidence (${describeDetail(detail)}).${mutating ? " It may or may not have been saved; re-read before any future attempt." : ""}`,
      privacy:
        "Error class and a redacted, bounded message only; no raw provider, connector, credential, or stream details are exposed.",
      reason: "tool_exception",
      detail,
    };
  }
}
