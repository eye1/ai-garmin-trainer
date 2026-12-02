export type ExtraDataGroup =
  | "sleep"
  | "hrv"
  | "vo2_max"
  | "body_battery"
  | "stress"
  | "activity_body_battery"
  | "running_dynamics"
  | "snowboard_splits"
  | "lap_hr_zones"
  | "snow_run_lift_splits";

type ExtraCoverageStatus = "populated" | "empty" | "unavailable" | "failed";

export type ExtraCoverage = {
  group: ExtraDataGroup;
  subjectType: "date" | "activity";
  subjectId: string;
  status: ExtraCoverageStatus;
  reason: string | null;
};

export type SleepDetail = {
  startGmtMs: number | null;
  endGmtMs: number | null;
  startLocal: string | null;
  endLocal: string | null;
  utcOffsetMinutes: number | null;
  awakeCount: number | null;
  avgSleepStress: number | null;
  avgHeartRate: number | null;
  unmeasurableSeconds: number | null;
  windowConfirmationType: string | null;
  overallScore: number | null;
  overallQualifier: string | null;
  feedbackCode: string | null;
  insightCode: string | null;
  personalizedInsightCode: string | null;
};

export const SLEEP_SCORE_COMPONENTS = [
  "overall",
  "deep",
  "light",
  "rem",
  "total_duration",
  "stress",
  "awake_count",
  "restlessness",
] as const;
export type SleepScoreComponentName = (typeof SLEEP_SCORE_COMPONENTS)[number];

export type SleepScoreComponent = {
  component: SleepScoreComponentName;
  value: number | null;
  qualifier: string | null;
  optimalStart: number | null;
  optimalEnd: number | null;
  idealStartSeconds: number | null;
  idealEndSeconds: number | null;
};

export type HrvDetail = {
  weeklyAvgMs: number | null;
  lastNight5MinHighMs: number | null;
  baselineLowUpperMs: number | null;
  baselineBalancedLowMs: number | null;
  baselineBalancedUpperMs: number | null;
  baselineMarkerValue: number | null;
  feedbackCode: string | null;
};

export type BodyBatteryDay = {
  minLevel: number | null;
  maxLevel: number | null;
  charged: number | null;
  drained: number | null;
  latestLevel: number | null;
  endOfDayLevel: number | null;
  feedbackLevel: number | null;
  feedbackAtGmt: string | null;
  feedbackShortCode: string | null;
  feedbackLongCode: string | null;
  endOfDayFeedbackLevel: number | null;
  endOfDayFeedbackAtGmt: string | null;
  endOfDayFeedbackShortCode: string | null;
  endOfDayFeedbackLongCode: string | null;
};

export type BodyBatteryEvent = {
  eventKey: string;
  eventType: string | null;
  startGmt: string | null;
  startLocal: string | null;
  durationSeconds: number | null;
  impact: number | null;
  feedbackType: string | null;
  shortFeedback: string | null;
  sourceActivityId: string | null;
};

export type StressDay = {
  avgLevel: number | null;
  maxLevel: number | null;
  qualifier: string | null;
  totalSeconds: number | null;
  restSeconds: number | null;
  activitySeconds: number | null;
  uncategorizedSeconds: number | null;
  lowSeconds: number | null;
  mediumSeconds: number | null;
  highSeconds: number | null;
  restFraction: number | null;
  activityFraction: number | null;
  uncategorizedFraction: number | null;
  lowFraction: number | null;
  mediumFraction: number | null;
  highFraction: number | null;
};

export type DailyExtras = {
  date: string;
  sleep?: {
    detail: SleepDetail;
    components: SleepScoreComponent[] | null;
  } | null;
  hrv?: HrvDetail | null;
  bodyBattery?: {
    day: BodyBatteryDay;
    events: BodyBatteryEvent[] | null;
  } | null;
  stress?: StressDay | null;
  vo2?: Vo2Reading[];
  coverage: ExtraCoverage[];
};

export type Vo2Branch = "generic" | "cycling" | "rowing";
export type Vo2Reading = {
  date: string;
  branch: Vo2Branch;
  vo2Max: number | null;
  vo2MaxPrecise: number | null;
  sport: string | null;
  subSport: string | null;
};

