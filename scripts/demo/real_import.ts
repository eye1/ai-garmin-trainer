// `npm run demo:import`: turns an operator-approved selection from the real
// Outbeat database into demo fixture files (docs/demo-fixtures.md). Developer
// only, nothing here is packaged. Real values reach the output only through
// the explicit field mapping below: names come from the approval file, ids are
// fixture slugs, dates become offsets, and no coordinate of the home is read
// back out. Output never includes the source path, hashes or private ids.
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type Database from "better-sqlite3";
import { z } from "zod";
import {
  judgeRoute,
  loadHome,
  mustExclude,
  type Home,
  type RoutePoint,
  type RouteVerdict,
} from "./real_home";
import {
  assertSourceUnchanged,
  backupSource,
  unchangedSummary,
} from "./real_source";
import { slug, STREAM_POINT_CAP } from "./schema";

const DAY_MS = 86_400_000;
/** Largest health window the importer writes, so one mistaken range cannot flood the dataset. */
const MAX_HEALTH_DAYS = 120;
const STREAM_COLUMNS = [
  ["elapsedSec", "elapsed_sec"],
  ["distanceMeters", "distance_meters"],
  ["heartRate", "heart_rate"],
  ["speedMps", "speed_mps"],
  ["altitudeMeters", "altitude_meters"],
  ["gradePct", "grade_pct"],
  ["lat", "lat"],
  ["lon", "lon"],
] as const;

// ---- Value mappers: a missing, zero-for-missing or invalid value is omitted ----

type Cell = number | string | null | undefined;
const finite = (value: Cell): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
/** Whole number of at least zero. */
const count = (value: Cell) => {
  const n = finite(value);
  return n === undefined || n < 0 ? undefined : Math.round(n);
};
/** Measurement of at least zero. */
const measure = (value: Cell) => {
  const n = finite(value);
  return n === undefined || n < 0 ? undefined : n;
};
/** Heart rate: zero means missing in the source, so it is omitted. */
const heartRate = (value: Cell) => {
  const n = finite(value);
  return n === undefined || Math.round(n) <= 0 ? undefined : Math.round(n);
};
/**
 * Source labels are kept only when they look like Garmin's own codes
 * (`AEROBIC_BASE`, `RUNNING`, `BALANCED`). Anything else could be free text a
 * person typed, so it is dropped.
 */
const label = (value: Cell, limit: number) =>
  typeof value === "string" &&
  value.length <= limit &&
  /^[A-Z][A-Z0-9_]*$/.test(value)
    ? value
    : undefined;

// ---- Candidates (approval 1) ----

export type Candidate = {
  /** Opaque selection handle: a hash of the private id, never the id itself. */
  ref: string;
  startedAt: number;
  sport: string;
  durationSec: number | null;
  distanceMeters: number | null;
  hasRoute: boolean;
  /** Passes within the home radius although it neither starts nor ends there. */
  passesNearHome: boolean;
  /** Start rounded to 0.1 degrees (about 11 km), or null without a route. */
  startArea: string | null;
};

export type CandidateList = {
  candidates: Candidate[];
  /** Activities dropped by the hard rule: they start or end inside the home radius. */
  excludedNearHome: number;
};

type ActivityRow = {
  garmin_id: string;
  sport: string;
  started_at: number;
  duration_sec: number | null;
  distance_meters: number | null;
};

const refOf = (garminId: string) =>
  createHash("sha256").update(`ref:${garminId}`).digest("hex").slice(0, 10);

function* routePoints(
  db: Database.Database,
  garminId: string,
): Generator<RoutePoint> {
  const rows = db
    .prepare(
      "select lat, lon from activity_stream_point where garmin_id = ? and lat is not null and lon is not null order by elapsed_sec",
    )
    .iterate(garminId) as Iterable<RoutePoint>;
  yield* rows;
}

const startOfRoute = (db: Database.Database, garminId: string) =>
  db
    .prepare(
      "select lat, lon from activity_stream_point where garmin_id = ? and lat is not null and lon is not null order by elapsed_sec limit 1",
    )
    .get(garminId) as RoutePoint | undefined;

const area = (point: RoutePoint) =>
  `${point.lat.toFixed(1)}, ${point.lon.toFixed(1)}`;

export type DateRange = { from?: string; to?: string };

