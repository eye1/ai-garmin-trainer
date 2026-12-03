import { interpretEffortCoverage } from "../local-data/coverage-policy";
import { boundedInteger } from "../local-data/activity-policy";
import type {
  ActivityDashboardListPage,
  ActivityEffortCoverage,
} from "../local-data/contracts";
import { getDatabase } from "./connection";
import type { NormalizedActivity } from "../garmin/types";
import type { ActivityDetailStatus } from "../garmin/detail-types";

export function upsertActivities(activities: NormalizedActivity[]): number {
  const db = getDatabase();
  const insert = db.prepare(`
    insert into activity (id, garmin_id, name, sport, started_at, duration_sec, distance_meters, calories, avg_heart_rate, max_heart_rate, steps, elevation_gain_meters, elevation_loss_meters, training_effect, anaerobic_training_effect, training_effect_label, training_load, moderate_intensity_minutes, vigorous_intensity_minutes, total_intensity_minutes, source_updated_at)
    values (@id, @garminId, @name, @sport, @startedAt, @durationSec, @distanceMeters, @calories, @avgHeartRate, @maxHeartRate, @steps, @elevationGainMeters, @elevationLossMeters, @trainingEffect, @anaerobicTrainingEffect, @trainingEffectLabel, @trainingLoad, @moderateIntensityMinutes, @vigorousIntensityMinutes, @totalIntensityMinutes, @sourceUpdatedAt)
    on conflict(garmin_id) do update set
      name=excluded.name,
      sport=excluded.sport,
      started_at=excluded.started_at,
      duration_sec=excluded.duration_sec,
      distance_meters=excluded.distance_meters,
      calories=excluded.calories,
      avg_heart_rate=excluded.avg_heart_rate,
      max_heart_rate=excluded.max_heart_rate,
      steps=excluded.steps,
      elevation_gain_meters=excluded.elevation_gain_meters,
      elevation_loss_meters=excluded.elevation_loss_meters,
      training_effect=coalesce(excluded.training_effect, activity.training_effect),
      anaerobic_training_effect=coalesce(excluded.anaerobic_training_effect, activity.anaerobic_training_effect),
      training_effect_label=coalesce(excluded.training_effect_label, activity.training_effect_label),
      training_load=coalesce(excluded.training_load, activity.training_load),
      moderate_intensity_minutes=coalesce(excluded.moderate_intensity_minutes, activity.moderate_intensity_minutes),
      vigorous_intensity_minutes=coalesce(excluded.vigorous_intensity_minutes, activity.vigorous_intensity_minutes),
      total_intensity_minutes=coalesce(excluded.total_intensity_minutes, activity.total_intensity_minutes),
      source_updated_at=excluded.source_updated_at
  `);
  const now = Date.now();
  const run = db.transaction((items: NormalizedActivity[]) => {
    for (const activity of items) {
      insert.run({
        id: `garmin-${activity.garminId}`,
        garminId: activity.garminId,
        name: activity.name,
        sport: activity.sport,
        startedAt: activity.startedAt.getTime(),
        durationSec: activity.durationSec,
        distanceMeters: activity.distanceMeters,
        calories: activity.calories,
        avgHeartRate: activity.avgHeartRate,
        maxHeartRate: activity.maxHeartRate,
        steps: activity.steps,
        elevationGainMeters: activity.elevationGainMeters,
        elevationLossMeters: activity.elevationLossMeters,
        trainingEffect: activity.trainingEffect ?? null,
        anaerobicTrainingEffect: activity.anaerobicTrainingEffect ?? null,
        trainingEffectLabel: activity.trainingEffectLabel ?? null,
        trainingLoad: activity.trainingLoad ?? null,
        moderateIntensityMinutes: activity.moderateIntensityMinutes ?? null,
        vigorousIntensityMinutes: activity.vigorousIntensityMinutes ?? null,
        totalIntensityMinutes: activity.totalIntensityMinutes ?? null,
        sourceUpdatedAt: now,
      });
    }
  });
  run(activities);
  return activities.length;
}

