import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { executeTrainerTool } from "../src/lib/ai/tool-execution";
import { TrainerToolExecutionContext } from "../src/lib/ai/tool-execution-context";
import type { TrainerToolPorts } from "../src/lib/ai/tool-ports";
import { createWeeklyStore } from "../src/lib/db/weekly-repository";
import { createWeekly } from "../src/lib/weekly/application";
import type { WeeklyTurn } from "../src/lib/weekly/contracts";
import { kpiActual, kpiWeekTotal } from "../src/lib/weekly/kpi-scoring";
import { createKpiMeasurements } from "../src/lib/weekly/measurements";
import type {
  KpiRead,
  KpiRecipeInput,
  KpiSetInput,
  KpiTrack,
  KpiMeasurementExecution,
} from "../src/lib/weekly/kpi-contracts";
import { testTempDirectory } from "./temp-directory";

const current = "2026-11-09";
const previous = "2026-11-02";
const turn: WeeklyTurn = {
  conversationId: "authored",
  turnId: "edit",
  previousAssistantId: null,
  timeZone: "UTC",
};
const timeFilter = "started_at >= :week_start_ms and started_at < :week_end_ms";
const foot = `select * from activity where ${timeFilter} and sport in ('hiking','walking')`;
const outings = `with runs as (
  select a.garmin_id,a.started_at,sum(s.timer_seconds)/60.0 as minutes,sum(s.descent_meters)*0.15 as ascent,sum(s.distance_meters)/2.0 as distance
  from activity a join activity_snow_split s using (garmin_id)
  where ${timeFilter} and a.sport='resort_snowboarding' and s.split_type='run' group by a.garmin_id,a.started_at
), eligible as (
  select garmin_id,started_at,duration_sec/60.0 as minutes,elevation_gain_meters as ascent,distance_meters as distance,0 as snow
  from activity where ${timeFilter} and sport in ('hiking','walking')
  union all select garmin_id,started_at,minutes,ascent,distance,1 from runs
), longest as (
  select * from eligible order by minutes desc,started_at,garmin_id limit 1
)`;
const splitHr = `with runs as (
  select a.garmin_id,s.split_key,unixepoch(s.start_time) as t0,unixepoch(s.end_time) as t1
  from activity a join activity_snow_split s using(garmin_id)
  where ${timeFilter} and a.sport='resort_snowboarding' and s.split_type='run'
), limits as (
  select garmin_id,min(case when zone=1 then source_lower_bpm end) as low,
  min(case when zone=3 then source_lower_bpm end) as high from activity_hr_zone_time
  where source='garmin_official_fit' and status='available' group by garmin_id having count(source_lower_bpm)=5
), samples as (
  select r.*,l.low,l.high,p.heart_rate,unixepoch(p.timestamp) as tick,
  lead(unixepoch(p.timestamp),1,r.t1) over(partition by r.garmin_id,r.split_key order by unixepoch(p.timestamp)) as next_tick
  from runs r join activity_stream_point p on p.garmin_id=r.garmin_id
    and p.timestamp like '%Z' and unixepoch(p.timestamp)>=r.t0 and unixepoch(p.timestamp)<r.t1
  join limits l on l.garmin_id=r.garmin_id
), support as (
  select garmin_id,split_key,t1-t0 as span,sum(next_tick-tick) as supported,
  sum(case when heart_rate>=low and heart_rate<high then next_tick-tick else 0 end) as credit
  from samples where next_tick-tick between 1 and 30 and heart_rate between 1 and 255
  group by garmin_id,split_key,t0,t1 having count(*)>=2
)
select sum(case when s.supported>=0.8*s.span then s.credit end)/60.0 as minutes,
coalesce(sum(case when s.supported is null or s.supported<s.span then 1 else 0 end),0) as missing_source
from runs r left join support s using(garmin_id,split_key)`;