function activitiesIn(db: Database.Database, range: DateRange) {
  const from = range.from ? Date.parse(`${range.from}T00:00:00Z`) : -Infinity;
  const to = range.to ? Date.parse(`${range.to}T00:00:00Z`) + DAY_MS : Infinity;
  return (
    db
      .prepare(
        "select garmin_id, sport, started_at, duration_sec, distance_meters from activity order by started_at, garmin_id",
      )
      .all() as ActivityRow[]
  ).filter((row) => row.started_at >= from && row.started_at < to);
}

/** Lists activities that survive the hard home rule, in time order. */
export function listCandidates(
  db: Database.Database,
  home: Home,
  range: DateRange = {},
): CandidateList {
  const candidates: Candidate[] = [];
  let excludedNearHome = 0;
  for (const row of activitiesIn(db, range)) {
    const verdict = judgeRoute(routePoints(db, row.garmin_id), home);
    if (mustExclude(verdict)) {
      excludedNearHome += 1;
      continue;
    }
    const start = verdict.hasRoute
      ? startOfRoute(db, row.garmin_id)
      : undefined;
    candidates.push({
      ref: refOf(row.garmin_id),
      startedAt: row.started_at,
      sport: row.sport,
      durationSec: row.duration_sec,
      distanceMeters: row.distance_meters,
      hasRoute: verdict.hasRoute,
      passesNearHome: verdict.passesNearHome,
      startArea: start ? area(start) : null,
    });
  }
  return { candidates, excludedNearHome };
}

// ---- Approved selection and fixture files (approval 2) ----

export const selectionSchema = z.strictObject({
  dataset: slug,
  activities: z
    .array(
      z.strictObject({
        ref: z.string().regex(/^[0-9a-f]{10}$/),
        name: z.string().min(1).max(80),
      }),
    )
    .min(1)
    .max(60),
  /** Civil days of health to include; default is the span of the chosen activities. */
  health: z
    .strictObject({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    })
    .optional(),
});
export type Selection = z.infer<typeof selectionSchema>;

export type FixtureFiles = Map<string, unknown>;

export type ImportSummary = {
  /** Fixture id, neutral name and start area per approved activity. */
  activities: { id: string; name: string; startArea: string | null }[];
  healthDays: number;
  /** Chosen activities that pass near home without starting or ending there. */
  passThrough: string[];
  excludedNearHome: number;
};

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayStart = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** Maps a real instant to a relative `when`, so no real calendar date survives. */
function shifted(ms: number, referenceDayMs: number) {
  const dayOffset = Math.floor((ms - referenceDayMs) / DAY_MS);
  const clock = new Date(ms).toISOString().slice(11, 19);
  return { dayOffset, time: clock };
}

const when = (value: Cell, referenceDayMs: number) => {
  if (typeof value === "number") return shifted(value, referenceDayMs);
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? shifted(ms, referenceDayMs) : undefined;
};

function thin<T>(rows: T[], cap: number): T[] {
  if (rows.length <= cap) return rows;
  const picked: T[] = [];
  for (let index = 0; index < cap; index += 1)
    picked.push(rows[Math.round((index * (rows.length - 1)) / (cap - 1))]!);
  return picked;
}

const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);

function streamFile(
  db: Database.Database,
  garminId: string,
  id: string,
  cap: number,
) {
  const names = STREAM_COLUMNS.map(([, column]) => column).join(", ");
  const rows = (
    db
      .prepare(
        `select ${names} from activity_stream_point where garmin_id = ? order by elapsed_sec`,
      )
      .all(garminId) as Record<string, number | null>[]
  ).filter(
    (row, index, all) =>
      Number.isInteger(row.elapsed_sec) &&
      row.elapsed_sec! >= 0 &&
      (index === 0 || row.elapsed_sec !== all[index - 1]!.elapsed_sec),
  );
  if (rows.length === 0) return undefined;
  const used = STREAM_COLUMNS.filter(
    ([key, column]) =>
      key === "elapsedSec" ||
      rows.some((row) => finite(row[column]) !== undefined),
  );
  const cells = thin(rows, cap).map((row) =>
    used.map(([key, column]) => {
      const value = finite(row[column]);
      if (value === undefined) return null;
      if (key === "heartRate") return heartRate(value) ?? null;
      return value;
    }),
  );
  return {
    schemaVersion: 1,
    activity: id,
    columns: used.map(([key]) => key),
    rows: cells,
  };
}

