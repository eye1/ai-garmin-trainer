import { buildDashboardDetail } from "../local-data/dashboard-policy";
import { LocalFailure, noteLocalFailure } from "../diagnostics/local-failure";
import { snowActivityEvidence } from "./snow-split-repository";
import {
  storedHeartRateZoneTime,
  streamHeartRateZoneTime,
} from "../local-data/heart-rate-policy";
import type {
  ActivityDashboardHeartRateZoneTime,
  ActivityDashboardDetail,
  ActivityAnalyticsDetail,
} from "../local-data/contracts";
import type { ActivityGroundingExtras } from "../local-data/grounding-contracts";
import {
  buildActivityDashboardCharts,
  buildActivityDashboardRoute,
} from "../analytics/activity-dashboard-calculations";
import type {
  ActivityDashboardChartRow,
  ActivityDashboardRoutePoint,
} from "../analytics/activity-dashboard-calculations";
import { getDatabase } from "./connection";
import type {
  ActivityDetailAvailability,
  ActivityDetailStatus,
  ActivityLapDetail,
  ActivityStreamPoint,
} from "../garmin/detail-types";
import { getActivityByGarminId } from "./activity-repository";
import { getGarminAthleteBaseline } from "./athlete-baseline-repository";
import { groundingCoverage, groundingCode } from "./storage-rows";

function parseJsonObject(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new LocalFailure(
        "stored_json_shape_invalid",
        "Expected a stored JSON object.",
      );
    return parsed as Record<string, unknown>;
  } catch (error) {
    noteLocalFailure("Decode Garmin baseline metadata", error);
    return null;
  }
}

function getStoredActivityHeartRateZoneTime(
  garminId: string,
  activityDurationSec: number | null,
): ActivityDashboardHeartRateZoneTime | null {
  const rows = getDatabase()
    .prepare(
      `select zone, seconds, source_lower_bpm as sourceLowerBpm, source_total_seconds as sourceTotalSeconds
       from activity_hr_zone_time where garmin_id = ? and status = 'available' order by zone`,
    )
    .all(garminId) as Array<{
    zone: 1 | 2 | 3 | 4 | 5;
    seconds: number;
    sourceLowerBpm: number | null;
    sourceTotalSeconds: number;
  }>;
  if (rows.length !== 5) return null;
  const baseline = getGarminAthleteBaseline().values.heartRateZones;
  return storedHeartRateZoneTime(rows, baseline, activityDurationSec);
}

function getActivityHeartRateZoneTime(
  garminId: string,
  activityDurationSec: number | null,
): ActivityDashboardHeartRateZoneTime {
  const stored = getStoredActivityHeartRateZoneTime(
    garminId,
    activityDurationSec,
  );
  if (stored) return stored;

  const baseline = getGarminAthleteBaseline().values.heartRateZones;
  if (baseline.status === "unavailable" || baseline.boundaries.length !== 5) {
    return streamHeartRateZoneTime([], baseline, activityDurationSec);
  }
  const stream = getDatabase()
    .prepare(
      `select elapsed_sec as elapsedSec, heart_rate as heartRate
       from activity_stream_point where garmin_id = ? order by elapsed_sec`,
    )
    .all(garminId) as Array<{ elapsedSec: number; heartRate: number | null }>;
  return streamHeartRateZoneTime(stream, baseline, activityDurationSec);
}

/** @public Runtime capability passed by namespace through local-data/composition to
 * createLocalData/createLocalDataDeletion; Knip cannot follow that property use. */
