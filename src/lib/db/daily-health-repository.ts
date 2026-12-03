import { interpretHealthCoverage } from "../local-data/coverage-policy";
import {
  dailyHealthMetricFields,
  mergeDailyHealth,
  dailyHealthTrailingCriteria,
  dailyHealthRefreshCutoff,
  shiftIsoDate,
} from "../local-data/health-policy";
import type {
  RecoveryPreview,
  TrainerRecoveryDay,
} from "../local-data/grounding-contracts";
import { getDatabase } from "./connection";
import type { NormalizedDailyHealth } from "../garmin/types";
import { dailyHealthAvailability } from "../garmin/normalize";
import type { HealthCoverage } from "../garmin/import-contracts";
import { groundingCode, groundingCoverage } from "./storage-rows";

export function listStoredDailyHealthDates(): string[] {
  return (
    getDatabase()
      .prepare("select date from daily_health order by date")
      .all() as { date: string }[]
  ).map((row) => row.date);
}

export function upsertDailyHealth(days: NormalizedDailyHealth[]): number {
  const db = getDatabase();
  const byDate = db.prepare(`
    select date, sleep_minutes as sleepMinutes, sleep_score as sleepScore,
           sleep_deep_minutes as sleepDeepMinutes,
           sleep_light_minutes as sleepLightMinutes,
           sleep_rem_minutes as sleepRemMinutes,
           sleep_awake_minutes as sleepAwakeMinutes,
           sleep_nap_minutes as sleepNapMinutes,
           resting_heart_rate as restingHeartRate,
           hrv_status as hrvStatus, hrv_ms as hrvMs, stress_avg as stressAvg,
           steps, calories, active_calories as activeCalories,
           resting_calories as restingCalories, total_calories as totalCalories,
           intensity_minutes as intensityMinutes, body_battery_avg as bodyBatteryAvg,
           body_battery_morning as bodyBatteryMorning,
           body_battery_evening as bodyBatteryEvening, availability
    from daily_health where date = ?
  `);
  const insert = db.prepare(`
    insert into daily_health (date, sleep_minutes, sleep_score, sleep_deep_minutes, sleep_light_minutes, sleep_rem_minutes, sleep_awake_minutes, sleep_nap_minutes, resting_heart_rate, hrv_status, hrv_ms, stress_avg, steps, calories, active_calories, resting_calories, total_calories, intensity_minutes, body_battery_avg, body_battery_morning, body_battery_evening, availability)
    values (@date, @sleepMinutes, @sleepScore, @sleepDeepMinutes, @sleepLightMinutes, @sleepRemMinutes, @sleepAwakeMinutes, @sleepNapMinutes, @restingHeartRate, @hrvStatus, @hrvMs, @stressAvg, @steps, @calories, @activeCalories, @restingCalories, @totalCalories, @intensityMinutes, @bodyBatteryAvg, @bodyBatteryMorning, @bodyBatteryEvening, @availability)
    on conflict(date) do update set
      sleep_minutes=excluded.sleep_minutes,
      sleep_score=excluded.sleep_score,
      sleep_deep_minutes=excluded.sleep_deep_minutes,
      sleep_light_minutes=excluded.sleep_light_minutes,
      sleep_rem_minutes=excluded.sleep_rem_minutes,
      sleep_awake_minutes=excluded.sleep_awake_minutes,
      sleep_nap_minutes=excluded.sleep_nap_minutes,
      resting_heart_rate=excluded.resting_heart_rate,
      hrv_status=excluded.hrv_status,
      hrv_ms=excluded.hrv_ms,
      stress_avg=excluded.stress_avg,
      steps=excluded.steps,
      calories=excluded.calories,
      active_calories=excluded.active_calories,
      resting_calories=excluded.resting_calories,
      total_calories=excluded.total_calories,
      intensity_minutes=excluded.intensity_minutes,
      body_battery_avg=excluded.body_battery_avg,
      body_battery_morning=excluded.body_battery_morning,
      body_battery_evening=excluded.body_battery_evening,
      availability=excluded.availability
  `);
  const run = db.transaction((items: NormalizedDailyHealth[]) => {
    for (const day of items) {
      const previous = byDate.get(day.date) as
        NormalizedDailyHealth | undefined;
      const merged = previous
        ? mergeDailyHealth(previous, day)
        : {
            ...day,
            availability: dailyHealthAvailability(dailyHealthMetricFields(day)),
          };
      insert.run(merged);
    }
  });
  run(days);
  return days.length;
}

