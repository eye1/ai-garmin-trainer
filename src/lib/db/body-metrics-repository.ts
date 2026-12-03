import { getDatabase } from "./connection";
import { EMPTY_GARMIN_BODY_METRIC_VALUES } from "../garmin/body-metrics-normalize";
import type {
  GarminDataSource,
  GarminBodyMetricsAvailability,
  GarminBodyMetricsDto,
  GarminBodyMetricsSnapshot,
  GarminBodyWeightHistorySource,
  GarminCurrentWeightSource,
  GarminWeighInAvailability,
} from "../garmin/types";
import { bool } from "./storage-rows";

function normalizeHistorySource(
  value: string | null,
): GarminBodyWeightHistorySource {
  if (value === "weigh_in" || value === "body_composition" || value === "mixed")
    return value;
  return null;
}

function normalizeCurrentWeightSource(
  value: string | null,
): GarminCurrentWeightSource {
  return value === "profile" || value === "weigh_in" ? value : null;
}

function normalizeWeighInAvailability(
  value: string | null,
): GarminWeighInAvailability {
  return value === "available" || value === "unavailable" || value === "failed"
    ? value
    : null;
}

export function writeGarminBodyMetricsRefresh(input: {
  historyOnly?: boolean;
  snapshot: GarminBodyMetricsSnapshot | null;
  status: Exclude<GarminBodyMetricsAvailability, "failed">;
  attemptedAt: Date;
  completedAt?: Date;
  preservedPrevious?: boolean;
  errorMessage?: string | null;
}): void {
  const db = getDatabase();
  db.transaction(() => {
    if (input.snapshot && input.snapshot.availability !== "unavailable") {
      if (
        !input.historyOnly ||
        !db
          .prepare("select 1 from garmin_body_metrics where id = 'default'")
          .get()
      )
        db.prepare(
          `insert into garmin_body_metrics (id, fetched_at, source, availability, weight_kg, height_cm, history_availability, history_range_start, history_range_end, history_count, history_source, current_weight_source, weigh_in_availability)
         values ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do update set fetched_at=excluded.fetched_at,
           source=excluded.source,
           availability=excluded.availability,
           weight_kg=coalesce(excluded.weight_kg, garmin_body_metrics.weight_kg),
           height_cm=coalesce(excluded.height_cm, garmin_body_metrics.height_cm),
           current_weight_source=coalesce(excluded.current_weight_source, garmin_body_metrics.current_weight_source),
           weigh_in_availability=excluded.weigh_in_availability`,
        ).run(
          input.snapshot.fetchedAt.getTime(),
          input.snapshot.source,
          input.snapshot.availability,
          input.snapshot.values.weightKg,
          input.snapshot.values.heightCm,
          input.snapshot.history.availability,
          input.snapshot.history.rangeStart,
          input.snapshot.history.rangeEnd,
          input.snapshot.history.count,
          input.snapshot.history.source ?? null,
          input.snapshot.currentWeightSource ?? null,
          input.snapshot.weighInAvailability ?? null,
        );
      const insertHistory = db.prepare(
        `insert into garmin_body_weight_history (date, weight_kg, source, fetched_at)
         values (?, ?, ?, ?) on conflict(date) do update set
           weight_kg=excluded.weight_kg, source=excluded.source, fetched_at=excluded.fetched_at`,
      );
      for (const row of input.snapshot.historyRows) {
        insertHistory.run(
          row.date,
          row.weightKg,
          row.source,
          row.fetchedAt.getTime(),
        );
      }
    }
    db.prepare(
      `update garmin_body_metrics set
      history_count=(select count(*) from garmin_body_weight_history),
      history_range_start=(select min(date) from garmin_body_weight_history),
      history_range_end=(select max(date) from garmin_body_weight_history),
      history_availability=case when exists(select 1 from garmin_body_weight_history) then 'available' else history_availability end
      where id='default'`,
    ).run();
    db.prepare(
      `insert into garmin_body_metric_attempt (id, attempted_at, completed_at, status, error_message, preserved_previous)
       values ('default', ?, ?, ?, ?, ?)
       on conflict(id) do update set
         attempted_at=excluded.attempted_at,
         completed_at=excluded.completed_at,
         status=excluded.status,
         error_message=excluded.error_message,
         preserved_previous=excluded.preserved_previous`,
    ).run(
      input.attemptedAt.getTime(),
      (input.completedAt ?? new Date()).getTime(),
      input.status,
      input.errorMessage?.slice(0, 500) ?? null,
      bool(Boolean(input.preservedPrevious)),
    );
  })();
}

