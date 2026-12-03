export { getAppMetadata } from "./app-metadata-repository";
export { initializeAppMetadata } from "./app-metadata-repository";
export { setAppMetadata } from "./app-metadata-repository";
export type { SyncRunOptions } from "./sync-state-repository";
export { saveCheckpoints } from "./sync-state-repository";
export { getCheckpoint } from "./sync-state-repository";
export { recordSyncRun } from "./sync-state-repository";
export { finishSyncRun } from "./sync-state-repository";
export { upsertActivities } from "./activity-repository";
export { listRecentActivities } from "./activity-repository";
export { listActivityIdsNeedingEffortBackfill } from "./activity-repository";
export { activityEffortCoverage } from "./activity-repository";
export { listActivitiesForDashboard } from "./activity-repository";
export { getActivityByGarminId } from "./activity-repository";
export { listActivitiesForComparison } from "./activity-repository";
export { listStoredDailyHealthDates } from "./daily-health-repository";
export { upsertDailyHealth } from "./daily-health-repository";
export { listDailyHealthMissingGapDates } from "./daily-health-repository";
export { listDailyHealthRepairCandidateDates } from "./daily-health-repository";
export { listDailyHealthIntensityRepairCandidateDates } from "./daily-health-repository";
export { listDailyHealthTrailingCandidateDates } from "./daily-health-repository";
export { listRecentDailyHealth } from "./daily-health-repository";
export { listTrainerRecoveryPreview } from "./daily-health-repository";
export { healthHistoryBounds } from "./daily-health-repository";
export { writeGarminAthleteBaselineRefresh } from "./athlete-baseline-repository";
export { recordGarminAthleteBaselineFailure } from "./athlete-baseline-repository";
export { getGarminAthleteBaseline } from "./athlete-baseline-repository";
export { writeGarminBodyMetricsRefresh } from "./body-metrics-repository";
export { recordGarminBodyMetricsFailure } from "./body-metrics-repository";
export { getGarminBodyMetrics } from "./body-metrics-repository";
export { upsertActivityDetail } from "./activity-detail-repository";
export { upsertActivityHrZoneTime } from "./activity-detail-repository";
export { recordActivityDetailAttempt } from "./activity-detail-repository";
export { getActivityDetailAttempt } from "./activity-detail-repository";
export { listActivityIdsNeedingDetail } from "./activity-detail-repository";
export { activityDetailCoverage } from "./activity-detail-repository";
export { listActivityDetailAvailability } from "./activity-detail-repository";
export { getActivityDetailForAnalytics } from "./activity-read-model-repository";
export { getActivityTerrainInput } from "./activity-read-model-repository";
export { getActivityGroundingExtras } from "./activity-read-model-repository";
export { getActivityDashboardDetail } from "./activity-read-model-repository";
export { dataCounts } from "./import-summary-repository";
export { importSummary } from "./import-summary-repository";
export type { GarminRawPayloadRecord } from "./raw-payload-repository";
export { upsertGarminRawPayload } from "./raw-payload-repository";
export type {
  ActivityDashboardDetail,
  ActivityEffortCoverage,
} from "../local-data/contracts";
export { getTrainerProfile, saveTrainerProfile } from "./profile-repository";
/** @public Runtime capability passed by namespace through local-data/composition to
 * createLocalData/createLocalDataDeletion; Knip cannot follow that property use. */
export { clearChatAndProfile, clearGarminData } from "./local-data-lifecycle";