const formula = (
  conceptId: string,
  tracks: string[],
  sql: string,
): KpiRecipeInput => ({ conceptId, tracks, sql });
const replacement = [
  formula(
    "distance",
    ["km"],
    `${outings} select sum(distance)/1000.0 as km from eligible`,
  ),
  formula(
    "long",
    ["minutes", "ascent"],
    `${outings} select (select minutes from longest) as minutes,(select ascent from longest) as ascent`,
  ),
  formula(
    "other",
    ["count", "minutes"],
    `${outings} select count(*) as count,sum(case when snow=1 then 75 else minutes end) as minutes from eligible where garmin_id not in (select garmin_id from longest)`,
  ),
  formula("hr", ["minutes"], splitHr),
];
const oldFoot = [
  formula(
    "distance",
    ["km"],
    `select sum(distance_meters)/1000.0 as km from (${foot})`,
  ),
  formula(
    "long",
    ["minutes", "ascent"],
    `with winner as (select * from (${foot}) order by duration_sec desc,started_at,garmin_id limit 1) select (select duration_sec/60.0 from winner) as minutes,(select elevation_gain_meters from winner) as ascent`,
  ),
  formula(
    "other",
    ["count", "minutes"],
    `with rows as (select * from (${foot}) order by duration_sec desc,started_at,garmin_id limit -1 offset 1) select count(*) as count,sum(duration_sec)/60.0 as minutes from rows`,
  ),
  formula(
    "hr",
    ["minutes"],
    `select sum(z.seconds)/60.0 as minutes from (${foot}) a join activity_hr_zone_time z using(garmin_id) where z.zone in (1,2) and z.status='available'`,
  ),
];
const retained = [
  formula(
    "strength",
    ["minutes"],
    `select sum(duration_sec)/60.0 as minutes from activity where ${timeFilter} and sport='strength_training'`,
  ),
  formula(
    "calories",
    ["kcal"],
    `select sum(calories) as kcal from activity where ${timeFilter}`,
  ),
  formula(
    "mobility",
    ["minutes"],
    `select sum(duration_sec)/60.0 as minutes from activity where ${timeFilter} and sport='mobility'`,
  ),
];
const track = (
  key: string,
  unit: string,
  meaning: string,
  value: number,
  availablePoints = 10,
): KpiTrack => ({
  key,
  kind: "numeric",
  unit,
  meaning,
  target: { comparator: "at-least", value },
  availablePoints,
  pointsRule: { kind: "proportional" },
});
function commitment(adapt = false): KpiSetInput {
  const item = (conceptId: string, label: string, ...tracks: KpiTrack[]) => ({
    id: conceptId,
    conceptId,
    label,
    tracks,
  });
  return {
    origin: adapt ? "adaptation" : "planned",
    items: [
      item(
        "distance",
        "Distance",
        track(
          "km",
          "km",
          adapt
            ? "Foot distance plus half of recorded downhill distance"
            : "Hike and walk distance",
          20,
        ),
      ),
      item(
        "long",
        "Longest outing",
        track(
          "minutes",
          "min",
          adapt
            ? "Longest foot outing or recorded downhill timer minutes"
            : "Longest foot outing timer minutes",
          120,
          20,
        ),
        track(
          "ascent",
          "m",
          adapt
            ? "Ascent credit from that same outing"
            : "Ascent of the longest foot outing",
          500,
        ),
      ),
      item(
        "other",
        "Additional outings",
        track(
          "count",
          "count",
          adapt
            ? "Each other foot or recorded downhill outing counts once"
            : "Additional foot outings",
          2,
        ),
        track(
          "minutes",
          "min",
          adapt
            ? "Other foot timer minutes or one 75-minute snowboard substitute"
            : "Additional foot timer minutes",
          150,
        ),
      ),
      item(
        "hr",
        "Easy HR",
        track(
          "minutes",
          "min",
          adapt
            ? "Supported Z1+Z2 inside recorded downhill run windows"
            : "Foot outing file Z1+Z2",
          10,
        ),
      ),
      item(
        "strength",
        "Strength",
        track("minutes", "min", "Strength timer minutes", 30),
      ),
      item(
        "calories",
        "Calories",
        track("kcal", "kcal", "Whole-activity calories", 1600),
      ),
      item(
        "mobility",
        "Mobility",
        track("minutes", "min", "Mobility timer minutes", 30),
      ),
    ],
  };
}