type ActivityRow = {
  garminId: string;
  name: string | null;
  sport: string;
  startedAt: number;
  durationSec: number | null;
  distanceMeters: number | null;
  calories: number | null;
  avgHeartRate: number | null;
  maxHeartRate: number | null;
  steps: number | null;
  elevationGainMeters: number | null;
  elevationLossMeters: number | null;
  trainingEffect: number | null;
  anaerobicTrainingEffect: number | null;
  trainingEffectLabel: string | null;
  trainingLoad: number | null;
  moderateIntensityMinutes: number | null;
  vigorousIntensityMinutes: number | null;
  totalIntensityMinutes: number | null;
};

const activitySelectColumns = `garmin_id as garminId, name, sport, started_at as startedAt, duration_sec as durationSec,
              distance_meters as distanceMeters, calories, avg_heart_rate as avgHeartRate,
              max_heart_rate as maxHeartRate, steps, elevation_gain_meters as elevationGainMeters,
              elevation_loss_meters as elevationLossMeters, training_effect as trainingEffect,
              anaerobic_training_effect as anaerobicTrainingEffect, training_effect_label as trainingEffectLabel,
              training_load as trainingLoad, moderate_intensity_minutes as moderateIntensityMinutes,
              vigorous_intensity_minutes as vigorousIntensityMinutes, total_intensity_minutes as totalIntensityMinutes`;

function normalizeActivityRow<T extends ActivityRow>(
  row: T,
): Omit<T, "startedAt"> & {
  startedAt: Date;
} {
  return { ...row, startedAt: new Date(row.startedAt) };
}

/** @public Runtime capability passed by namespace through local-data/composition to
 * createLocalData/createLocalDataDeletion; Knip cannot follow that property use. */
export function listRecentActivities(limit = 12): NormalizedActivity[] {
  const rows = getDatabase()
    .prepare(
      `select ${activitySelectColumns}
       from activity order by started_at desc limit ?`,
    )
    .all(limit) as ActivityRow[];
  return rows.map((row) => normalizeActivityRow(row));
}

export function listActivityIdsNeedingEffortBackfill(limit = 50): string[] {
  const safeLimit = boundedInteger(limit, 50, 1, 1000);
  const rows = getDatabase()
    .prepare(
      `select garmin_id as garminId
       from activity
       where training_effect is null
         and anaerobic_training_effect is null
         and training_effect_label is null
         and training_load is null
         and moderate_intensity_minutes is null
         and vigorous_intensity_minutes is null
         and total_intensity_minutes is null
       order by started_at desc
       limit ?`,
    )
    .all(safeLimit) as Array<{ garminId: string }>;
  return rows.map((row) => row.garminId);
}

export function activityEffortCoverage(): ActivityEffortCoverage {
  const row = getDatabase()
    .prepare(
      `select count(*) as total,
              sum(case when training_effect is not null
                         or anaerobic_training_effect is not null
                         or training_effect_label is not null
                         or training_load is not null
                         or moderate_intensity_minutes is not null
                         or vigorous_intensity_minutes is not null
                         or total_intensity_minutes is not null then 1 else 0 end) as withAnyEffortField,
              sum(case when moderate_intensity_minutes is not null
                         or vigorous_intensity_minutes is not null
                         or total_intensity_minutes is not null then 1 else 0 end) as withIntensityMinutes,
              sum(case when training_load is not null then 1 else 0 end) as withTrainingLoad,
              sum(case when anaerobic_training_effect is not null then 1 else 0 end) as withAnaerobicTrainingEffect,
              sum(case when training_effect is null
                         and anaerobic_training_effect is null
                         and training_effect_label is null
                         and training_load is null
                         and moderate_intensity_minutes is null
                         and vigorous_intensity_minutes is null
                         and total_intensity_minutes is null then 1 else 0 end) as needingBackfill
       from activity`,
    )
    .get() as Record<keyof ActivityEffortCoverage, number | null>;
  return interpretEffortCoverage(row);
}

/** @public Runtime capability passed by namespace through local-data/composition to
 * createLocalData/createLocalDataDeletion; Knip cannot follow that property use. */
