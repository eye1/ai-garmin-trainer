import type { SplitHeartRate } from "./split-heart-rate";

type SupplementCoverageStatus =
  "populated" | "empty" | "unavailable" | "failed" | "not_imported";

export type SupplementCoverage = {
  status: SupplementCoverageStatus;
  reason: string | null;
};

export const HEALTH_SUPPLEMENT_GROUPS = [
  "sleep",
  "hrv",
  "stress",
  "body_battery",
  "vo2_max",
] as const;
export type HealthSupplementGroup = (typeof HEALTH_SUPPLEMENT_GROUPS)[number];

export const ACTIVITY_SUPPLEMENT_GROUPS = [
  "activity_body_battery",
  "running_dynamics",
  "lap_hr_zones",
  "snowboard_splits",
  "snow_run_lift_splits",
] as const;
export type ActivitySupplementGroup =
  (typeof ACTIVITY_SUPPLEMENT_GROUPS)[number];

type StressBreakdown = {
  totalSeconds: number | null;
  restSeconds: number | null;
  lowSeconds: number | null;
  mediumSeconds: number | null;
  highSeconds: number | null;
  activitySeconds: number | null;
  uncategorizedSeconds: number | null;
};

export type SleepComponentEvidence = {
  component: string;
  value: number | null;
  qualifier: string | null;
};

export type HealthSupplementDay = {
  date: string;
  hrv: {
    weeklyAvgMs: number | null;
    balancedLowMs: number | null;
    balancedUpperMs: number | null;
    feedbackCode: string | null;
  } | null;
  sleep: {
    overallQualifier: string | null;
    components: SleepComponentEvidence[];
  } | null;
  stress: StressBreakdown | null;
  bodyBattery: { charged: number | null; drained: number | null } | null;
  coverage: Record<HealthSupplementGroup, SupplementCoverage>;
};

export type Vo2Point = {
  date: string;
  branch: "generic" | "cycling" | "rowing";
  vo2Max: number | null;
  vo2MaxPrecise: number | null;
  sport: string | null;
  subSport: string | null;
};

export type HealthSupplements = {
  from: string | null;
  to: string | null;
  days: HealthSupplementDay[];
  vo2: Vo2Point[];
};

type LapZoneBucket = {
  bucket: number;
  kind: "below" | "zone" | "above";
  zone: number | null;
  seconds: number;
  lowerBpm: number | null;
  upperBpm: number | null;
};

export type LapZoneEvidence = {
  lapNumber: number;
  calcMethod: string | null;
  sourceMaxHeartRate: number | null;
  sourceRestingHeartRate: number | null;
  buckets: LapZoneBucket[];
};

type SnowTypeTotal = {
  splitType: string;
  count: number | null;
  durationSec: number | null;
  distanceMeters: number | null;
  bestSplitDistanceMeters: number | null;
  maxSpeedMps: number | null;
};

export type SnowRunEntry = {
  splitKey: string;
  timerSeconds: number | null;
  distanceMeters: number | null;
  descentMeters: number | null;
  ascentMeters: number | null;
  avgSpeedMps: number | null;
  maxSpeedMps: number | null;
  heartRate?: SplitHeartRate;
};

export type ActivitySupplement = {
  bodyBatteryDelta: number | null;
  listCadence: {
    avgSpm: number | null;
    maxSpm: number | null;
    strideLengthCm: number | null;
  };
  fitCadence: { avgCpm: number | null; stepLengthM: number | null };
  lapZones: LapZoneEvidence[];
  snowTotals: SnowTypeTotal[];
  snowRuns: {
    relevant?: boolean;
    total: number;
    returned: number;
    truncated: boolean;
    entries: SnowRunEntry[];
  };
  coverage: Record<ActivitySupplementGroup, SupplementCoverage>;
};

export const SNOW_RUN_LIST_LIMIT = 2_000;
export const ACTIVITY_LAP_LIMIT = 100;
