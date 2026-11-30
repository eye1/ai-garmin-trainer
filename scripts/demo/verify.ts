// Coverage verification for a built demo database: every screen the dataset
// declares in `requires` must have rows to render, with finite values only.
import type Database from "better-sqlite3";
import { FixtureError, type LoadedDataset } from "./load";

export type DemoCoverage = Record<string, number>;

const one = (db: Database.Database, sql: string) =>
  (db.prepare(sql).get() as { n: number }).n;

/** Table → count, for each declared requirement. */
const REQUIREMENT_QUERIES: Record<string, string> = {
  profile: "select count(*) as n from trainer_profile",
  activities: "select count(*) as n from activity",
  routes:
    "select count(distinct garmin_id) as n from activity_stream_point where lat is not null and lon is not null",
  laps: "select count(distinct garmin_id) as n from activity_lap",
  heartRateZones:
    "select count(distinct garmin_id) as n from activity_hr_zone_time",
  terrain:
    "select count(distinct s.garmin_id) as n from activity_stream_point s join activity a on a.garmin_id = s.garmin_id where s.altitude_meters is not null and s.distance_meters is not null and a.sport in ('hiking','walking','hike','walk')",
  snowRuns:
    "select count(*) as n from activity_snow_split where split_type = 'run'",
  health: "select count(*) as n from daily_health",
  sleep:
    "select count(*) as n from daily_health where sleep_minutes is not null",
  weeklyPlans: "select count(*) as n from weekly_artifact",
  kpis: "select count(*) as n from weekly_kpi",
  generalPlan: "select count(*) as n from training_plan",
  conversations: "select count(*) as n from conversation",
  memory: "select count(*) as n from semantic_memory",
  summary:
    "select count(*) as n from summary_state where published_at is not null",
};

/** Tables whose numeric columns must all be finite, with no stored NaN or infinity. */
const NUMERIC_TABLES = [
  "activity",
  "activity_stream_point",
  "activity_lap",
  "daily_health",
  "activity_snow_split",
];

function requireFinite(db: Database.Database) {
  for (const table of NUMERIC_TABLES) {
    const columns = db.prepare(`pragma table_info(${table})`).all() as {
      name: string;
      type: string;
    }[];
    for (const column of columns.filter(
      (c) => c.type === "REAL" || c.type === "INTEGER",
    )) {
      const bad = one(
        db,
        `select count(*) as n from ${table} where typeof("${column.name}") not in ('null','integer','real') or "${column.name}" in (9e999, -9e999)`,
      );
      if (bad)
        throw new FixtureError(
          table,
          column.name,
          "stored value is not a finite number",
        );
    }
  }
}

export function verifyDemo(
  db: Database.Database,
  loaded: LoadedDataset,
): DemoCoverage {
  requireFinite(db);
  const coverage: DemoCoverage = {};
  for (const requirement of loaded.dataset.requires) {
    const n = one(db, REQUIREMENT_QUERIES[requirement]!);
    if (n === 0)
      throw new FixtureError(
        "demo-fixtures/datasets/" + loaded.dataset.name + "/dataset.json",
        "requires",
        `"${requirement}" is required but the dataset provides none`,
      );
    coverage[requirement] = n;
  }
  const profile = db
    .prepare("select count(*) as n from trainer_profile")
    .get() as { n: number };
  if (profile.n !== 1)
    throw new FixtureError(
      "profile.json",
      "",
      "exactly one profile is required",
    );
  for (const [table, expected] of [
    ["activity", loaded.activities.length],
    ["conversation", loaded.conversations.length],
    ["daily_health", loaded.healthDays.length],
  ] as const)
    if (one(db, `select count(*) as n from ${table}`) !== expected)
      throw new FixtureError(
        table,
        "",
        "stored row count differs from the fixture files",
      );
  return coverage;
}
