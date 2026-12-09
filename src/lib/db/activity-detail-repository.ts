import { getDatabase } from "./connection";
import type { NormalizedActivityHrZoneTime } from "../garmin/activity-hr-zone-time";
import type {
  ActivityDetailAttempt,
  ActivityDetailAttemptStatus,
  ActivityDetailAvailability,
  ActivityDetailCoverage,
  ActivityDetailStatus,
  NormalizedActivityDetail,
} from "../garmin/detail-types";
import { bool } from "./storage-rows";
import type { FitActivityExtras } from "../garmin/extra-types";
import { replaceTrimmedFitExtras } from "./extra-data-repository";

export function upsertActivityDetail(detail: NormalizedActivityDetail): void {
  const db = getDatabase();
  const upsertAvailability = db.prepare(`
    insert into activity_detail_availability (garmin_id, fetched_at, source, status, has_session, has_laps, has_streams, has_gps, has_elevation, has_heart_rate, has_grade, has_power, has_recovery, record_count, lap_count, unavailable_reason, session_json, derived_json)
    values (@garminId, @fetchedAt, @source, @status, @hasSession, @hasLaps, @hasStreams, @hasGps, @hasElevation, @hasHeartRate, @hasGrade, @hasPower, @hasRecovery, @recordCount, @lapCount, @unavailableReason, @sessionJson, @derivedJson)
    on conflict(garmin_id) do update set
      fetched_at=excluded.fetched_at,
      source=excluded.source,
      status=excluded.status,
      has_session=excluded.has_session,
      has_laps=excluded.has_laps,
      has_streams=excluded.has_streams,
      has_gps=excluded.has_gps,
      has_elevation=excluded.has_elevation,
      has_heart_rate=excluded.has_heart_rate,
      has_grade=excluded.has_grade,
      has_power=excluded.has_power,
      has_recovery=excluded.has_recovery,
      record_count=excluded.record_count,
      lap_count=excluded.lap_count,
      unavailable_reason=excluded.unavailable_reason,
      session_json=excluded.session_json,
      derived_json=excluded.derived_json
  `);
  const insertLap = db.prepare(`
    insert into activity_lap (garmin_id, lap_number, start_time, duration_sec, distance_meters, avg_speed_mps, avg_heart_rate, max_heart_rate, elevation_gain_meters, elevation_loss_meters, avg_power_watts, normalized_power_watts)
    values (@garminId, @lapNumber, @startTime, @durationSec, @distanceMeters, @avgSpeedMps, @avgHeartRate, @maxHeartRate, @elevationGainMeters, @elevationLossMeters, @avgPowerWatts, @normalizedPowerWatts)
  `);
  const insertPoint = db.prepare(`
    insert into activity_stream_point (garmin_id, elapsed_sec, timestamp, distance_meters, heart_rate, speed_mps, altitude_meters, grade_pct, lat, lon, cadence, power_watts, temperature_c)
    values (@garminId, @elapsedSec, @timestamp, @distanceMeters, @heartRate, @speedMps, @altitudeMeters, @gradePct, @lat, @lon, @cadence, @powerWatts, @temperatureC)
  `);
  db.transaction(() => {
    db.prepare("delete from activity_lap where garmin_id = ?").run(
      detail.garminId,
    );
    db.prepare("delete from activity_lap_hr_zone_time where garmin_id = ?").run(
      detail.garminId,
    );
    db.prepare(
      "delete from garmin_data_coverage where data_group = 'lap_hr_zones' and subject_type = 'activity' and subject_id = ?",
    ).run(detail.garminId);
    db.prepare("delete from activity_stream_point where garmin_id = ?").run(
      detail.garminId,
    );
    upsertAvailability.run({
      garminId: detail.garminId,
      fetchedAt: detail.fetchedAt.getTime(),
      source: detail.source,
      status: detail.status,
      hasSession: bool(detail.hasSession),
      hasLaps: bool(detail.hasLaps),
      hasStreams: bool(detail.hasStreams),
      hasGps: bool(detail.hasGps),
      hasElevation: bool(detail.hasElevation),
      hasHeartRate: bool(detail.hasHeartRate),
      hasGrade: bool(detail.hasGrade),
      hasPower: bool(detail.hasPower),
      hasRecovery: bool(detail.hasRecovery),
      recordCount: detail.recordCount,
      lapCount: detail.lapCount,
      unavailableReason: detail.unavailableReason,
      sessionJson: detail.session ? JSON.stringify(detail.session) : null,
      derivedJson: detail.derived ? JSON.stringify(detail.derived) : null,
    });
    for (const lap of detail.laps)
      insertLap.run({ garminId: detail.garminId, ...lap });
    for (const point of detail.stream)
      insertPoint.run({ garminId: detail.garminId, ...point });
  })();
}