type Row = Record<string, Cell>;

function activityFile(
  db: Database.Database,
  garminId: string,
  id: string,
  name: string,
  referenceDayMs: number,
) {
  const a = db
    .prepare("select * from activity where garmin_id = ?")
    .get(garminId) as Row;
  const laps = (
    db
      .prepare(
        "select * from activity_lap where garmin_id = ? order by lap_number",
      )
      .all(garminId) as Row[]
  )
    .slice(0, 200)
    .map((lap) => ({
      lapNumber: count(lap.lap_number) ?? 1,
      startTime: when(lap.start_time, referenceDayMs),
      durationSec: measure(lap.duration_sec) ?? 0,
      distanceMeters: measure(lap.distance_meters) ?? 0,
      avgSpeedMps: measure(lap.avg_speed_mps),
      avgHeartRate: heartRate(lap.avg_heart_rate),
      maxHeartRate: heartRate(lap.max_heart_rate),
      elevationGainMeters: measure(lap.elevation_gain_meters),
      elevationLossMeters: measure(lap.elevation_loss_meters),
    }));
  const zones = (
    db
      .prepare(
        "select zone, seconds, source_lower_bpm from activity_hr_zone_time where garmin_id = ? and status = 'available' order by zone",
      )
      .all(garminId) as Row[]
  ).map((zone) => ({
    zone: zone.zone,
    seconds: count(zone.seconds) ?? 0,
    lowerBpm: heartRate(zone.source_lower_bpm),
  }));

  const summaries = (
    db
      .prepare(
        "select * from activity_split_summary where garmin_id = ? and split_type in ('SKI_RUN_SPLIT','SKI_LIFT_SPLIT') order by split_type",
      )
      .all(garminId) as Row[]
  ).map((row) => ({
    splitType: row.split_type,
    splitCount: count(row.split_count) ?? 0,
    durationSec: measure(row.duration_sec) ?? 0,
    distanceMeters: measure(row.distance_meters) ?? 0,
    maxSpeedMps: measure(row.max_speed_mps),
    maxDistanceMeters: measure(row.max_distance_meters),
  }));
  const seen = { run: 0, lift: 0 };
  const splits = (
    db
      .prepare(
        "select * from activity_snow_split where garmin_id = ? order by source_order, message_index",
      )
      .all(garminId) as Row[]
  )
    .slice(0, 400)
    .flatMap((row) => {
      const type = row.split_type === "lift" ? "lift" : "run";
      const startTime = when(row.start_time, referenceDayMs);
      if (!startTime) return [];
      seen[type] += 1;
      return [
        {
          // The real split key is replaced; only the order is kept.
          key: `${type}-${String(seen[type]).padStart(2, "0")}`,
          messageIndex: count(row.message_index) ?? 0,
          type,
          startTime,
          endTime: when(row.end_time, referenceDayMs),
          timerSeconds: measure(row.timer_seconds) ?? 0,
          distanceMeters: measure(row.distance_meters) ?? 0,
          descentMeters: measure(row.descent_meters),
          ascentMeters: measure(row.ascent_meters),
          maxSpeedMps: measure(row.max_speed_mps),
          avgSpeedMps: measure(row.avg_speed_mps),
        },
      ];
    });

  return {
    schemaVersion: 1,
    id,
    name,
    sport: a.sport,
    startedAt: shifted(a.started_at as number, referenceDayMs),
    durationSec: measure(a.duration_sec),
    distanceMeters: measure(a.distance_meters),
    calories: count(a.calories),
    avgHeartRate: heartRate(a.avg_heart_rate),
    maxHeartRate: heartRate(a.max_heart_rate),
    steps: count(a.steps),
    elevationGainMeters: measure(a.elevation_gain_meters),
    elevationLossMeters: measure(a.elevation_loss_meters),
    trainingEffect: measure(a.training_effect),
    anaerobicTrainingEffect: measure(a.anaerobic_training_effect),
    trainingEffectLabel: label(a.training_effect_label, 80),
    trainingLoad: measure(a.training_load),
    moderateIntensityMinutes: measure(a.moderate_intensity_minutes),
    vigorousIntensityMinutes: measure(a.vigorous_intensity_minutes),
    totalIntensityMinutes: measure(a.total_intensity_minutes),
    laps: laps.length ? laps : undefined,
    heartRateZones: zones.length ? zones : undefined,
    snow: summaries.length || splits.length ? { summaries, splits } : undefined,
  };
}

