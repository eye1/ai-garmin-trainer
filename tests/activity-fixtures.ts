import type { ActivityDashboardPayload } from "../src/app/dashboard/contracts";
import type {
  ActivitySupplement,
  SupplementCoverage,
} from "../src/lib/local-data/supplement-contracts";

const unknown: SupplementCoverage = { status: "not_imported", reason: null };

export function supplement(
  overrides: Partial<ActivitySupplement> = {},
): ActivitySupplement {
  return {
    bodyBatteryDelta: null,
    listCadence: { avgSpm: null, maxSpm: null, strideLengthCm: null },
    fitCadence: { avgCpm: null, stepLengthM: null },
    lapZones: [],
    snowTotals: [],
    snowRuns: { total: 0, returned: 0, truncated: false, entries: [] },
    coverage: {
      activity_body_battery: unknown,
      running_dynamics: unknown,
      lap_hr_zones: unknown,
      snowboard_splits: unknown,
      snow_run_lift_splits: unknown,
    },
    ...overrides,
  };
}

export const emptyLap: ActivityDashboardPayload["laps"][number] = {
  lapNumber: 1,
  durationSec: null,
  distanceMeters: null,
  avgSpeedMps: null,
  avgHeartRate: null,
  maxHeartRate: null,
  elevationGainMeters: null,
  elevationLossMeters: null,
  avgPowerWatts: null,
  normalizedPowerWatts: null,
};

export function sparseStrength(): ActivityDashboardPayload {
  return {
    activity: {
      garminId: "strength-205",
      name: null,
      label: "Strength session",
      sport: "strength_training",
      date: "2026-10-13",
      startedAt: "2026-10-13T07:00:00Z",
      detailStatus: null,
      durationSec: null,
      distanceMeters: 0,
      elevationGainMeters: null,
      elevationLossMeters: null,
      calories: null,
      avgHeartRate: null,
      maxHeartRate: null,
      steps: null,
      trainingEffect: null,
      anaerobicTrainingEffect: null,
      trainingEffectLabel: null,
      trainingLoad: null,
      moderateIntensityMinutes: null,
      vigorousIntensityMinutes: null,
      totalIntensityMinutes: 99,
    },
    detail: {
      status: "available",
      hasHeartRate: false,
      hasElevation: false,
      hasLaps: false,
      recordCount: 0,
      lapCount: 0,
    },
    charts: {
      downsampled: false,
      sourcePointCount: 0,
      pointCount: 0,
      maxPoints: 400,
      domainStartSec: 0,
      domainEndSec: 60,
      timeScaleStatus: "elapsed",
      timeScaleMessage: null,
      points: [],
      speed: {
        status: "missing_speed",
        sourcePointCount: 0,
        pointCount: 0,
        message: "Speed unavailable",
      },
    },
    route: {
      status: "missing_gps",
      sourcePointCount: 0,
      pointCount: 0,
      maxPoints: 400,
      simplified: false,
      bounds: null,
      points: [],
      message: "Route unavailable",
    },
    heartRateZones: {
      status: "missing_zones",
      timeSource: null,
      zoneSource: null,
      zoneStatus: "unavailable",
      formula: null,
      classifiedSeconds: 0,
      unclassifiedSeconds: 0,
      noHeartRateSeconds: 0,
      activityDurationSec: null,
      sourceTotalSeconds: null,
      message: "Zones unavailable",
      buckets: [],
    },
    laps: [],
  };
}
