import type { GarminHistoryState } from "./history-policy";
import type { GarminAthleteBaselineDto, GarminBodyMetricsDto } from "./types";
import type { ActivityDetailCoverage } from "./detail-types";

export type HealthCoverage = {
  totalRows: number;
  completeDays: number;
  partialDays: number;
  missingDays: number;
  metrics: {
    sleepDays: number;
    restingHeartRateDays: number;
    hrvDays: number;
    stressDays: number;
    stepsDays: number;
    calorieDays: number;
    intensityDays: number;
    bodyBatteryDays: number;
  };
};

export type GarminSyncResult = {
  status: "completed" | "failed" | "budget-limited" | "cancelled";
  intent?: import("./sync-policy").SyncIntent;
  sync: import("./sync-policy").SyncState;
  history: GarminHistoryState | null;
  discovery?: import("./discovery-policy").GarminDiscoveryState;
  continuationAvailable: boolean;
  activitiesImported: number;
  healthDaysImported: number;
  activitiesProcessed: number;
  healthDaysRefreshed: number;
  detailsProcessed: number;
  detailsAttempted: number;
  detailsFailed: number;
  detailsRemaining: number;
  stopReason: import("./sync-policy").SyncStopReason | null;
  effortDetailsProcessed: number;
  storedActivities: number;
  storedHealthRows: number;
  coverageStart: string;
  coverageEnd: string;
  healthCoverage: HealthCoverage;
  detailCoverage: ActivityDetailCoverage;
  athleteBaseline: GarminAthleteBaselineDto;
  bodyMetrics: GarminBodyMetricsDto;
  detail: string;
};

type GarminSyncProgress = {
  stage:
    | "starting"
    | "athlete"
    | "body_metrics"
    | "activities"
    | "health"
    | "detail"
    | "completed"
    | "cancelled"
    | "budget-limited"
    | "failed";
  message: string;
  activitiesImported: number;
  healthDaysImported: number;
  detailsProcessed?: number;
  detailsAttempted?: number;
  detailsFailed?: number;
  detailsRemaining?: number;
  stopReason?: import("./sync-policy").SyncStopReason | null;
  detailTotal?: number;
  page?: number;
  date?: string;
  totalHealthDays?: number;
  completedHealthDays?: number;
  athleteAvailability?: GarminAthleteBaselineDto["availability"];
  bodyMetricsAvailability?: GarminBodyMetricsDto["availability"];
};

export type ProgressReporter = (progress: GarminSyncProgress) => void;

export type DetailedBackfillResult = {
  status: "completed" | "failed";
  garminId: string;
  detailStatus: "available" | "partial" | "unsupported" | "failed";
  recordCount: number;
  lapCount: number;
  preservedPrevious: boolean;
  retryable: boolean;
  detail: string;
};

export type DetailRefreshOptions = { force?: boolean };