const AVAILABILITY = new Set(["complete", "partial", "unavailable"]);

function healthFile(
  db: Database.Database,
  date: string,
  referenceDayMs: number,
) {
  const one = (table: string) =>
    db.prepare(`select * from ${table} where date = ?`).get(date) as
      Row | undefined;
  const h = one("daily_health")!;
  const sleep = one("daily_sleep_detail");
  const parts = (
    db
      .prepare(
        "select component, value, qualifier from daily_sleep_score_component where date = ? order by component",
      )
      .all(date) as Row[]
  ).map((part) => ({
    component: part.component,
    value: count(part.value),
    qualifier: label(part.qualifier, 40),
  }));
  const hrv = one("daily_hrv_detail");
  const stress = one("daily_stress");
  const battery = one("daily_body_battery");
  const vo2 = (
    db
      .prepare(
        "select branch, vo2_max, sport, sub_sport from vo2_max_reading where date = ? and vo2_max is not null order by branch",
      )
      .all(date) as Row[]
  ).map((row) => ({
    branch: row.branch,
    vo2Max: measure(row.vo2_max) ?? 0,
    sport: label(row.sport, 40),
    subSport: label(row.sub_sport, 40),
  }));
  const availability = AVAILABILITY.has(String(h.availability))
    ? h.availability
    : "partial";
  return {
    schemaVersion: 1,
    day: { dayOffset: Math.floor((dayStart(date) - referenceDayMs) / DAY_MS) },
    availability,
    sleepMinutes: count(h.sleep_minutes),
    sleepScore: count(h.sleep_score),
    sleepDeepMinutes: count(h.sleep_deep_minutes),
    sleepLightMinutes: count(h.sleep_light_minutes),
    sleepRemMinutes: count(h.sleep_rem_minutes),
    sleepAwakeMinutes: count(h.sleep_awake_minutes),
    sleepNapMinutes: count(h.sleep_nap_minutes),
    restingHeartRate: heartRate(h.resting_heart_rate),
    hrvStatus: label(h.hrv_status, 40),
    hrvMs: measure(h.hrv_ms),
    stressAvg: count(h.stress_avg),
    steps: count(h.steps),
    calories: count(h.calories),
    activeCalories: count(h.active_calories),
    restingCalories: count(h.resting_calories),
    totalCalories: count(h.total_calories),
    intensityMinutes: count(h.intensity_minutes),
    bodyBatteryAvg: count(h.body_battery_avg),
    bodyBatteryMorning: count(h.body_battery_morning),
    bodyBatteryEvening: count(h.body_battery_evening),
    sleepDetail: sleep
      ? {
          overallScore: count(sleep.overall_score),
          overallQualifier: label(sleep.overall_qualifier, 40),
          awakeCount: count(sleep.awake_count),
          components: parts.length ? parts : undefined,
        }
      : undefined,
    hrvDetail:
      hrv && measure(hrv.weekly_avg_ms) !== undefined
        ? {
            weeklyAvgMs: measure(hrv.weekly_avg_ms),
            baselineBalancedLowMs: measure(hrv.baseline_balanced_low_ms),
            baselineBalancedUpperMs: measure(hrv.baseline_balanced_upper_ms),
            feedbackCode: label(hrv.feedback_code, 40),
          }
        : undefined,
    stress:
      stress && measure(stress.total_seconds) !== undefined
        ? {
            totalSeconds: measure(stress.total_seconds),
            restSeconds: measure(stress.rest_seconds),
            lowSeconds: measure(stress.low_seconds),
            mediumSeconds: measure(stress.medium_seconds),
            highSeconds: measure(stress.high_seconds),
            activitySeconds: measure(stress.activity_seconds),
            uncategorizedSeconds: measure(stress.uncategorized_seconds),
          }
        : undefined,
    bodyBattery: battery
      ? {
          charged: count(battery.charged),
          drained: count(battery.drained),
          latestLevel: count(battery.latest_level),
          endOfDayLevel: count(battery.end_of_day_level),
        }
      : undefined,
    vo2Max: vo2.length ? vo2 : undefined,
  };
}

