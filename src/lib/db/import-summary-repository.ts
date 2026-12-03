import { noteLocalFailure } from "../diagnostics/local-failure";
import type {
  LocalDataCounts,
  LocalImportSummary,
} from "../local-data/contracts";
import { getDatabase } from "./connection";
import { getCheckpoint } from "./sync-state-repository";
import { activityEffortCoverage } from "./activity-repository";
import { healthCoverage } from "./daily-health-repository";
import { getGarminAthleteBaseline } from "./athlete-baseline-repository";
import { getGarminBodyMetrics } from "./body-metrics-repository";
import { activityDetailCoverage } from "./activity-detail-repository";

/** @public Runtime capability passed by namespace through local-data/composition to
 * createLocalData/createLocalDataDeletion; Knip cannot follow that property use. */
export function dataCounts(): LocalDataCounts {
  const activityRow = getDatabase()
    .prepare("select count(*) as count from activity")
    .get() as { count: number };
  const coverage = healthCoverage();
  const detailRow = getDatabase()
    .prepare(
      "select count(*) as count from activity_detail_availability where status in ('available', 'partial')",
    )
    .get() as { count: number };
  return {
    activities: activityRow.count,
    healthDays: coverage.totalRows,
    healthCoverage: coverage,
    detailedActivities: detailRow.count,
    detailCoverage: activityDetailCoverage(),
    activityEffortCoverage: activityEffortCoverage(),
  };
}

function summaryCheckpoint<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    noteLocalFailure("Decode saved import checkpoint for the summary", error);
    return null;
  }
}

/** @public Runtime capability passed by namespace through local-data/composition to
 * createLocalData/createLocalDataDeletion; Knip cannot follow that property use. */
export function importSummary(): LocalImportSummary {
  const counts = dataCounts();
  const history = getCheckpoint("garmin_history_v1");
  const discovery = getCheckpoint("garmin_discovery_v1");
  const latestActivity = getDatabase()
    .prepare("select max(started_at) as value from activity")
    .get() as { value: number | null };
  const healthRange = getDatabase()
    .prepare("select min(date) as start, max(date) as end from daily_health")
    .get() as { start: string | null; end: string | null };
  return {
    ...counts,
    athleteBaseline: getGarminAthleteBaseline(),
    bodyMetrics: getGarminBodyMetrics(),
    latestActivityDate: latestActivity.value
      ? new Date(latestActivity.value).toISOString().slice(0, 10)
      : null,
    healthStartDate: healthRange.start,
    healthEndDate: healthRange.end,
    history: summaryCheckpoint(history),
    discovery: summaryCheckpoint(discovery),
  };
}