export function listDailyHealthMissingGapDates(input: {
  startDate: string;
  endDate: string;
  limit?: number;
}): string[] {
  const safeLimit = Math.min(
    Math.max(Math.trunc(input.limit ?? 1000), 1),
    1000,
  );
  if (input.startDate > input.endDate) return [];
  const rows = getDatabase()
    .prepare(
      `with recursive candidate_dates(date) as (
         select ?
         union all
         select date(candidate_dates.date, '+1 day')
         from candidate_dates
         where candidate_dates.date < ?
       )
       select candidate_dates.date as date
       from candidate_dates
       left join daily_health on daily_health.date = candidate_dates.date
       where daily_health.date is null
       order by candidate_dates.date asc
       limit ?`,
    )
    .all(input.startDate, input.endDate, safeLimit) as Array<{ date: string }>;
  return rows.map((row) => row.date);
}

export function listDailyHealthRepairCandidateDates(input: {
  startDate: string;
  endDate: string;
  limit?: number;
}): string[] {
  const safeLimit = Math.min(Math.max(Math.trunc(input.limit ?? 500), 1), 1000);
  const rows = getDatabase()
    .prepare(
      `select daily_health.date as date
       from daily_health
       where daily_health.availability = 'missing'
         and daily_health.date between ? and ?
         and (
           not exists (
             select 1 from garmin_raw_payload
             where subject_type = 'daily_health'
               and source_tool in ('get_stats', 'official_daily_summary')
               and subject_id = daily_health.date || ':stats'
           )
           or not exists (
             select 1 from garmin_raw_payload
             where subject_type = 'daily_health'
               and source_tool in ('get_sleep_summary', 'official_sleep')
               and subject_id = daily_health.date || ':sleep'
           )
         )
       order by daily_health.date asc
       limit ?`,
    )
    .all(input.startDate, input.endDate, safeLimit) as Array<{ date: string }>;
  return rows.map((row) => row.date);
}

export function listDailyHealthIntensityRepairCandidateDates(input: {
  startDate: string;
  endDate: string;
  limit?: number;
}): string[] {
  const safeLimit = Math.min(
    Math.max(Math.trunc(input.limit ?? 1000), 1),
    1000,
  );
  const rows = getDatabase()
    .prepare(
      `select daily_health.date as date
       from daily_health
       where daily_health.intensity_minutes is null
         and daily_health.date between ? and ?
         and (
           daily_health.steps is not null
           or coalesce(daily_health.total_calories, daily_health.calories) is not null
           or daily_health.active_calories is not null
           or daily_health.resting_calories is not null
         )
         and not exists (
           select 1 from garmin_raw_payload
           where subject_type = 'daily_health'
             and source_tool in ('get_stats', 'official_daily_summary')
             and subject_id = daily_health.date || ':stats'
         )
       order by daily_health.date asc
       limit ?`,
    )
    .all(input.startDate, input.endDate, safeLimit) as Array<{ date: string }>;
  return rows.map((row) => row.date);
}

export function listDailyHealthTrailingCandidateDates(input: {
  startDate: string;
  endDate: string;
  mutableTrailingDays?: number;
  limit?: number;
}): string[] {
  const { safeLimit, startDate } = dailyHealthTrailingCriteria(input);
  if (startDate > input.endDate) return [];
  const rows = getDatabase()
    .prepare(
      `with recursive candidate_dates(date) as (
         select ?
         union all
         select date(candidate_dates.date, '+1 day')
         from candidate_dates
         where candidate_dates.date < ?
       )
       select candidate_dates.date as date
       from candidate_dates
       left join daily_health on daily_health.date = candidate_dates.date
       where daily_health.date is null
          or daily_health.availability <> 'complete'
          or candidate_dates.date >= ?
          or (
            select count(distinct substr(subject_id, 12)) from garmin_raw_payload
            where subject_type = 'daily_health'
              and fetched_at > ?
              and (
                (source_tool in ('get_stats', 'official_daily_summary') and subject_id = candidate_dates.date || ':stats')
                or (source_tool in ('get_sleep_summary', 'official_sleep') and subject_id = candidate_dates.date || ':sleep')
                or (source_tool in ('get_body_battery', 'official_body_battery') and subject_id = candidate_dates.date || ':body_battery')
              )
          ) < 3
       order by candidate_dates.date asc
       limit ?`,
    )
    .all(
      startDate,
      input.endDate,
      shiftIsoDate(input.endDate, -1),
      dailyHealthRefreshCutoff(Date.now()),
      safeLimit,
    ) as Array<{ date: string }>;
  return rows.map((row) => row.date);
}

/** @public Runtime capability passed by namespace through local-data/composition to
 * createLocalData/createLocalDataDeletion; Knip cannot follow that property use. */