/**
 * Builds the approved fixture files in memory. It refuses an unknown or
 * home-excluded selection before reading any activity data.
 */
export function buildFixtures(
  db: Database.Database,
  home: Home,
  selection: Selection,
  options: { streamCap?: number } = {},
): { files: FixtureFiles; summary: ImportSummary } {
  const cap = Math.min(options.streamCap ?? STREAM_POINT_CAP, STREAM_POINT_CAP);
  const { excludedNearHome } = listCandidates(db, home);
  const byRef = new Map<string, ActivityRow>();
  for (const row of activitiesIn(db, {})) byRef.set(refOf(row.garmin_id), row);

  const chosen: { row: ActivityRow; name: string; verdict: RouteVerdict }[] =
    [];
  const handles = new Set<string>();
  for (const pick of selection.activities) {
    const row = byRef.get(pick.ref);
    if (!row)
      throw new Error(`Approved activity ${pick.ref} is not in the source.`);
    if (handles.has(pick.ref))
      throw new Error(`Approved activity ${pick.ref} is listed twice.`);
    handles.add(pick.ref);
    const verdict = judgeRoute(routePoints(db, row.garmin_id), home);
    if (mustExclude(verdict))
      throw new Error(
        `Approved activity ${pick.ref} starts or ends inside the home radius and cannot be imported.`,
      );
    chosen.push({ row, name: pick.name, verdict });
  }
  chosen.sort((x, y) => x.row.started_at - y.row.started_at);

  const days = chosen.map((c) => isoDay(c.row.started_at));
  const healthFrom = selection.health?.from ?? days[0]!;
  const healthTo = selection.health?.to ?? days[days.length - 1]!;
  const span = (dayStart(healthTo) - dayStart(healthFrom)) / DAY_MS + 1;
  if (Number.isNaN(span) || span < 1 || span > MAX_HEALTH_DAYS)
    throw new Error(`The health window must be 1 to ${MAX_HEALTH_DAYS} days.`);
  // Offset 0 is the newest day included, so the dataset ends "today" in a relative build.
  const referenceDayMs = Math.max(
    dayStart(days[days.length - 1]!),
    dayStart(healthTo),
  );

  const files: FixtureFiles = new Map();
  const used = new Set<string>();
  const summary: ImportSummary = {
    activities: [],
    healthDays: 0,
    passThrough: [],
    excludedNearHome,
  };
  for (const { row, name, verdict } of chosen) {
    const base = slugOf(name) || "activity";
    let id = base;
    for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
    used.add(id);
    files.set(
      `activities/${id}.json`,
      activityFile(db, row.garmin_id, id, name, referenceDayMs),
    );
    const stream = streamFile(db, row.garmin_id, id, cap);
    if (stream) files.set(`streams/${id}.json`, stream);
    const start = verdict.hasRoute
      ? startOfRoute(db, row.garmin_id)
      : undefined;
    summary.activities.push({
      id,
      name,
      startArea: start ? area(start) : null,
    });
    if (verdict.passesNearHome) summary.passThrough.push(id);
  }
  for (let ms = dayStart(healthFrom); ms <= dayStart(healthTo); ms += DAY_MS) {
    const date = isoDay(ms);
    const has = db
      .prepare("select 1 as present from daily_health where date = ?")
      .get(date);
    if (!has) continue;
    const file = healthFile(db, date, referenceDayMs);
    files.set(
      `health/d-${String(-file.day.dayOffset).padStart(2, "0")}.json`,
      file,
    );
    summary.healthDays += 1;
  }
  return { files, summary };
}