export function upsertActivityHrZoneTime(
  detail: NormalizedActivityHrZoneTime,
): void {
  const db = getDatabase();
  const insert = db.prepare(`
    insert into activity_hr_zone_time (garmin_id, zone, fetched_at, source, status, seconds, source_lower_bpm, source_total_seconds)
    values (@garminId, @zone, @fetchedAt, @source, @status, @seconds, @sourceLowerBpm, @sourceTotalSeconds)
    on conflict(garmin_id, zone) do update set
      fetched_at=excluded.fetched_at,
      source=excluded.source,
      status=excluded.status,
      seconds=excluded.seconds,
      source_lower_bpm=excluded.source_lower_bpm,
      source_total_seconds=excluded.source_total_seconds
  `);
  db.transaction(() => {
    for (const bucket of detail.buckets) {
      insert.run({
        garminId: detail.garminId,
        zone: bucket.zone,
        fetchedAt: detail.fetchedAt.getTime(),
        source: detail.source,
        status: detail.status,
        seconds: bucket.seconds,
        sourceLowerBpm: bucket.sourceLowerBpm,
        sourceTotalSeconds: detail.sourceTotalSeconds,
      });
    }
  })();
}

export function replaceTrimmedActivityDetail(
  detail: NormalizedActivityDetail,
  extras: FitActivityExtras,
  zones: NormalizedActivityHrZoneTime | null,
): void {
  const db = getDatabase();
  db.transaction(() => {
    upsertActivityDetail(detail);
    replaceTrimmedFitExtras(detail.garminId, extras, db);
    db.prepare("delete from activity_hr_zone_time where garmin_id = ?").run(
      detail.garminId,
    );
    if (zones) upsertActivityHrZoneTime(zones);
  })();
}

export function recordActivityDetailAttempt(input: {
  garminId: string;
  force?: boolean;
  status: ActivityDetailAttemptStatus;
  detailStatus?: ActivityDetailStatus | null;
  retryable?: boolean;
  errorClass?: string | null;
  errorMessage?: string | null;
  preservedPrevious?: boolean;
}): void {
  getDatabase()
    .prepare(
      `insert into activity_detail_attempt (garmin_id, attempted_at, completed_at, force, status, detail_status, retryable, error_class, error_message, preserved_previous)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict(garmin_id) do update set
         attempted_at=excluded.attempted_at,
         completed_at=excluded.completed_at,
         force=excluded.force,
         status=excluded.status,
         detail_status=excluded.detail_status,
         retryable=excluded.retryable,
         error_class=excluded.error_class,
         error_message=excluded.error_message,
         preserved_previous=excluded.preserved_previous`,
    )
    .run(
      input.garminId,
      Date.now(),
      input.status === "running" ? null : Date.now(),
      bool(Boolean(input.force)),
      input.status,
      input.detailStatus ?? null,
      bool(Boolean(input.retryable)),
      input.errorClass ?? null,
      input.errorMessage?.slice(0, 1000) ?? null,
      bool(Boolean(input.preservedPrevious)),
    );
}