export function getActivityDetailForAnalytics(
  garminId: string,
): ActivityAnalyticsDetail {
  const db = getDatabase();
  const activity = getActivityByGarminId(garminId);
  const availabilityRow = db
    .prepare(
      `select garmin_id as garminId, fetched_at as fetchedAt, status, has_session as hasSession,
              has_laps as hasLaps, has_streams as hasStreams, has_gps as hasGps,
              has_elevation as hasElevation, has_heart_rate as hasHeartRate, has_grade as hasGrade,
              has_power as hasPower, has_recovery as hasRecovery, record_count as recordCount,
              lap_count as lapCount, unavailable_reason as unavailableReason, session_json as sessionJson,
              derived_json as derivedJson
       from activity_detail_availability where garmin_id = ?`,
    )
    .get(garminId) as
    | (ActivityDetailAvailability & {
        fetchedAt: number | null;
        sessionJson: string | null;
        derivedJson: string | null;
      })
    | undefined;
  const laps = db
    .prepare(
      `select lap_number as lapNumber, start_time as startTime, duration_sec as durationSec,
              distance_meters as distanceMeters, avg_speed_mps as avgSpeedMps,
              avg_heart_rate as avgHeartRate, max_heart_rate as maxHeartRate,
              elevation_gain_meters as elevationGainMeters, elevation_loss_meters as elevationLossMeters,
              avg_power_watts as avgPowerWatts, normalized_power_watts as normalizedPowerWatts
       from activity_lap where garmin_id = ? order by lap_number`,
    )
    .all(garminId) as ActivityLapDetail[];
  const stream = db
    .prepare(
      `select timestamp, elapsed_sec as elapsedSec, distance_meters as distanceMeters,
              heart_rate as heartRate, speed_mps as speedMps, altitude_meters as altitudeMeters,
              grade_pct as gradePct, lat, lon, cadence, power_watts as powerWatts,
              temperature_c as temperatureC
       from activity_stream_point where garmin_id = ? order by elapsed_sec`,
    )
    .all(garminId) as ActivityStreamPoint[];
  return {
    activity,
    availability: availabilityRow
      ? {
          ...availabilityRow,
          fetchedAt: availabilityRow.fetchedAt
            ? new Date(availabilityRow.fetchedAt)
            : null,
          hasSession: Boolean(availabilityRow.hasSession),
          hasLaps: Boolean(availabilityRow.hasLaps),
          hasStreams: Boolean(availabilityRow.hasStreams),
          hasGps: Boolean(availabilityRow.hasGps),
          hasElevation: Boolean(availabilityRow.hasElevation),
          hasHeartRate: Boolean(availabilityRow.hasHeartRate),
          hasGrade: Boolean(availabilityRow.hasGrade),
          hasPower: Boolean(availabilityRow.hasPower),
          hasRecovery: Boolean(availabilityRow.hasRecovery),
        }
      : null,
    snowEvidence: snowActivityEvidence(db, garminId),
    session: parseJsonObject(availabilityRow?.sessionJson ?? null),
    derived: parseJsonObject(availabilityRow?.derivedJson ?? null),
    laps,
    stream,
  };
}

export function getActivityTerrainInput(garminId: string) {
  const activity = getActivityByGarminId(garminId);
  const points =
    activity &&
    ["hike", "hiking", "walk", "walking"].includes(activity.sport.toLowerCase())
      ? (getDatabase()
          .prepare(
            `select timestamp, elapsed_sec as elapsedSec,
        distance_meters as distanceMeters, altitude_meters as altitudeMeters, heart_rate as heartRate
        from activity_stream_point where garmin_id = ? order by elapsed_sec limit 100001`,
          )
          .all(
            garminId,
          ) as import("../analytics/terrain-sections").TerrainPoint[])
      : [];
  return { sport: activity?.sport ?? null, points };
}