/** Writes the files below `datasetDir`, refusing to overwrite any existing file. */
export function writeFixtures(datasetDir: string, files: FixtureFiles) {
  for (const relative of files.keys())
    try {
      lstatSync(join(datasetDir, relative));
      throw new Error(
        `${relative} already exists; remove it deliberately first.`,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  for (const [relative, value] of files) {
    const path = join(datasetDir, relative);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
  }
}

// ---- Final home check on the written fixtures ----

export type HomeCheck = {
  routes: number;
  excluded: number;
  passThrough: number;
};

/**
 * Re-checks the committed route files against the private home: no route may
 * start or end inside the radius. Returns counts only; never a coordinate.
 */
export function checkFixturesAwayFromHome(
  datasetDir: string,
  home: Home,
): HomeCheck {
  const dir = join(datasetDir, "streams");
  const result: HomeCheck = { routes: 0, excluded: 0, passThrough: 0 };
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const stream = JSON.parse(readFileSync(join(dir, file), "utf8")) as {
      columns: string[];
      rows: (number | null)[][];
    };
    const lat = stream.columns.indexOf("lat");
    const lon = stream.columns.indexOf("lon");
    if (lat < 0 || lon < 0) continue;
    const points = stream.rows.flatMap((row) =>
      row[lat] === null || row[lon] === null
        ? []
        : [{ lat: row[lat]!, lon: row[lon]! }],
    );
    const verdict = judgeRoute(points, home);
    if (!verdict.hasRoute) continue;
    result.routes += 1;
    if (mustExclude(verdict)) result.excluded += 1;
    if (verdict.passesNearHome) result.passThrough += 1;
  }
  return result;
}

// ---- Command line ----

const USAGE = `Usage:
  npm run demo:import -- candidates --source <db> --home <home.json> --scratch <0700 dir> [--from YYYY-MM-DD] [--to YYYY-MM-DD]
  npm run demo:import -- import --source <db> --home <home.json> --scratch <0700 dir> --selection <file.json>
  npm run demo:import -- check --home <home.json> --dataset <name>`;

function option(args: string[], name: string, required = true) {
  const index = args.indexOf(name);
  const value = index >= 0 ? args[index + 1] : undefined;
  if (value === undefined || value.startsWith("--")) {
    if (required) throw new Error(`Missing ${name} <value>.\n${USAGE}`);
    return undefined;
  }
  return value;
}

/** Opens a private backup of the source, runs `use`, then proves the original is unchanged. */
async function withBackup<T>(
  args: string[],
  action: (db: Database.Database) => Promise<T>,
): Promise<T> {
  const source = option(args, "--source")!;
  const backup = await backupSource(source, option(args, "--scratch")!);
  try {
    const result = await action(backup.db);
    backup.db.close();
    await assertSourceUnchanged(source, backup.original);
    console.error(`Original database: ${unchangedSummary(backup.original)}.`);
    return result;
  } finally {
    if (backup.db.open) backup.db.close();
    // The private copy never lingers; the next run takes a fresh one.
    rmSync(backup.path, { force: true });
  }
}

export async function main(argv: string[]) {
  const repositoryRoot = resolve(import.meta.dirname, "../..");
  const [command, ...args] = argv;
  const home = loadHome(option(args, "--home")!, repositoryRoot);
  if (command === "candidates") {
    const out = await withBackup(args, async (db) =>
      listCandidates(db, home, {
        from: option(args, "--from", false),
        to: option(args, "--to", false),
      }),
    );
    console.log(
      JSON.stringify({
        ...out,
        candidates: out.candidates.map((c) => ({
          ...c,
          date: isoDay(c.startedAt),
          startedAt: undefined,
        })),
        homeCheck: `home check passed: ${out.excludedNearHome} excluded`,
      }),
    );
  } else if (command === "import") {
    const selection = selectionSchema.parse(
      JSON.parse(readFileSync(option(args, "--selection")!, "utf8")),
    );
    const datasetDir = join(
      repositoryRoot,
      "demo-fixtures/datasets",
      selection.dataset,
    );
    const { files, summary } = await withBackup(args, async (db) =>
      buildFixtures(db, home, selection),
    );
    writeFixtures(datasetDir, files);
    const check = checkFixturesAwayFromHome(datasetDir, home);
    if (check.excluded > 0)
      throw new Error("A written route starts or ends inside the home radius.");
    console.log(
      JSON.stringify({
        ...summary,
        homeCheck: `home check passed: ${summary.excludedNearHome} excluded, ${check.routes} routes written`,
      }),
    );
  } else if (command === "check") {
    const datasetDir = join(
      repositoryRoot,
      "demo-fixtures/datasets",
      option(args, "--dataset")!,
    );
    const check = checkFixturesAwayFromHome(datasetDir, home);
    if (check.excluded > 0)
      throw new Error("A fixture route starts or ends inside the home radius.");
    console.log(
      JSON.stringify({
        ...check,
        homeCheck: `home check passed: ${check.routes} routes, 0 near home`,
      }),
    );
  } else throw new Error(USAGE);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "demo:import refused.",
    );
    process.exitCode = 1;
  });
}
