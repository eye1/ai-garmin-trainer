import type {
  ActivityAnalyticsDetail,
  ActivityDashboardDetail,
  ActivityDashboardListPage,
  ActivityReferenceInput,
  ActivitySearch,
  LocalDataCounts,
  LocalImportSummary,
} from "./contracts";
import type {
  TrainerRecoveryDay,
  ActivityGroundingExtras,
} from "./grounding-contracts";
import type {
  GarminAthleteBaselineDto,
  GarminBodyMetricsDto,
  NormalizedActivity,
  NormalizedDailyHealth,
} from "../garmin/types";
import type {
  ActivityDetailAvailability,
  ActivityDetailCoverage,
} from "../garmin/detail-types";
import type {
  ActivitySupplement,
  HealthSupplements,
} from "./supplement-contracts";
import { interpretActivityReference } from "./activity-policy";
import {
  DASHBOARD_OVERVIEW_ROW_LIMIT,
  projectDashboardOverview,
} from "./dashboard-overview";
import {
  analyzeTerrainSections,
  type TerrainPoint,
} from "../analytics/terrain-sections";
import {
  TERRAIN_TUNING_DEFAULTS,
  type TerrainTuning,
} from "../analytics/terrain-tuning";

export function createTerrainAnalysis(
  read: (id: string) => {
    sport: string | null;
    points: readonly TerrainPoint[];
  },
  readTuning: () => TerrainTuning = () => TERRAIN_TUNING_DEFAULTS,
) {
  return (id: string, rowLimit = 100) => {
    const tuning = readTuning();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id))
      return analyzeTerrainSections(id, null, [], rowLimit, tuning);
    const input = read(id);
    return analyzeTerrainSections(
      id,
      input.sport,
      input.points,
      rowLimit,
      tuning,
    );
  };
}

export function createActivityDashboardEvidence(
  read: LocalDataReads["getActivityDashboardDetail"],
  terrain: ReturnType<typeof createTerrainAnalysis>,
  readExtras: (id: string) => ActivityGroundingExtras,
) {
  return (id: string) => {
    const dashboard = read(id);
    return dashboard
      ? {
          overview: projectDashboardOverview(
            dashboard,
            terrain(id, DASHBOARD_OVERVIEW_ROW_LIMIT),
            readExtras(id),
          ),
          visualInput: {
            garminId: id,
            charts: dashboard.charts,
            route: dashboard.route,
          },
        }
      : null;
  };
}

export function createActivityDashboard(
  read: LocalDataReads["getActivityDashboardDetail"],
  terrain: ReturnType<typeof createTerrainAnalysis>,
  readExtras: (id: string) => ActivityGroundingExtras,
) {
  const capture = createActivityDashboardEvidence(read, terrain, readExtras);
  return (id: string) => capture(id)?.overview ?? null;
}

/** Consumer-owned synchronous reads and complete atomic lifecycle capabilities. */
export interface LocalDataReads {
  listActivitiesForDashboard(
    options?: ActivitySearch,
  ): ActivityDashboardListPage;
  getActivityDashboardDetail(garminId: string): ActivityDashboardDetail | null;
  listRecentDailyHealth(limit?: number): NormalizedDailyHealth[];
  listTrainerRecoveryPreview(): TrainerRecoveryDay[];
  /** Null when no daily-health window exists. */
  getHealthSupplements(dayLimit: number): HealthSupplements | null;
  getActivitySupplement(garminId: string): ActivitySupplement;
  listRecentActivities(limit?: number): NormalizedActivity[];
  listActivitiesForComparison(limit?: number): NormalizedActivity[];
  getActivityByGarminId(garminId: string): NormalizedActivity | null;
  getActivityDetailForAnalytics(garminId: string): ActivityAnalyticsDetail;
  listActivityDetailAvailability(limit?: number): ActivityDetailAvailability[];
  activityDetailCoverage(): ActivityDetailCoverage;
  dataCounts(): LocalDataCounts;
  importSummary(): LocalImportSummary;
  getGarminAthleteBaseline(): GarminAthleteBaselineDto;
  getGarminBodyMetrics(): GarminBodyMetricsDto;
}