export function getActivityGroundingExtras(
  garminId: string,
): ActivityGroundingExtras {
  const db = getDatabase();
  const metrics = db
    .prepare(
      `select body_battery_delta as bodyBatteryDelta,
    avg_run_cadence_spm as avgRunCadenceSpm, max_run_cadence_spm as maxRunCadenceSpm,
    avg_double_cadence_spm as avgDoubleCadenceSpm, max_double_cadence_spm as maxDoubleCadenceSpm,
    avg_fractional_cadence_spm as avgFractionalCadenceSpm, max_fractional_cadence_spm as maxFractionalCadenceSpm,
    avg_stride_length_cm as avgStrideLengthCm,
    fit_avg_cadence_cpm as avgCadenceCpm, fit_max_cadence_cpm as maxCadenceCpm,
    fit_total_cycles as totalCycles, fit_avg_step_length_m as avgStepLengthM
    from activity_extra_metrics where garmin_id = ?`,
    )
    .get(garminId) as
    | (ActivityGroundingExtras["activityList"] &
        ActivityGroundingExtras["fitSession"] & {
          bodyBatteryDelta: number | null;
        })
    | undefined;
  const lapCount = db
    .prepare("select count(*) as n from activity_lap where garmin_id = ?")
    .get(garminId) as { n: number };
  const lapRows = db
    .prepare(
      `select lap_number as lapNumber,
    fit_avg_cadence_cpm as avgCadenceCpm, fit_max_cadence_cpm as maxCadenceCpm,
    fit_total_cycles as totalCycles, fit_avg_step_length_m as avgStepLengthM
    from activity_lap where garmin_id = ? order by lap_number limit 20`,
    )
    .all(garminId) as Array<
    ActivityGroundingExtras["fitSession"] & { lapNumber: number }
  >;
  const countBuckets = db.prepare(
    "select count(*) as n from activity_lap_hr_zone_time where garmin_id = ? and lap_number = ?",
  );
  const readBuckets =
    db.prepare(`select bucket, zone, bucket_kind as kind, seconds, lower_bpm as lowerBpm, upper_bpm as upperBpm,
    calc_method as calcMethod, source_max_heart_rate as sourceMaxHeartRate, source_resting_heart_rate as sourceRestingHeartRate
    from activity_lap_hr_zone_time where garmin_id = ? and lap_number = ? order by bucket limit 8`);
  const splitCount = db
    .prepare(
      "select count(*) as n from activity_split_summary where garmin_id = ?",
    )
    .get(garminId) as { n: number };
  const splits = db
    .prepare(
      `select split_type as splitType, split_count as count,
    duration_sec as durationSec, distance_meters as distanceMeters, avg_speed_mps as avgSpeedMps, max_speed_mps as maxSpeedMps,
    total_ascent_meters as totalAscentMeters, elevation_loss_meters as elevationLossMeters,
    avg_elevation_gain_meters as avgElevationGainMeters, max_elevation_gain_meters as maxElevationGainMeters,
    max_distance_meters as maxDistanceMeters, num_falls as numFalls, num_climb_sends as numClimbSends
    from activity_split_summary where garmin_id = ? and split_type in ('SKI_RUN_SPLIT','SKI_LIFT_SPLIT','ASCENT_SPLIT','DESCENT_SPLIT','TRANSITION') order by split_type limit 5`,
    )
    .all(garminId) as ActivityGroundingExtras["snowboard"]["rows"];
  return {
    bodyBatteryDelta: metrics?.bodyBatteryDelta ?? null,
    activityList: {
      avgRunCadenceSpm: metrics?.avgRunCadenceSpm ?? null,
      maxRunCadenceSpm: metrics?.maxRunCadenceSpm ?? null,
      avgDoubleCadenceSpm: metrics?.avgDoubleCadenceSpm ?? null,
      maxDoubleCadenceSpm: metrics?.maxDoubleCadenceSpm ?? null,
      avgFractionalCadenceSpm: metrics?.avgFractionalCadenceSpm ?? null,
      maxFractionalCadenceSpm: metrics?.maxFractionalCadenceSpm ?? null,
      avgStrideLengthCm: metrics?.avgStrideLengthCm ?? null,
    },
    fitSession: {
      avgCadenceCpm: metrics?.avgCadenceCpm ?? null,
      maxCadenceCpm: metrics?.maxCadenceCpm ?? null,
      totalCycles: metrics?.totalCycles ?? null,
      avgStepLengthM: metrics?.avgStepLengthM ?? null,
    },
    coverage: {
      activity_body_battery: groundingCoverage(
        "activity",
        garminId,
        "activity_body_battery",
      ),
      running_dynamics: groundingCoverage(
        "activity",
        garminId,
        "running_dynamics",
      ),
      snowboard_splits: groundingCoverage(
        "activity",
        garminId,
        "snowboard_splits",
      ),
      lap_hr_zones: groundingCoverage("activity", garminId, "lap_hr_zones"),
    },
    snowboard: { sourceTypeCount: splitCount.n, rows: splits },
    laps: {
      sourceLapCount: lapCount.n,
      rows: lapRows.map((lap) => {
        const count = countBuckets.get(garminId, lap.lapNumber) as {
          n: number;
        };
        const buckets = readBuckets.all(
          garminId,
          lap.lapNumber,
        ) as ActivityGroundingExtras["laps"]["rows"][number]["buckets"];
        return {
          ...lap,
          sourceBucketCount: count.n,
          buckets: buckets.map((bucket) => ({
            ...bucket,
            calcMethod: groundingCode(bucket.calcMethod),
          })),
        };
      }),
    },
  };
}