const tables = [
  "weekly_artifact",
  "weekly_kpi",
  "weekly_kpi_track",
  "weekly_kpi_recipe",
  "weekly_kpi_measurement",
];
let db: Database.Database;
function snapshot() {
  return tables.map((table) =>
    db.prepare(`select * from ${table} order by 1,2`).all(),
  );
}

function seedActivities(week: string) {
  const epoch = Date.parse(week);
  const id = (name: string) => `${week}-${name}`;
  const activity = db.prepare(
    "insert into activity(id,garmin_id,sport,started_at,duration_sec,distance_meters,elevation_gain_meters,calories) values (?,?,?,?,?,?,?,?)",
  );
  activity.run(
    id("hike"),
    id("hike"),
    "hiking",
    epoch + 60000,
    5400,
    4000,
    450,
    300,
  );
  activity.run(
    id("win"),
    id("win"),
    "resort_snowboarding",
    epoch + 120000,
    21000,
    40000,
    8000,
    650,
  );
  activity.run(
    id("other"),
    id("other"),
    "resort_snowboarding",
    epoch + 180000,
    12000,
    14000,
    6000,
    400,
  );
  activity.run(
    id("unrecorded"),
    id("unrecorded"),
    "resort_snowboarding",
    epoch + 240000,
    45000,
    45000,
    10000,
    100,
  );
  activity.run(
    id("strength"),
    id("strength"),
    "strength_training",
    epoch + 300000,
    1800,
    null,
    null,
    150,
  );
  const split = db.prepare(
    "insert into activity_snow_split(garmin_id,split_key,message_index,source_order,split_type,timer_seconds,distance_meters,descent_meters,start_time,end_time,fetched_at) values (?,?,?,?,?,?,?,?,?,?,1)",
  );
  const iso = (sec: number) =>
    new Date(epoch + 600000 + sec * 1000).toISOString();
  split.run(
    id("win"),
    "index:0",
    0,
    0,
    "run",
    7200,
    12000,
    2000,
    iso(0),
    iso(90),
  );
  split.run(
    id("win"),
    "index:1",
    1,
    1,
    "lift",
    14400,
    40000,
    4000,
    iso(90),
    iso(180),
  );
  split.run(
    id("other"),
    "index:0",
    0,
    0,
    "run",
    2400,
    4000,
    900,
    iso(200),
    iso(290),
  );
  const samples = db.prepare(
    "insert into activity_stream_point(garmin_id,elapsed_sec,timestamp,heart_rate) values (?,?,?,?)",
  );
  for (const [sec, bpm] of [
    [0, 110],
    [20, 120],
    [40, null],
    [50, 130],
    [70, 130],
    [90, 115],
    [110, 115],
    [130, 115],
    [150, 115],
    [170, 115],
  ])
    samples.run(id("win"), sec, iso(sec!), bpm);
  const zones = db.prepare(
    "insert into activity_hr_zone_time(garmin_id,zone,fetched_at,source,status,seconds,source_lower_bpm,source_total_seconds) values (?,?,1,'garmin_official_fit','available',?,?,?)",
  );
  for (const activityId of [id("win"), id("other"), id("hike")])
    for (let zone = 1; zone <= 5; zone++)
      zones.run(
        activityId,
        zone,
        activityId === id("hike") ? 300 : 3000,
        80 + zone * 20,
        activityId === id("hike") ? 1500 : 15000,
      );
}