export function getActivityDetailAttempt(
  garminId: string,
): ActivityDetailAttempt | null {
  const row = getDatabase()
    .prepare(
      `select garmin_id as garminId, attempted_at as attemptedAt, completed_at as completedAt,
              force, status, detail_status as detailStatus, retryable, error_class as errorClass,
              error_message as errorMessage, preserved_previous as preservedPrevious
       from activity_detail_attempt where garmin_id = ?`,
    )
    .get(garminId) as
    | (Omit<
        ActivityDetailAttempt,
        | "attemptedAt"
        | "completedAt"
        | "force"
        | "retryable"
        | "preservedPrevious"
      > & {
        attemptedAt: number;
        completedAt: number | null;
        force: number;
        retryable: number;
        preservedPrevious: number;
      })
    | undefined;
  return row
    ? {
        ...row,
        attemptedAt: new Date(row.attemptedAt),
        completedAt: row.completedAt ? new Date(row.completedAt) : null,
        force: Boolean(row.force),
        retryable: Boolean(row.retryable),
        preservedPrevious: Boolean(row.preservedPrevious),
      }
    : null;
}

export function listActivityIdsNeedingDetail(limit?: number): string[] {
  const safeLimit =
    limit === undefined ? -1 : Math.min(Math.max(Math.trunc(limit), 1), 5000);
  const rows = getDatabase()
    .prepare(
      `select a.garmin_id as garminId
       from activity a
       left join activity_detail_availability d on d.garmin_id = a.garmin_id
       left join activity_detail_attempt t on t.garmin_id = a.garmin_id
       where d.status is null
          or d.status = 'not_requested'
          or (t.status = 'failed' and t.retryable = 1 and coalesce(d.status, '') not in ('available', 'partial', 'unsupported'))
       order by a.started_at asc
       limit ?`,
    )
    .all(safeLimit) as Array<{ garminId: string }>;
  return rows.map((row) => row.garminId);
}

export function activityDetailCoverage(): ActivityDetailCoverage {
  const row = getDatabase()
    .prepare(
      `select
         (select count(*) from activity) as total,
         (select count(*) from activity a left join activity_detail_availability d on d.garmin_id = a.garmin_id where d.status is null or d.status = 'not_requested') as pending,
         (select count(*) from activity_detail_availability where status = 'available') as available,
         (select count(*) from activity_detail_availability where status = 'partial') as partial,
         (select count(*) from activity_detail_availability where status = 'unsupported') as unsupported,
         (select count(*) from activity_detail_attempt where status = 'running') as inProgress,
         (select count(*) from activity_detail_attempt t left join activity_detail_availability d on d.garmin_id = t.garmin_id where t.status = 'failed' and t.retryable = 1 and coalesce(d.status, '') not in ('available', 'partial', 'unsupported')) as retryableFailures,
         (select count(*) from activity_detail_attempt where status = 'failed' and preserved_previous = 1) as preservedFailures`,
    )
    .get() as Omit<ActivityDetailCoverage, "terminal">;
  return {
    ...row,
    terminal: row.available + row.partial + row.unsupported,
  };
}

export function listActivityDetailAvailability(
  limit = 25,
): ActivityDetailAvailability[] {
  const rows = getDatabase()
    .prepare(
      `select garmin_id as garminId, fetched_at as fetchedAt, status, has_session as hasSession,
              has_laps as hasLaps, has_streams as hasStreams, has_gps as hasGps,
              has_elevation as hasElevation, has_heart_rate as hasHeartRate, has_grade as hasGrade,
              has_power as hasPower, has_recovery as hasRecovery, record_count as recordCount,
              lap_count as lapCount, unavailable_reason as unavailableReason
       from activity_detail_availability order by fetched_at desc limit ?`,
    )
    .all(limit) as Array<
    ActivityDetailAvailability & { fetchedAt: number | null }
  >;
  return rows.map((row) => ({
    ...row,
    fetchedAt: row.fetchedAt ? new Date(row.fetchedAt) : null,
    hasSession: Boolean(row.hasSession),
    hasLaps: Boolean(row.hasLaps),
    hasStreams: Boolean(row.hasStreams),
    hasGps: Boolean(row.hasGps),
    hasElevation: Boolean(row.hasElevation),
    hasHeartRate: Boolean(row.hasHeartRate),
    hasGrade: Boolean(row.hasGrade),
    hasPower: Boolean(row.hasPower),
    hasRecovery: Boolean(row.hasRecovery),
  }));
}