export function getActivityDashboardDetail(
  garminId: string,
): ActivityDashboardDetail | null {
  const db = getDatabase();
  const activity = getActivityByGarminId(garminId);
  if (!activity) return null;
  const availability = db
    .prepare(
      `select status, has_laps as hasLaps, has_elevation as hasElevation,
              has_heart_rate as hasHeartRate, record_count as recordCount,
              lap_count as lapCount, unavailable_reason as unavailableReason
       from activity_detail_availability where garmin_id = ?`,
    )
    .get(garminId) as
    | {
        status: ActivityDetailStatus;
        hasLaps: number;
        hasElevation: number;
        hasHeartRate: number;
        recordCount: number;
        lapCount: number;
        unavailableReason: string | null;
      }
    | undefined;
  const chartRows = db
    .prepare(
      `select elapsed_sec as elapsedSec, timestamp, distance_meters as distanceMeters,
              heart_rate as heartRate, altitude_meters as altitudeMeters,
              grade_pct as gradePct
       from activity_stream_point
       where garmin_id = ? and (heart_rate is not null or altitude_meters is not null or distance_meters is not null)
       order by elapsed_sec`,
    )
    .all(garminId) as ActivityDashboardChartRow[];
  const charts = buildActivityDashboardCharts(chartRows, activity.durationSec);
  const routeRows = db
    .prepare(
      `select elapsed_sec as elapsedSec, lat, lon,
              altitude_meters as altitudeMeters, grade_pct as gradePct
       from activity_stream_point
       where garmin_id = ? and lat is not null and lon is not null
       order by elapsed_sec`,
    )
    .all(garminId) as ActivityDashboardRoutePoint[];
  const route = buildActivityDashboardRoute(routeRows);
  const laps = db
    .prepare(
      `select lap_number as lapNumber, start_time as startTime, duration_sec as durationSec,
              distance_meters as distanceMeters, avg_speed_mps as avgSpeedMps,
              avg_heart_rate as avgHeartRate, max_heart_rate as maxHeartRate,
              elevation_gain_meters as elevationGainMeters, elevation_loss_meters as elevationLossMeters,
              avg_power_watts as avgPowerWatts, normalized_power_watts as normalizedPowerWatts
       from activity_lap where garmin_id = ? order by lap_number limit 100`,
    )
    .all(garminId) as ActivityLapDetail[];
  return {
    ...buildDashboardDetail(
      activity,
      availability,
      charts,
      route,
      laps,
      getActivityHeartRateZoneTime(garminId, activity.durationSec),
    ),
    snowEvidence: snowActivityEvidence(db, garminId, {
      splitHeartRate: true,
    }),
  };
}