async function setup() {
  const { getDatabase } = await import("../src/lib/db/connection");
  db = getDatabase();
  const { createKpiRecipeExecution } =
    await import("../src/lib/ai/analytics/recipe-execution");
  const actual = createKpiRecipeExecution();
  let afterRun: (() => void) | undefined;
  let now = new Date("2026-11-04T12:00:00Z");
  let id = 0;
  let activeTurn = true;
  const nextId = () => `authored-${++id}`;
  const store = {
    ...createWeeklyStore(() => db),
    isCurrentTurn: () => activeTurn,
  };
  const execution: KpiMeasurementExecution = {
    ...actual,
    async run(recipes, window) {
      const run = await actual.run(recipes, window);
      afterRun?.();
      return run;
    },
  };
  const weekly = createWeekly(store, () => now, nextId);
  const measurements = createKpiMeasurements(
    store,
    execution,
    () => now,
    nextId,
  );
  for (const weekStart of [previous, current]) {
    seedActivities(weekStart);
    weekly.save(
      [
        {
          weekStart,
          kind: "plan",
          title: "Authored week",
          contentMarkdown: "Hiking and strength.",
        },
      ],
      turn,
      [weekly.read(weekStart)],
      [{ weekStart, commitment: commitment() }],
      [weekly.readKpis(weekStart)],
    );
  }
  now = new Date("2026-11-11T12:00:00Z");
  for (const inputs of [oldFoot, retained])
    expect(
      await measurements.saveRecipes(current, inputs, turn, [
        weekly.readKpis(current),
      ]),
    ).toMatchObject({ status: "saved" });
  await measurements.refresh("UTC", previous);
  const prior = weekly.readKpis(current);
  const document = weekly.read(current);
  const ports = { weekly, measurements } as unknown as TrainerToolPorts;
  return {
    store,
    weekly,
    prior,
    document,
    ports,
    onRun: (cb: () => void) => {
      afterRun = cb;
    },
    supersede: () => {
      activeTurn = false;
    },
    save: (recipes = replacement, read: KpiRead = prior) =>
      executeTrainerTool(
        {
          toolName: "saveWeeklyDocuments",
          context: new TrainerToolExecutionContext(),
          index: 1,
          weeklyTurn: turn,
          weeklySnapshots: [document],
          kpiSnapshots: [read],
          input: {
            changes: [
              {
                weekStart: current,
                kind: "plan",
                title: "Authored week",
                contentMarkdown:
                  "Recorded downhill runs can substitute; keep the other goals.",
              },
            ],
            kpiChanges: [{ weekStart: current, commitment: commitment(true) }],
            ...(recipes.length ? { recipes } : {}),
          },
        },
        ports,
      ),
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv(
    "DATABASE_PATH",
    join(testTempDirectory("verified-weekly-scoring-"), "authored.sqlite"),
  );
});
afterEach(() => {
  db?.close();
  vi.unstubAllEnvs();
});

function actual(read: KpiRead, concept: string, key: string) {
  const item = read.sets
    .find((set) => set.id === read.latestPlanSetId)
    ?.items.find((value) => value.conceptId === concept);
  return kpiActual(
    read,
    concept,
    item!.tracks.find((value) => value.key === key)!,
  );
}