export function listRecentDailyHealth(limit = 14): NormalizedDailyHealth[] {
  return getDatabase()
    .prepare(
      `select date, sleep_minutes as sleepMinutes, sleep_score as sleepScore,
              sleep_deep_minutes as sleepDeepMinutes,
              sleep_light_minutes as sleepLightMinutes,
              sleep_rem_minutes as sleepRemMinutes,
              sleep_awake_minutes as sleepAwakeMinutes,
              sleep_nap_minutes as sleepNapMinutes,
              resting_heart_rate as restingHeartRate,
              hrv_status as hrvStatus, hrv_ms as hrvMs, stress_avg as stressAvg,
              steps, calories, active_calories as activeCalories,
              resting_calories as restingCalories, total_calories as totalCalories,
              intensity_minutes as intensityMinutes, body_battery_avg as bodyBatteryAvg,
              body_battery_morning as bodyBatteryMorning,
              body_battery_evening as bodyBatteryEvening, availability
       from daily_health order by date desc limit ?`,
    )
    .all(limit) as NormalizedDailyHealth[];
}

/** @public Context-only capability bound by local-data composition; no new days. */
export function listTrainerRecoveryPreview(): TrainerRecoveryDay[] {
  const days = listRecentDailyHealth(10);
  const read = getDatabase().prepare(`
    select s.overall_score as sleepScore, s.overall_qualifier as sleepQualifier,
      h.weekly_avg_ms as weeklyHrvMs, h.baseline_balanced_low_ms as balancedLowMs,
      h.baseline_balanced_upper_ms as balancedUpperMs,
      b.charged as batteryCharged, b.drained as batteryDrained,
      t.high_seconds as highStressSeconds
    from daily_health d
    left join daily_sleep_detail s on s.date = d.date
    left join daily_hrv_detail h on h.date = d.date
    left join daily_body_battery b on b.date = d.date
    left join daily_stress t on t.date = d.date
    where d.date = ?
  `);
  return days.map((day) => {
    const row = read.get(day.date) as Omit<RecoveryPreview, "coverage">;
    return {
      ...day,
      recovery: {
        ...row,
        sleepQualifier: groundingCode(row.sleepQualifier),
        coverage: {
          sleep: groundingCoverage("date", day.date, "sleep"),
          hrv: groundingCoverage("date", day.date, "hrv"),
          body_battery: groundingCoverage("date", day.date, "body_battery"),
          stress: groundingCoverage("date", day.date, "stress"),
        },
      },
    };
  });
}

export function healthCoverage(): HealthCoverage {
  const row = getDatabase()
    .prepare(
      `select count(*) as totalRows,
              coalesce(sum(case when availability = 'complete' then 1 else 0 end), 0) as completeDays,
              coalesce(sum(case when availability = 'partial' then 1 else 0 end), 0) as partialDays,
              coalesce(sum(case when availability = 'missing' then 1 else 0 end), 0) as missingDays,
              coalesce(sum(case when sleep_minutes is not null then 1 else 0 end), 0) as sleepDays,
              coalesce(sum(case when resting_heart_rate is not null then 1 else 0 end), 0) as restingHeartRateDays,
              coalesce(sum(case when hrv_ms is not null then 1 else 0 end), 0) as hrvDays,
              coalesce(sum(case when stress_avg is not null then 1 else 0 end), 0) as stressDays,
              coalesce(sum(case when steps is not null then 1 else 0 end), 0) as stepsDays,
              coalesce(sum(case when coalesce(total_calories, calories) is not null then 1 else 0 end), 0) as calorieDays,
              coalesce(sum(case when intensity_minutes is not null then 1 else 0 end), 0) as intensityDays,
              coalesce(sum(case when body_battery_morning is not null or body_battery_evening is not null or body_battery_avg is not null then 1 else 0 end), 0) as bodyBatteryDays
       from daily_health`,
    )
    .get() as {
    totalRows: number;
    completeDays: number;
    partialDays: number;
    missingDays: number;
    sleepDays: number;
    restingHeartRateDays: number;
    hrvDays: number;
    stressDays: number;
    stepsDays: number;
    calorieDays: number;
    intensityDays: number;
    bodyBatteryDays: number;
  };
  return interpretHealthCoverage(row);
}

export function healthHistoryBounds(): {
  oldestStored: string | null;
  oldestWithMetrics: string | null;
} {
  return getDatabase()
    .prepare(
      "select min(date) as oldestStored, min(case when availability <> 'missing' then date end) as oldestWithMetrics from daily_health",
    )
    .get() as { oldestStored: string | null; oldestWithMetrics: string | null };
}
