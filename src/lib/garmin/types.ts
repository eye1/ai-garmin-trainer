export type GarminActivityPayload = {
  activityId: string | number;
  activityName?: string;
  activityType?: { typeKey?: string } | string;
  startTimeLocal?: string;
  duration?: number;
  distance?: number;
  calories?: number;
  averageHR?: number;
  maxHR?: number;
  steps?: number;
  elevationGain?: number;
  elevationLoss?: number;
  trainingEffect?: number;
  training_effect?: number;
  anaerobic_training_effect?: number;
  anaerobicTrainingEffect?: number;
  training_effect_label?: string;
  trainingEffectLabel?: string;
  training_load?: number;
  trainingLoad?: number;
  moderate_intensity_minutes?: number;
  moderateIntensityMinutes?: number;
  vigorous_intensity_minutes?: number;
  vigorousIntensityMinutes?: number;
  total_intensity_minutes?: number;
  totalIntensityMinutes?: number;
  summaryDTO?: Record<string, unknown>;
};

export type NormalizedActivity = {
  garminId: string;
  name: string | null;
  sport: string;
  startedAt: Date;
  localDate: string;
  durationSec: number | null;
  distanceMeters: number | null;
  calories: number | null;
  avgHeartRate: number | null;
  maxHeartRate: number | null;
  steps: number | null;
  elevationGainMeters: number | null;
  elevationLossMeters: number | null;
  trainingEffect: number | null;
  anaerobicTrainingEffect?: number | null;
  trainingEffectLabel?: string | null;
  trainingLoad?: number | null;
  moderateIntensityMinutes?: number | null;
  vigorousIntensityMinutes?: number | null;
  totalIntensityMinutes?: number | null;
};

export type NormalizedDailyHealth = {
  date: string;
  sleepMinutes: number | null;
  sleepScore: number | null;
  sleepDeepMinutes: number | null;
  sleepLightMinutes: number | null;
  sleepRemMinutes: number | null;
  sleepAwakeMinutes: number | null;
  sleepNapMinutes: number | null;
  restingHeartRate: number | null;
  hrvStatus: string | null;
  hrvMs: number | null;
  stressAvg: number | null;
  steps: number | null;
  calories: number | null;
  activeCalories: number | null;
  restingCalories: number | null;
  totalCalories: number | null;
  intensityMinutes: number | null;
  bodyBatteryAvg: number | null;
  bodyBatteryMorning: number | null;
  bodyBatteryEvening: number | null;
  availability: "complete" | "partial" | "missing";
};

export type GarminDataSource = "garmin_mcp" | "garmin_official";

export type GarminAthleteBaselineAvailability =
  "complete" | "partial" | "unavailable" | "failed";

export type HeartRateZoneBoundaryDto = {
  zone: 1 | 2 | 3 | 4 | 5;
  label: string | null;
  lowerBpm: number;
  upperBpm: number | null;
};

type HeartRateZoneSetDto = {
  status: "garmin_configured" | "derived_from_garmin_max_hr" | "unavailable";
  source: GarminDataSource | "derived" | null;
  formula: string | null;
  boundaries: HeartRateZoneBoundaryDto[];
};

export type GarminAthleteBaselineValues = {
  configuredMaxHeartRateBpm: number | null;
  heartRateZones: HeartRateZoneSetDto;
  cyclingFtpWatts: number | null;
  cyclingFtpMeasuredOn: string | null;
  cyclingFtpSourceStale: boolean | null;
  availableTrainingDays: string[];
  preferredLongTrainingDays: string[];
};

export type GarminAthleteBaselineSnapshot = {
  availability: Exclude<GarminAthleteBaselineAvailability, "failed">;
  source: GarminDataSource;
  fetchedAt: Date;
  values: GarminAthleteBaselineValues;
};

export type GarminAthleteBaselineDto = {
  availability: GarminAthleteBaselineAvailability;
  source: GarminDataSource | null;
  fetchedAt: string | null;
  lastAttemptAt: string | null;
  preservedPrevious: boolean;
  values: GarminAthleteBaselineValues;
  unsupported: {
    configuredMaxHeartRate: boolean;
    completeHeartRateZoneBoundaries: boolean;
    reason:
      "not_exposed_by_pinned_connector" | "derived_from_garmin_max_hr" | null;
  };
};

export type GarminBodyMetricsAvailability =
  "complete" | "partial" | "unavailable" | "failed";

export type GarminBodyMetricValues = {
  weightKg: number | null;
  heightCm: number | null;
};

export type GarminBodyWeightHistoryRow = {
  date: string;
  weightKg: number;
  source: GarminDataSource;
  fetchedAt: Date;
};

export type GarminBodyWeightHistorySource =
  "weigh_in" | "body_composition" | "mixed" | null;

export type GarminBodyWeightHistorySummary = {
  availability: "available" | "unavailable" | "failed";
  source: GarminBodyWeightHistorySource;
  rangeStart: string | null;
  rangeEnd: string | null;
  count: number;
};

export type GarminCurrentWeightSource = "profile" | "weigh_in" | null;

export type GarminWeighInAvailability =
  "available" | "unavailable" | "failed" | null;

export type GarminBodyMetricsSnapshot = {
  availability: Exclude<GarminBodyMetricsAvailability, "failed">;
  source: GarminDataSource;
  fetchedAt: Date;
  values: GarminBodyMetricValues;
  history: GarminBodyWeightHistorySummary;
  historyRows: GarminBodyWeightHistoryRow[];
  currentWeightSource: GarminCurrentWeightSource;
  weighInAvailability: GarminWeighInAvailability;
};

export type GarminBodyMetricsDto = {
  availability: GarminBodyMetricsAvailability;
  source: GarminDataSource | null;
  fetchedAt: string | null;
  lastAttemptAt: string | null;
  preservedPrevious: boolean;
  values: GarminBodyMetricValues;
  history: GarminBodyWeightHistorySummary;
  currentWeightSource: GarminCurrentWeightSource;
  weighInAvailability: GarminWeighInAvailability;
};

export type GarminOfficialArchiveTool =
  | "official_activity_list"
  | "official_daily_summary"
  | "official_sleep"
  | "official_hrv"
  | "official_body_battery"
  | "official_activity_fit";