describe("verified weekly scoring edits", () => {
  it("publishes the authored snowboard/hike adaptation and its covered points together on the original series", async () => {
    const { prior, weekly, save, store, onRun } = await setup();
    expect(actual(prior, "distance", "km")?.value).toBe(4);
    expect(actual(prior, "hr", "minutes")?.value).toBe(10);
    const old = snapshot();
    const oldWeek = weekly.readKpis(previous);
    const priorHistory = store.readKpis(current)!;
    onRun(() => expect(snapshot()).toEqual(old));
    const result = await save();
    expect(result).toMatchObject({
      status: "succeeded",
      result: {
        verifiedScoringEdit: true,
        weekTotals: [
          { status: "available", available: 100, provisional: true },
        ],
        coverage: expect.arrayContaining([
          { conceptId: "hr", status: "incomplete", unknownTracks: [] },
        ]),
      },
    });
    expect(result.summary).toContain("Imported evidence is incomplete for hr");
    const read = weekly.readKpis(current);
    expect(kpiWeekTotal(read).total).toBeCloseTo(73 + 1 / 3);
    for (const [concept, key, value] of [
      ["distance", "km", 12],
      ["long", "minutes", 120],
      ["long", "ascent", 300],
      ["other", "count", 2],
      ["other", "minutes", 165],
      ["strength", "minutes", 30],
      ["calories", "kcal", 1600],
      ["mobility", "minutes", 0],
    ] as const)
      expect(actual(read, concept, key)).toMatchObject({
        value,
        source: "measured",
        stale: false,
      });
    expect(actual(read, "mobility", "minutes")).toMatchObject({
      empty: true,
      incomplete: false,
    });
    expect(actual(read, "hr", "minutes")).toMatchObject({
      value: 80 / 60,
      incomplete: true,
      empty: false,
    });
    expect(
      read.points?.tracks.find((row) => row.itemId === "hr"),
    ).toMatchObject({ amount: 80 / 60, reason: "Measurement incomplete" });
    expect(weekly.read(current).record?.latest?.contentMarkdown).toMatch(
      /Recorded downhill/,
    );
    expect(read.latestPlanSetId).not.toBe(prior.latestPlanSetId);
    expect(read.originalId).toBe(prior.originalId);
    expect(store.readKpis(current)?.sets.slice(0, -1)).toEqual(
      priorHistory.sets,
    );
    expect(store.readKpis(current)?.assessments).toEqual(
      priorHistory.assessments,
    );
    expect(weekly.readKpis(previous)).toEqual(oldWeek);
    const progress = weekly.progress(previous, current, 2);
    expect(
      progress.weeks.map(({ kpis }) =>
        kpis.sets[0].items.map((item) => [
          item.conceptId,
          item.tracks.map((t) => t.key),
        ]),
      ),
    ).toEqual([
      prior.sets[0].items.map((item) => [
        item.conceptId,
        item.tracks.map((t) => t.key),
      ]),
      prior.sets[0].items.map((item) => [
        item.conceptId,
        item.tracks.map((t) => t.key),
      ]),
    ]);
    expect(read.measured?.concepts.strength).toEqual(
      prior.measured?.concepts.strength,
    );
    expect(snapshot()[2]).toEqual(old[2]);
  });

  it("keeps unsupported downhill HR unknown and separate from genuine empty selections", async () => {
    const { weekly, save } = await setup();
    db.prepare("delete from activity_stream_point where garmin_id=?").run(
      `${current}-win`,
    );
    const result = await save();
    expect(result).toMatchObject({
      status: "succeeded",
      result: {
        coverage: expect.arrayContaining([
          { conceptId: "hr", status: "incomplete", unknownTracks: ["minutes"] },
        ]),
        weekTotals: [
          {
            status: "partial",
            total: 72,
            available: 100,
            missing: [{ kpi: "Easy HR", trackKey: "minutes" }],
          },
        ],
      },
    });
    const read = weekly.readKpis(current);
    expect(actual(read, "hr", "minutes")).toMatchObject({
      value: null,
      incomplete: true,
      empty: false,
    });
    expect(actual(read, "mobility", "minutes")).toMatchObject({
      value: 0,
      incomplete: false,
      empty: true,
    });
  });

  it("rejects a missing recipe before writing and allows the corrected combined input", async () => {
    const { save } = await setup();
    const old = snapshot();
    await expect(save([])).resolves.toMatchObject({
      status: "rejected",
      reason: "live_scoring_recipe_required",
      correctionAllowed: true,
    });
    expect(snapshot()).toEqual(old);
    await expect(save()).resolves.toMatchObject({ status: "succeeded" });
  });

  it("refuses if the preceding-window recipe fails even though the target-window outputs are valid", async () => {
    const { save } = await setup();
    const old = snapshot();
    const conditionalSql = `select case when :week_start_ms=${Date.parse(previous)} then 'bad' else count(*) end as km from activity where ${timeFilter}`;
    await expect(
      save([
        formula("distance", ["km"], conditionalSql),
        ...replacement.slice(1),
      ]),
    ).resolves.toMatchObject({
      status: "rejected",
      reason: "recipe_verification_failed",
      summary: expect.stringContaining(previous),
    });
    expect(snapshot()).toEqual(old);
  });

  it("preserves all five tables on a late SQLite abort and does not offer a repeat", async () => {
    const { save } = await setup();
    const old = snapshot();
    db.exec(
      "create trigger reject_verified_write before insert on weekly_kpi_measurement begin select raise(abort, 'authored rollback'); end",
    );
    const result = await save();
    expect(result).toMatchObject({
      status: "failed",
      reason: "weekly_persistence_uncertain",
    });
    expect(result).not.toHaveProperty("correctionAllowed");
    expect(snapshot()).toEqual(old);
  });

  it("detects a late stream-only input change outside the bounded window hash", async () => {
    const { save, onRun } = await setup();
    const old = snapshot();
    let changed = false;
    onRun(() => {
      if (changed) return;
      changed = true;
      db.prepare(
        "update activity_stream_point set heart_rate=150 where garmin_id=? and elapsed_sec=0",
      ).run(`${current}-win`);
    });
    await expect(save()).resolves.toMatchObject({
      status: "rejected",
      reason: "measurement_basis_changed",
    });
    expect(snapshot()).toEqual(old);
  });

  it("keeps a concurrently committed recipe but writes none of the proposed edit", async () => {
    const { save, onRun, store } = await setup();
    let competing: ReturnType<typeof snapshot> | undefined;
    onRun(() => {
      if (competing) return;
      const recipe = store
        .currentRecipes()
        .find((item) => item.conceptId === "long")!;
      store.saveRecipe({ ...recipe, version: recipe.version + 1 });
      competing = snapshot();
    });
    await expect(save()).resolves.toMatchObject({
      status: "rejected",
      reason: "recipe_changed_read_again",
    });
    expect(snapshot()).toEqual(competing);
  });

  it("blocks both a stale read and a superseded turn without saving or offering a stale turn correction", async () => {
    const { save, onRun, prior, supersede } = await setup();
    const old = snapshot();
    await expect(
      save(replacement, { ...prior, revision: "obsolete" }),
    ).resolves.toMatchObject({
      status: "rejected",
      reason: "prior_complete_kpi_read_required",
    });
    onRun(supersede);
    const stopped = await save();
    expect(stopped).toMatchObject({
      status: "rejected",
      reason: "weekly_turn_superseded",
    });
    expect(stopped).not.toHaveProperty("correctionAllowed");
    expect(snapshot()).toEqual(old);
  });

  it("carries forward unrelated scorecard overrides, patches or clears one subtitle with setId=new and rolls back on failure", async () => {
    const { weekly, store, ports, document } = await setup();
    const initialState = store.readKpis(current)!;
    const priorSetId = initialState.latestId!;
    const legacyCaloriesSuffix = "long legacy wording ".repeat(3);
    const initialPresentation = {
      setId: priorSetId,
      tracks: [
        {
          itemId: "distance",
          conceptId: "distance",
          trackKey: "km",
          unitLabel: "credits",
          explanation: "Foot distance only.",
        },
        {
          itemId: "long",
          conceptId: "long",
          trackKey: "ascent",
          unitLabel: "ascent credits",
          explanation: "Foot ascent on longest outing.",
        },
        {
          itemId: "strength",
          conceptId: "strength",
          trackKey: "minutes",
          unitLabel: false as const,
          explanation: "Unrelated strength timer.",
        },
        {
          itemId: "calories",
          conceptId: "calories",
          trackKey: "kcal",
          unitLabel: legacyCaloriesSuffix,
        },
      ],
    };
    store.saveKpis(current, {
      ...initialState,
      presentations: [structuredClone(initialPresentation)],
    });
    const readBefore = weekly.readKpis(current);
    const beforeTables = snapshot();
    const oldPrevious = weekly.readKpis(previous);

    const runLiveSave = (
      presentation: Record<string, unknown> | undefined,
      recipes = replacement,
    ) =>
      executeTrainerTool(
        {
          toolName: "saveWeeklyDocuments",
          context: new TrainerToolExecutionContext(),
          index: 1,
          weeklyTurn: turn,
          weeklySnapshots: [document],
          kpiSnapshots: [readBefore],
          input: {
            changes: [
              {
                weekStart: current,
                kind: "plan",
                title: "Authored week",
                contentMarkdown:
                  "Recorded downhill runs can substitute; keep the other goals.",
              },
            ],
            kpiChanges: [
              {
                weekStart: current,
                commitment: commitment(true),
                ...(presentation ? { presentation } : {}),
              },
            ],
            recipes,
          },
        } as Parameters<typeof executeTrainerTool>[0],
        ports,
      );

    await expect(
      runLiveSave({
        setId: priorSetId,
        tracks: [
          {
            itemId: "distance",
            conceptId: "distance",
            trackKey: "km",
            explanation: "Updated.",
          },
        ],
      }),
    ).resolves.toMatchObject({
      status: "rejected",
      reason: "unknown_kpi_presentation_set",
      correctionAllowed: true,
    });
    expect(snapshot()).toEqual(beforeTables);

    const failingSql = `select case when :week_start_ms=${Date.parse(previous)} then 'bad' else count(*) end as km from activity where ${timeFilter}`;
    await expect(
      runLiveSave(
        {
          setId: "new",
          tracks: [
            {
              itemId: "distance",
              conceptId: "distance",
              trackKey: "km",
              explanation: "Foot km plus half of recorded downhill km.",
            },
          ],
        },
        [formula("distance", ["km"], failingSql), ...replacement.slice(1)],
      ),
    ).resolves.toMatchObject({
      status: "rejected",
      reason: "recipe_verification_failed",
    });
    expect(snapshot()).toEqual(beforeTables);

    const saved = await runLiveSave({
      setId: "new",
      tracks: [
        {
          itemId: "distance",
          conceptId: "distance",
          trackKey: "km",
          explanation: "Foot km plus half of recorded downhill km.",
        },
        {
          itemId: "long",
          conceptId: "long",
          trackKey: "ascent",
          explanation: null,
        },
      ],
    });
    expect(saved).toMatchObject({
      status: "succeeded",
      result: { verifiedScoringEdit: true },
    });
    expect(saved.summary).toContain(
      `Saved the ${current} scoring change and scorecard presentation with verified calculations.`,
    );
    const updated = weekly.readKpis(current);
    expect(updated.latestPlanSetId).not.toBe(priorSetId);
    expect(updated.presentation).toEqual({
      setId: updated.latestPlanSetId,
      tracks: [
        initialPresentation.tracks[2],
        initialPresentation.tracks[3],
        {
          itemId: "distance",
          conceptId: "distance",
          trackKey: "km",
          unitLabel: "credits",
          explanation: "Foot km plus half of recorded downhill km.",
        },
        {
          itemId: "long",
          conceptId: "long",
          trackKey: "ascent",
          unitLabel: "ascent credits",
        },
      ],
    });
    expect(weekly.readKpis(current, priorSetId).presentation).toEqual(
      initialPresentation,
    );
    expect(kpiWeekTotal(updated).total).toBeCloseTo(73 + 1 / 3);
    expect(weekly.readKpis(previous)).toEqual(oldPrevious);
    expect(snapshot()[2]).toEqual(beforeTables[2]);
  });
});
