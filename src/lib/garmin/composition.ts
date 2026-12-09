import {
  activityDetailCoverage,
  dataCounts,
  getActivityByGarminId,
  getActivityDetailForAnalytics,
  getGarminAthleteBaseline,
  getGarminBodyMetrics,
  listActivityDetailAvailability,
  listRecentActivities,
} from "../local-data/composition";
import { liveConfigurationStatus, requireRuntimeEnv } from "../env";
import {
  finishSyncRun,
  getCheckpoint,
  recordSyncRun,
  saveCheckpoints,
} from "../db/sync-state-repository";
import {
  healthHistoryBounds,
  listDailyHealthMissingGapDates,
  listDailyHealthRepairCandidateDates,
  listDailyHealthIntensityRepairCandidateDates,
  listDailyHealthTrailingCandidateDates,
  listStoredDailyHealthDates,
  upsertDailyHealth,
} from "../db/daily-health-repository";
import {
  getActivityDetailAttempt,
  listActivityIdsNeedingDetail,
  recordActivityDetailAttempt,
  replaceTrimmedActivityDetail,
  upsertActivityDetail,
  upsertActivityHrZoneTime,
} from "../db/activity-detail-repository";
import {
  listActivityIdsNeedingEffortBackfill,
  upsertActivities,
} from "../db/activity-repository";
import {
  recordGarminAthleteBaselineFailure,
  writeGarminAthleteBaselineRefresh,
} from "../db/athlete-baseline-repository";
import {
  recordGarminBodyMetricsFailure,
  writeGarminBodyMetricsRefresh,
} from "../db/body-metrics-repository";
import { upsertGarminRawPayload } from "../db/raw-payload-repository";
import {
  recordExtraCoverage,
  upsertActivityListExtras,
  upsertDailyExtras,
  upsertFitActivityExtras,
} from "../db/extra-data-repository";
import { createGarminImports } from "./sync-import";
import { GarminSafeFailure } from "./failure";
import { localException, noteLocalFailure } from "../diagnostics/local-failure";
import { createOfficialReader } from "./official-reader";
import {
  GARMIN_KEY_MISSING,
  garminApiKey,
  garminKeyConfigured,
  garminTransport,
} from "./connection";
import { createConnectionCheck } from "./connection-check";
import { createActivityDetailRequests } from "./detail-requests";
import { kpiMeasurements } from "../weekly/composition";
import { autoSyncLifetime } from "./auto-sync-lifetime";

const createReader = (
  control?: Parameters<typeof createOfficialReader>[0]["control"],
) =>
  createOfficialReader({
    control,
    apiKey: garminApiKey,
    fetch: garminTransport(),
    archive: upsertGarminRawPayload,
    reportFailure: reportGarminFailure,
  });
export function reportGarminFailure(operation: string, error: unknown): string {
  if (error instanceof GarminSafeFailure) {
    console.warn("Garmin operation failed", {
      operation,
      detail: error.message,
    });
    return `${operation}: ${error.message}`;
  }
  noteLocalFailure(operation, error);
  const { code, errorClass } = localException(error);
  return `${operation} failed (${code ?? errorClass}).`;
}

const imports = createGarminImports({
  reportFailure: reportGarminFailure,
  historyStartDate: () => requireRuntimeEnv().GARMIN_HISTORY_START_DATE,
  autoSyncSettings: () => ({
    enabled: requireRuntimeEnv().GARMIN_AUTO_SYNC === "true",
    keyReady: garminConnectionReady().ok,
  }),
  clock: () => new Date(),
  wait: (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
  createReader,
  store: {
    dataCounts,
    healthHistoryBounds,
    finishSyncRun,
    getCheckpoint,
    getGarminAthleteBaseline,
    getGarminBodyMetrics,
    listActivityIdsNeedingDetail,
    listDailyHealthMissingGapDates,
    listDailyHealthRepairCandidateDates,
    listDailyHealthIntensityRepairCandidateDates,
    listDailyHealthTrailingCandidateDates,
    listStoredDailyHealthDates,
    listActivityIdsNeedingEffortBackfill,
    listRecentActivities,
    recordActivityDetailAttempt,
    recordGarminAthleteBaselineFailure,
    recordGarminBodyMetricsFailure,
    recordSyncRun,
    saveCheckpoints,
    upsertActivities,
    replaceTrimmedActivityDetail,
    upsertActivityDetail,
    upsertActivityHrZoneTime,
    upsertDailyHealth,
    upsertDailyExtras: (days) => upsertDailyExtras(days),
    upsertActivityListExtras: (items) => upsertActivityListExtras(items),
    upsertFitActivityExtras: (garminId, extras) =>
      upsertFitActivityExtras(garminId, extras),
    recordExtraCoverage: (entries) => recordExtraCoverage(entries),
    writeGarminAthleteBaselineRefresh,
    writeGarminBodyMetricsRefresh,
    getDetailAvailability: (garminId) =>
      getActivityDetailForAnalytics(garminId).availability,
  },
});

async function measuredAfterSync<T extends { status: string }>(
  work: Promise<T>,
): Promise<T> {
  const result = await work;
  if (result.status === "completed")
    await kpiMeasurements
      .refresh(Intl.DateTimeFormat().resolvedOptions().timeZone)
      .catch((error: unknown) =>
        noteLocalFailure("Refresh weekly measurements after sync", error),
      );
  return result;
}
export const runGarminSync = ((onProgress, options) =>
  measuredAfterSync(
    imports.runGarminSync(onProgress, options ?? {}),
  )) as typeof imports.runGarminSync;
export function garminAutoSyncOwner(identity: string | null): boolean {
  try {
    return (
      process.env.TRAINER_DESKTOP === "1" &&
      identity === liveConfigurationStatus().boot
    );
  } catch {
    return false;
  }
}
export async function runGarminAutoSync(signal: AbortSignal) {
  if (autoSyncLifetime().stopping || signal.aborted) return null;
  const result = await imports.runAutoSync(
    () => autoSyncLifetime().stopping || signal.aborted,
  );
  return result ? measuredAfterSync(Promise.resolve(result)) : null;
}
export const { syncSummary, syncSummaryWithAutoSync, backfillActivityDetail } =
  imports;
export const isGarminSyncRunning = imports.isSyncRunning;
export const cancelGarminSync = imports.requestCancel;
export const verifyGarminConnection = createConnectionCheck(
  createReader,
  reportGarminFailure,
);
export const garminConnectionReady = () =>
  garminKeyConfigured()
    ? { ok: true, detail: "Garmin Personal API key configured." }
    : { ok: false, detail: GARMIN_KEY_MISSING };
export const activityDetailRequests = createActivityDetailRequests({
  activityDetailCoverage,
  listActivityDetailAvailability,
  listRecentActivities,
  getActivityDetailAttempt,
  backfillActivityDetail,
  activityExists: (garminId) => Boolean(getActivityByGarminId(garminId)),
});
