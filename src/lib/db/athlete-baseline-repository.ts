import { LocalFailure, noteLocalFailure } from "../diagnostics/local-failure";
import { getDatabase } from "./connection";
import { EMPTY_GARMIN_ATHLETE_VALUES } from "../garmin/athlete-normalize";
import type {
  GarminDataSource,
  GarminAthleteBaselineAvailability,
  GarminAthleteBaselineDto,
  GarminAthleteBaselineSnapshot,
  HeartRateZoneBoundaryDto,
} from "../garmin/types";
import { bool } from "./storage-rows";

function parseHeartRateZoneBoundaries(
  value: string | null,
): HeartRateZoneBoundaryDto[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed))
      throw new LocalFailure(
        "stored_json_shape_invalid",
        "Expected a stored heart-rate zone array.",
      );
    return parsed.filter(
      (
        item,
      ): item is {
        zone: 1 | 2 | 3 | 4 | 5;
        label: string | null;
        lowerBpm: number;
        upperBpm: number | null;
      } => {
        if (!item || typeof item !== "object" || Array.isArray(item))
          return false;
        const zone = (item as { zone?: unknown }).zone;
        const lowerBpm = (item as { lowerBpm?: unknown }).lowerBpm;
        const upperBpm = (item as { upperBpm?: unknown }).upperBpm;
        return (
          typeof zone === "number" &&
          zone >= 1 &&
          zone <= 5 &&
          typeof lowerBpm === "number" &&
          (upperBpm === null || typeof upperBpm === "number")
        );
      },
    );
  } catch (error) {
    noteLocalFailure("Decode saved heart-rate zones", error);
    return [];
  }
}

function parseJsonArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed))
      throw new LocalFailure(
        "stored_json_shape_invalid",
        "Expected a stored JSON array.",
      );
    return parsed.filter((item): item is string => typeof item === "string");
  } catch (error) {
    noteLocalFailure("Decode Garmin baseline failure reasons", error);
    return [];
  }
}