export function listActivitiesForDashboard(
  options: {
    query?: string | null;
    limit?: number;
    offset?: number;
  } = {},
): ActivityDashboardListPage {
  const safeLimit = boundedInteger(options.limit ?? 100, 100, 1, 100);
  const safeOffset = boundedInteger(options.offset ?? 0, 0, 0, 100000);
  const query = (options.query ?? "").trim().toLocaleLowerCase();
  const db = getDatabase();
  const likeQuery = `%${query}%`;
  const where = query
    ? `where lower(coalesce(a.name, '')) like ?
        or lower(a.sport) like ?
        or lower(a.garmin_id) like ?
        or date(a.started_at / 1000, 'unixepoch') like ?`
    : "";
  const params = query ? [likeQuery, likeQuery, likeQuery, likeQuery] : [];
  const total = db
    .prepare(`select count(*) as count from activity a ${where}`)
    .get(...params) as { count: number };
  const rows = db
    .prepare(
      `select a.${activitySelectColumns.replaceAll(", ", ", a.")}, d.status as detailStatus,
              s.run_distance as snowRunDistanceMeters
       from activity a
       left join activity_detail_availability d on d.garmin_id = a.garmin_id
       left join (select garmin_id as run_garmin_id, distance_meters as run_distance
                  from activity_split_summary where split_type = 'SKI_RUN_SPLIT') s
         on s.run_garmin_id = a.garmin_id
       ${where}
       order by a.started_at desc
       limit ? offset ?`,
    )
    .all(...params, safeLimit, safeOffset) as Array<
    ActivityRow & {
      detailStatus: ActivityDetailStatus | null;
      snowRunDistanceMeters: number | null;
    }
  >;
  const nextOffset =
    safeOffset + rows.length < total.count ? safeOffset + rows.length : null;
  return {
    activities: rows.map((row) => ({
      ...normalizeActivityRow(row),
      snowRunDistanceMeters:
        typeof row.snowRunDistanceMeters === "number" &&
        Number.isFinite(row.snowRunDistanceMeters) &&
        row.snowRunDistanceMeters >= 0
          ? row.snowRunDistanceMeters
          : null,
    })),
    nextOffset,
    totalApprox: total.count,
    limit: safeLimit,
    offset: safeOffset,
  };
}

/** @public Runtime capability passed by namespace through local-data/composition to
 * createLocalData/createLocalDataDeletion; Knip cannot follow that property use. */
export function getActivityByGarminId(
  garminId: string,
): NormalizedActivity | null {
  const row = getDatabase()
    .prepare(
      `select ${activitySelectColumns}
       from activity where garmin_id = ?`,
    )
    .get(garminId) as
    (Omit<NormalizedActivity, "startedAt"> & { startedAt: number }) | undefined;
  return row ? { ...row, startedAt: new Date(row.startedAt) } : null;
}

/** @public Runtime capability passed by namespace through local-data/composition to
 * createLocalData/createLocalDataDeletion; Knip cannot follow that property use. */
export function listActivitiesForComparison(
  limit?: number,
): NormalizedActivity[] {
  const query = `select ${activitySelectColumns}
       from activity order by started_at desc${limit ? " limit ?" : ""}`;
  const statement = getDatabase().prepare(query);
  const rows = (limit ? statement.all(limit) : statement.all()) as Array<{
    garminId: string;
    name: string | null;
    sport: string;
    startedAt: number;
    durationSec: number | null;
    distanceMeters: number | null;
    calories: number | null;
    avgHeartRate: number | null;
    maxHeartRate: number | null;
    steps: number | null;
    elevationGainMeters: number | null;
    elevationLossMeters: number | null;
    trainingEffect: number | null;
    anaerobicTrainingEffect: number | null;
    trainingEffectLabel: string | null;
    trainingLoad: number | null;
    moderateIntensityMinutes: number | null;
    vigorousIntensityMinutes: number | null;
    totalIntensityMinutes: number | null;
  }>;
  return rows.map((row) => ({ ...row, startedAt: new Date(row.startedAt) }));
}