export const SNOWBOARD_SPLIT_TYPES = [
  "SKI_RUN_SPLIT",
  "SKI_LIFT_SPLIT",
  "ASCENT_SPLIT",
  "DESCENT_SPLIT",
  "TRANSITION",
] as const;
type SnowboardSplitType = (typeof SNOWBOARD_SPLIT_TYPES)[number];

export type SplitTypeSummary = {
  splitType: SnowboardSplitType;
  count: number | null;
  durationSec: number | null;
  distanceMeters: number | null;
  avgSpeedMps: number | null;
  maxSpeedMps: number | null;
  totalAscentMeters: number | null;
  elevationLossMeters: number | null;
  avgElevationGainMeters: number | null;
  maxElevationGainMeters: number | null;
  maxDistanceMeters: number | null;
  numFalls: number | null;
  numClimbSends: number | null;
};

export type ActivityListExtras = {
  garminId: string;
  bodyBatteryDelta: number | null;
  avgRunCadenceSpm: number | null;
  maxRunCadenceSpm: number | null;
  avgDoubleCadenceSpm: number | null;
  maxDoubleCadenceSpm: number | null;
  avgFractionalCadenceSpm: number | null;
  maxFractionalCadenceSpm: number | null;
  avgStrideLengthCm: number | null;
  avgVerticalOscillationCm: number | null;
  avgGroundContactTimeMs: number | null;
  avgGroundContactBalancePct: number | null;
  avgVerticalRatioPct: number | null;
  avgGradeAdjustedSpeedMps: number | null;
  splits: SplitTypeSummary[] | null;
  coverage: ExtraCoverage[];
};

export type FitDynamics = {
  avgCadenceCpm: number | null;
  maxCadenceCpm: number | null;
  totalCycles: number | null;
  avgVerticalOscillationCm: number | null;
  avgStanceTimeMs: number | null;
  avgStanceTimeBalancePct: number | null;
  avgVerticalRatioPct: number | null;
  avgStepLengthM: number | null;
  avgGradeAdjustedSpeedMps: number | null;
};

export type LapHrZoneBucket = {
  bucket: number;
  zone: 1 | 2 | 3 | 4 | 5 | null;
  kind: "below" | "zone" | "above";
  seconds: number;
  lowerBpm: number | null;
  upperBpm: number | null;
};

export type LapHrZones = {
  lapNumber: number;
  calcMethod: string | null;
  sourceMaxHeartRate: number | null;
  sourceRestingHeartRate: number | null;
  buckets: LapHrZoneBucket[];
};

export const SNOW_ACTIVITY_SPORTS = [
  "skiing",
  "alpine_skiing",
  "resort_skiing",
  "backcountry_skiing",
  "cross_country_skiing",
  "skate_skiing",
  "snowboarding",
  "resort_snowboarding",
  "backcountry_snowboarding",
] as const;

export type SnowSplit = {
  splitKey: string;
  messageIndex: number;
  sourceOrder: number;
  splitType: "run" | "lift";
  startTime: string | null;
  endTime: string | null;
  elapsedSeconds: number | null;
  timerSeconds: number | null;
  movingSeconds: number | null;
  distanceMeters: number | null;
  avgSpeedMps: number | null;
  maxSpeedMps: number | null;
  avgVerticalSpeedMps: number | null;
  ascentMeters: number | null;
  descentMeters: number | null;
  startElevationMeters: number | null;
  startLat: number | null;
  startLon: number | null;
  endLat: number | null;
  endLon: number | null;
};

export type SnowSplitEvidence = {
  rows: SnowSplit[];
  status: ExtraCoverageStatus;
  reason: string | null;
};

export type FitActivityExtras = {
  snowSplits?: SnowSplitEvidence;
  session: FitDynamics;
  laps: Array<{
    lapNumber: number;
    startTime: string | null;
    dynamics: FitDynamics;
  }>;
  lapZones: LapHrZones[];
  lapZoneStatus: { status: ExtraCoverageStatus; reason: string | null };
};
