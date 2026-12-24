import {
  activityDetailCoverage as readActivityDetailCoverage,
  listActivityDetailAvailability as readActivityDetailAvailability,
} from "../db/activity-detail-repository";
import {
  getActivityDashboardDetail as readActivityDashboardDetail,
  getActivityDetailForAnalytics as readActivityDetailForAnalytics,
  getActivityGroundingExtras,
  getActivityTerrainInput,
} from "../db/activity-read-model-repository";
import {
  getActivityByGarminId as readActivityByGarminId,
  listActivitiesForComparison,
  listActivitiesForDashboard as readActivitiesForDashboard,
  listRecentActivities as readRecentActivities,
} from "../db/activity-repository";
import { getGarminAthleteBaseline as readGarminAthleteBaseline } from "../db/athlete-baseline-repository";
import { getGarminBodyMetrics as readGarminBodyMetrics } from "../db/body-metrics-repository";
import {
  listRecentDailyHealth,
  listTrainerRecoveryPreview as readTrainerRecoveryPreview,
} from "../db/daily-health-repository";
import {
  dataCounts as readDataCounts,
  importSummary as readImportSummary,
} from "../db/import-summary-repository";
import {
  clearChatAndProfile,
  clearGarminData,
} from "../db/local-data-lifecycle";
import {
  getActivitySupplement,
  getHealthSupplements,
} from "../db/supplement-repository";
import { activityImageSource } from "./activity-image-renderer";
import {
  createActivityDashboard,
  createActivityDashboardEvidence,
  createLocalData,
  createLocalDataDeletion,
  createTerrainAnalysis,
} from "./application";

import { readTerrainTuning } from "./terrain-tuning-store";

export { readTerrainTuning, writeTerrainTuning } from "./terrain-tuning-store";
export {
  dataUpgradeNotice,
  dismissDataUpgradeNotice,
} from "../db/schema-upgrade-notice-repository";

export const analyzeActivityTerrain = createTerrainAnalysis(
  getActivityTerrainInput,
  readTerrainTuning,
);

export const {
  listActivitiesForDashboard,
  listTrainerRecoveryPreview,
  listRecentActivities,
  getActivityByGarminId,
  getActivityDetailForAnalytics,
  listActivityDetailAvailability,
  activityDetailCoverage,
  dataCounts,
  importSummary,
  getGarminAthleteBaseline,
  getGarminBodyMetrics,
  healthDashboard,
  activitySupplement,
  verifyActivityReference,
  summarizeSyncStatus,
} = createLocalData({
  listActivitiesForDashboard: readActivitiesForDashboard,
  getActivityDashboardDetail: readActivityDashboardDetail,
  listTrainerRecoveryPreview: readTrainerRecoveryPreview,
  listRecentDailyHealth,
  listRecentActivities: readRecentActivities,
  getActivityByGarminId: readActivityByGarminId,
  getActivityDetailForAnalytics: readActivityDetailForAnalytics,
  listActivityDetailAvailability: readActivityDetailAvailability,
  activityDetailCoverage: readActivityDetailCoverage,
  dataCounts: readDataCounts,
  importSummary: readImportSummary,
  listActivitiesForComparison,
  getGarminAthleteBaseline: readGarminAthleteBaseline,
  getGarminBodyMetrics: readGarminBodyMetrics,
  getActivitySupplement,
  getHealthSupplements,
});
export function getActivityDashboardDetail(id: string) {
  const dashboard = readActivityDashboardDetail(id);
  return dashboard
    ? { ...dashboard, terrainSections: analyzeActivityTerrain(id) }
    : null;
}
export const getActivityDashboard = createActivityDashboard(
  readActivityDashboardDetail,
  analyzeActivityTerrain,
  getActivityGroundingExtras,
);
const captureActivityDashboard = createActivityDashboardEvidence(
  readActivityDashboardDetail,
  analyzeActivityTerrain,
  getActivityGroundingExtras,
);
export function getActivityDashboardEvidence(id: string) {
  const captured = captureActivityDashboard(id);
  return captured
    ? { ...captured, source: activityImageSource(captured.visualInput) }
    : null;
}
export const deleteLocalData = createLocalDataDeletion({
  clearChatAndProfile,
  clearGarminData,
  dataCounts: readDataCounts,
});