export function writeGarminAthleteBaselineRefresh(input: {
  preserveAttempt?: boolean;
  snapshot: GarminAthleteBaselineSnapshot | null;
  status: Exclude<GarminAthleteBaselineAvailability, "failed">;
  attemptedAt: Date;
  completedAt?: Date;
  preservedPrevious?: boolean;
  errorMessage?: string | null;
}): void {
  const db = getDatabase();
  db.transaction(() => {
    db.prepare("delete from garmin_athlete_baseline").run();
    if (input.snapshot && input.snapshot.availability !== "unavailable") {
      const values = input.snapshot.values;
      db.prepare(
        `insert into garmin_athlete_baseline (id, fetched_at, source, availability, configured_max_heart_rate_bpm, heart_rate_zones_status, heart_rate_zones_formula, heart_rate_zones_json, cycling_ftp_watts, cycling_ftp_measured_on, cycling_ftp_source_stale, available_training_days_json, preferred_long_training_days_json)
         values ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.snapshot.fetchedAt.getTime(),
        input.snapshot.source,
        input.snapshot.availability,
        values.configuredMaxHeartRateBpm,
        values.heartRateZones.status,
        values.heartRateZones.formula,
        JSON.stringify(values.heartRateZones.boundaries),
        values.cyclingFtpWatts,
        values.cyclingFtpMeasuredOn,
        values.cyclingFtpSourceStale === null
          ? null
          : bool(values.cyclingFtpSourceStale),
        JSON.stringify(values.availableTrainingDays),
        JSON.stringify(values.preferredLongTrainingDays),
      );
    }
    if (input.preserveAttempt) return;
    db.prepare(
      `insert into garmin_athlete_baseline_attempt (id, attempted_at, completed_at, status, error_message, preserved_previous)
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

export function recordGarminAthleteBaselineFailure(input: {
  attemptedAt: Date;
  completedAt?: Date;
  errorMessage: string;
  preservedPrevious?: boolean;
}): void {
  getDatabase()
    .prepare(
      `insert into garmin_athlete_baseline_attempt (id, attempted_at, completed_at, status, error_message, preserved_previous)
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
export function getGarminAthleteBaseline(): GarminAthleteBaselineDto {
  const db = getDatabase();
  const baseline = db
    .prepare(
      `select fetched_at as fetchedAt, source, availability, configured_max_heart_rate_bpm as configuredMaxHeartRateBpm, heart_rate_zones_status as heartRateZonesStatus, heart_rate_zones_formula as heartRateZonesFormula, heart_rate_zones_json as heartRateZonesJson, cycling_ftp_watts as cyclingFtpWatts, cycling_ftp_measured_on as cyclingFtpMeasuredOn, cycling_ftp_source_stale as cyclingFtpSourceStale, available_training_days_json as availableTrainingDaysJson, preferred_long_training_days_json as preferredLongTrainingDaysJson from garmin_athlete_baseline where id = 'default'`,
    )
    .get() as
    | {
        fetchedAt: number;
        source: GarminDataSource;
        availability: Exclude<GarminAthleteBaselineAvailability, "failed">;
        configuredMaxHeartRateBpm: number | null;
        heartRateZonesStatus:
          | "garmin_configured"
          | "derived_from_garmin_max_hr"
          | "unavailable"
          | null;
        heartRateZonesFormula: string | null;
        heartRateZonesJson: string | null;
        cyclingFtpWatts: number | null;
        cyclingFtpMeasuredOn: string | null;
        cyclingFtpSourceStale: number | null;
        availableTrainingDaysJson: string | null;
        preferredLongTrainingDaysJson: string | null;
      }
    | undefined;
  const attempt = db
    .prepare(
      `select attempted_at as attemptedAt, status, preserved_previous as preservedPrevious from garmin_athlete_baseline_attempt where id = 'default'`,
    )
    .get() as
    | {
        attemptedAt: number;
        status: GarminAthleteBaselineAvailability;
        preservedPrevious: number;
      }
    | undefined;
  const values = baseline
    ? {
        configuredMaxHeartRateBpm: baseline.configuredMaxHeartRateBpm,
        heartRateZones: {
          status: baseline.heartRateZonesStatus ?? "unavailable",
          source:
            baseline.heartRateZonesStatus === "garmin_configured"
              ? baseline.source
              : baseline.heartRateZonesStatus === "derived_from_garmin_max_hr"
                ? ("derived" as const)
                : null,
          formula: baseline.heartRateZonesFormula,
          boundaries: parseHeartRateZoneBoundaries(baseline.heartRateZonesJson),
        },
        cyclingFtpWatts: baseline.cyclingFtpWatts,
        cyclingFtpMeasuredOn: baseline.cyclingFtpMeasuredOn,
        cyclingFtpSourceStale:
          baseline.cyclingFtpSourceStale === null
            ? null
            : Boolean(baseline.cyclingFtpSourceStale),
        availableTrainingDays: parseJsonArray(
          baseline.availableTrainingDaysJson,
        ),
        preferredLongTrainingDays: parseJsonArray(
          baseline.preferredLongTrainingDaysJson,
        ),
      }
    : { ...EMPTY_GARMIN_ATHLETE_VALUES };
  return {
    availability:
      attempt?.status === "failed"
        ? "failed"
        : (baseline?.availability ?? attempt?.status ?? "unavailable"),
    source: baseline?.source ?? null,
    fetchedAt: baseline ? new Date(baseline.fetchedAt).toISOString() : null,
    lastAttemptAt: attempt ? new Date(attempt.attemptedAt).toISOString() : null,
    preservedPrevious: Boolean(attempt?.preservedPrevious),
    values,
    unsupported: {
      configuredMaxHeartRate: values.configuredMaxHeartRateBpm === null,
      completeHeartRateZoneBoundaries:
        values.heartRateZones.status !== "garmin_configured",
      reason:
        values.heartRateZones.status === "derived_from_garmin_max_hr"
          ? "derived_from_garmin_max_hr"
          : values.configuredMaxHeartRateBpm === null ||
              values.heartRateZones.status === "unavailable"
            ? "not_exposed_by_pinned_connector"
            : null,
    },
  };
}