export interface LocalDataLifecycle {
  clearChatAndProfile(): string[];
  clearGarminData(): string[];
  dataCounts(): LocalDataCounts;
}

export const HEALTH_DASHBOARD_DAY_LIMIT = 366;

export function createLocalData(reads: LocalDataReads) {
  return {
    listActivitiesForDashboard: (options?: ActivitySearch) =>
      reads.listActivitiesForDashboard(options),
    getActivityDashboardDetail: (id: string) =>
      reads.getActivityDashboardDetail(id),
    listTrainerRecoveryPreview: () => reads.listTrainerRecoveryPreview(),
    activitySupplement: (id: string) => reads.getActivitySupplement(id),
    listRecentDailyHealth: (limit?: number) =>
      reads.listRecentDailyHealth(limit),
    listRecentActivities: (limit?: number) => reads.listRecentActivities(limit),
    getActivityByGarminId: (id: string) => reads.getActivityByGarminId(id),
    getActivityDetailForAnalytics: (id: string) =>
      reads.getActivityDetailForAnalytics(id),
    listActivityDetailAvailability: (limit?: number) =>
      reads.listActivityDetailAvailability(limit),
    activityDetailCoverage: () => reads.activityDetailCoverage(),
    dataCounts: () => reads.dataCounts(),
    importSummary: () => reads.importSummary(),
    getGarminAthleteBaseline: () => reads.getGarminAthleteBaseline(),
    getGarminBodyMetrics: () => reads.getGarminBodyMetrics(),
    healthDashboard() {
      const days = reads.listRecentDailyHealth(HEALTH_DASHBOARD_DAY_LIMIT);
      return {
        days,
        latestDate: days.length > 0 ? days[0].date : null,
        supplements:
          days.length > 0
            ? reads.getHealthSupplements(HEALTH_DASHBOARD_DAY_LIMIT)
            : null,
      };
    },
    verifyActivityReference(reference: ActivityReferenceInput, matchLimit = 5) {
      return interpretActivityReference(
        reads.listActivitiesForComparison(),
        reference,
        matchLimit,
      );
    },
    summarizeSyncStatus(limit = 10) {
      const counts = reads.dataCounts();
      const coverage = reads.activityDetailCoverage();
      const healthCoverage = counts.healthCoverage ?? {
        totalRows: counts.healthDays,
        completeDays: 0,
        partialDays: 0,
        missingDays: 0,
        metrics: {
          sleepDays: 0,
          restingHeartRateDays: 0,
          hrvDays: 0,
          stressDays: 0,
          stepsDays: 0,
          calorieDays: 0,
          intensityDays: 0,
          bodyBatteryDays: 0,
        },
      };
      const athlete = reads.getGarminAthleteBaseline();
      const bodyMetrics = reads.getGarminBodyMetrics();
      const availability = reads
        .listActivityDetailAvailability(limit)
        .map((item) => ({
          garminId: item.garminId,
          status: item.status,
          recordCount: item.recordCount,
          lapCount: item.lapCount,
          hasStreams: item.hasStreams,
          hasGps: item.hasGps,
          hasHeartRate: item.hasHeartRate,
          hasElevation: item.hasElevation,
        }));
      const history = reads.importSummary().history;
      return {
        ...(history ? { history } : {}),
        counts: { ...counts, healthCoverage },
        coverage,
        athlete,
        bodyMetrics,
        availability,
      };
    },
  };
}

export function createLocalDataDeletion(lifecycle: LocalDataLifecycle) {
  return (scope: unknown) => {
    if (scope !== "chat-profile" && scope !== "garmin-all") return null;
    const deleted =
      scope === "chat-profile"
        ? lifecycle.clearChatAndProfile()
        : lifecycle.clearGarminData();
    return {
      ok: true,
      deleted,
      counts: lifecycle.dataCounts(),
      detail:
        scope === "chat-profile"
          ? "Cleared local conversations, messages, and trainer profile. semantic memory and normalized Garmin data were preserved; use Clear all memory for semantic memory."
          : "Deleted normalized Garmin data, athlete baselines, sync runs, and checkpoints managed by the app. External garmin-mcp-auth tokens were not deleted because the app did not create or own them.",
    };
  };
}