export function recordGarminBodyMetricsFailure(input: {
  attemptedAt: Date;
  completedAt?: Date;
  errorMessage: string;
  preservedPrevious?: boolean;
}): void {
  getDatabase()
    .prepare(
      `insert into garmin_body_metric_attempt (id, attempted_at, completed_at, status, error_message, preserved_previous)
       values ('default', ?, ?, 'failed', ?, ?)
       on conflict(id) do update set
         attempted_at=excluded.attempted_at,
         completed_at=excluded.completed_at,
         status=excluded.status,
         error_message=excluded.error_message,
         preserved_previous=excluded.preserved_previous`,
    )
    .run(
      input.attemptedAt.getTime(),
      (input.completedAt ?? new Date()).getTime(),
      input.errorMessage.slice(0, 500),
      bool(Boolean(input.preservedPrevious)),
    );
}

/** @public Runtime capability passed by namespace through local-data/composition to
 * createLocalData/createLocalDataDeletion; Knip cannot follow that property use. */
export function getGarminBodyMetrics(): GarminBodyMetricsDto {
  const db = getDatabase();
  const metrics = db
    .prepare(
      `select fetched_at as fetchedAt, source, availability, weight_kg as weightKg, height_cm as heightCm, history_availability as historyAvailability, history_range_start as historyRangeStart, history_range_end as historyRangeEnd, history_count as historyCount, history_source as historySource, current_weight_source as currentWeightSource, weigh_in_availability as weighInAvailability from garmin_body_metrics where id = 'default'`,
    )
    .get() as
    | {
        fetchedAt: number;
        source: GarminDataSource;
        availability: Exclude<GarminBodyMetricsAvailability, "failed">;
        weightKg: number | null;
        heightCm: number | null;
        historyAvailability: "available" | "unavailable" | "failed";
        historyRangeStart: string | null;
        historyRangeEnd: string | null;
        historyCount: number;
        historySource: string | null;
        currentWeightSource: string | null;
        weighInAvailability: string | null;
      }
    | undefined;
  const attempt = db
    .prepare(
      `select attempted_at as attemptedAt, status, preserved_previous as preservedPrevious from garmin_body_metric_attempt where id = 'default'`,
    )
    .get() as
    | {
        attemptedAt: number;
        status: GarminBodyMetricsAvailability;
        preservedPrevious: number;
      }
    | undefined;
  return {
    availability:
      attempt?.status === "failed"
        ? "failed"
        : (metrics?.availability ?? attempt?.status ?? "unavailable"),
    source: metrics?.source ?? null,
    fetchedAt: metrics ? new Date(metrics.fetchedAt).toISOString() : null,
    lastAttemptAt: attempt ? new Date(attempt.attemptedAt).toISOString() : null,
    preservedPrevious: Boolean(attempt?.preservedPrevious),
    values: metrics
      ? { weightKg: metrics.weightKg, heightCm: metrics.heightCm }
      : { ...EMPTY_GARMIN_BODY_METRIC_VALUES },
    history: metrics
      ? {
          availability: metrics.historyAvailability,
          source: normalizeHistorySource(metrics.historySource),
          rangeStart: metrics.historyRangeStart,
          rangeEnd: metrics.historyRangeEnd,
          count: metrics.historyCount,
        }
      : {
          availability: "unavailable",
          source: null,
          rangeStart: null,
          rangeEnd: null,
          count: 0,
        },
    currentWeightSource: normalizeCurrentWeightSource(
      metrics?.currentWeightSource ?? null,
    ),
    weighInAvailability: normalizeWeighInAvailability(
      metrics?.weighInAvailability ?? null,
    ),
  };
}
