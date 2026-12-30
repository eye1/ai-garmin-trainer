import type Database from "better-sqlite3";
import type {
  WeeklyKpis,
  KpiSet,
  KpiAssessment,
} from "../../src/lib/weekly/kpi-contracts";
import {
  weeklyCalendar,
  addDays,
  weekInterval,
} from "../../src/lib/weekly/calendar";

function authoredWeeklyKpis(now = new Date()): WeeklyKpis {
  const savedAt = "2026-11-01T12:00:00.000Z";
  const original: KpiSet = {
    id: "T0319-original",
    origin: "planned",
    savedAt,
    provenance: "T0319 authored synthetic agreement",
    items: [
      {
        id: "sessions",
        conceptId: "authored-sessions",
        label: "T0319 authored sessions",
        definition: "Fictional selected outdoor sessions",
        selection:
          "Count and duration describe the same sessions; no duplicate credit",
        evidenceRequired: "Authored user report, not Garmin verification",
        scoring:
          "Per-measurement allocations agreed with the user; full achievement is 100 points",
        tracks: [
          {
            key: "count",
            kind: "numeric",
            unit: "sessions",
            meaning: "Selected session count",
            target: { comparator: "at-least", value: 3 },
            availablePoints: 60,
          },
          {
            key: "duration",
            kind: "numeric",
            unit: "minutes",
            meaning: "Selected session duration",
            target: { comparator: "at-least", value: 90 },
            availablePoints: 40,
          },
        ],
      },
    ],
  };
  const adapted: KpiSet = JSON.parse(JSON.stringify(original));
  adapted.id = "T0319-adapted";
  adapted.origin = "adaptation";
  adapted.items[0].tracks[0].target!.value = 5;
  adapted.items[0].tracks[0].availablePoints = 50;
  adapted.items[0].tracks[1].availablePoints = 30;
  const assessment: KpiAssessment = {
    setId: original.id,
    revision: "T0319-assessment",
    savedAt,
    asOf: now.toISOString(),
    status: "provisional",
    totalPoints: 112.5,
    explanation:
      "Authored explained extra credit; unsupported portions remain visible",
    items: [
      {
        itemId: "sessions",
        actuals: [
          { trackKey: "count", value: 4, awardedPoints: 60 },
          { trackKey: "duration", value: null, awardedPoints: 40 },
        ],
        explanation: "Authored model interpretation, not automatic attainment",
        status: "provisional",
        evidence: {
          origin: "user-report",
          references: ["T0319 synthetic report"],
          qualification: "Qualification remains provisional",
          limitations: "Duration unavailable, not zero",
        },
      },
    ],
    extras: [
      {
        label: "Authored additional work",
        points: 12.5,
        explanation: "Authored relevant partial credit without double counting",
        evidence: {
          origin: "model-interpretation",
          references: ["T0319 synthetic report"],
          qualification: "Explained relevance",
          limitations: "Not fresh Garmin evidence",
        },
      },
    ],
  };
  return {
    revision: "T0319-state",
    timeZone: "UTC",
    originalId: original.id,
    latestId: adapted.id,
    reviewDefinedId: null,
    sets: [original, adapted],
    assessments: [assessment],
  };
}
function authoredAssessedLatestKpis(now = new Date()): WeeklyKpis {
  const state = authoredWeeklyKpis(now);
  const latest = structuredClone(state.assessments[0]);
  latest.setId = state.latestId!;
  latest.revision = "T0321-latest-assessment";
  latest.items[0].actuals[0].awardedPoints = 50;
  latest.items[0].actuals[1].awardedPoints = 30;
  state.sets
    .find((set) => set.id === state.latestId)!
    .items[0].tracks.push({
      key: "condition",
      kind: "qualifying",
      unit: "qualification",
      meaning: "Authored saved condition, not a separate numeric measurement.",
      target: { comparator: "equal", value: true },
    });
  latest.items[0].actuals.push({ trackKey: "condition", value: true });
  const context: KpiSet["items"][number] = {
    id: "context",
    conceptId: "authored-context",
    label: "T0321 authored context",
    definition: "Independent fictional monitoring values",
    selection: "Authored context only, never a scored allocation",
    evidenceRequired: "Authored synthetic input",
    scoring: "",
    tracks: [
      {
        key: "load",
        kind: "numeric",
        unit: "index",
        meaning: "Authored monitoring index A",
        target: null,
      },
      {
        key: "recovery",
        kind: "numeric",
        unit: "index",
        meaning: "Authored monitoring index B",
        target: null,
      },
    ],
  };
  state.sets.find((set) => set.id === state.latestId)!.items.push(context);
  latest.items.push({
    itemId: context.id,
    actuals: [
      { trackKey: "load", value: 7.5 },
      { trackKey: "recovery", value: null },
    ],
    explanation: "Context is not scored",
    status: "provisional",
    evidence: structuredClone(latest.items[0].evidence),
  });
  state.assessments.push(latest);
  return state;
}
const OUTING_MEANING = "Longest authored outing";
export function seedWeeklyKpis(
  db: Database.Database,
  automatic = false,
  upcoming = true,
  now = new Date(),
) {
  const week = weeklyCalendar(
    now,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  ).weekStart;
  const state = authoredAssessedLatestKpis(now);
  if (automatic) {
    const track = state.sets[1].items[0].tracks[1];
    track.pointsRule = { kind: "proportional" };
    track.requiresCondition = "condition";
    state.assessments[1].items[0].actuals[1].awardedPoints = null;
    const scored = (id: string, label: string, meaning: string) => ({
      id,
      conceptId: `authored-${id}`,
      label,
      tracks: [
        {
          key: "longest",
          kind: "numeric" as const,
          unit: "minutes",
          meaning,
          target: { comparator: "at-least" as const, value: 150 },
          availablePoints: 10,
          pointsRule: { kind: "proportional" as const },
        },
      ],
    });
    state.sets[1].items.splice(
      1,
      0,
      scored("outing", "T0418 authored outing", OUTING_MEANING),
      scored("unmeasured", "T0418 authored unmeasured", "Unmeasured authored"),
    );
  }
  const note = {
    title: "T0321 authored plan",
    contentMarkdown:
      "Independently authored coaching notes: keep sessions comfortable and take breaks when needed.",
    revision: "T0321-plan",
    savedAt: now.toISOString(),
  };
  const record = {
    weekStart: week,
    timeZone: "UTC",
    revision: "T0321-narrative",
    original: {
      ...note,
      revision: "T0321-original",
      contentMarkdown:
        "Earlier authored notes remain stored, not a competing report.",
    },
    latest: note,
    review: {
      ...note,
      title: "T0321 authored review",
      contentMarkdown:
        "Authored review notes: saved evidence remains provisional.",
      asOf: now.toISOString(),
      planRevision: note.revision,
    },
  };
  state.sets[0].planRevision = record.original.revision;
  state.sets[1].planRevision = record.latest.revision;
  db.prepare("insert into weekly_artifact values (?,?)").run(
    week,
    JSON.stringify(record),
  );
  db.prepare("insert into weekly_kpi values (?,?)").run(
    week,
    JSON.stringify(state),
  );
  if (upcoming) {
    db.prepare("insert into weekly_artifact values (?,?)").run(
      addDays(week, 7),
      JSON.stringify({ ...record, weekStart: addDays(week, 7) }),
    );
    db.prepare("insert into weekly_kpi values (?,?)").run(
      addDays(week, 7),
      JSON.stringify({ ...state, assessments: [] }),
    );
  }
  const previous = JSON.parse(JSON.stringify(state)) as WeeklyKpis;
  previous.revision = "T0319-previous";
  previous.latestId = previous.originalId;
  previous.sets = [previous.sets[0]];
  previous.sets[0].planRevision = "T0321-previous-plan";
  const previousNote = { ...note, revision: "T0321-previous-plan" };
  db.prepare("insert into weekly_artifact values (?,?)").run(
    addDays(week, -7),
    JSON.stringify({
      ...record,
      weekStart: addDays(week, -7),
      original: previousNote,
      latest: previousNote,
      review: { ...record.review, planRevision: previousNote.revision },
    }),
  );
  previous.assessments = [previous.assessments[0]];
  previous.assessments[0].items[0].actuals[0].value = 0;
  previous.assessments[0].items[0].actuals[0].awardedPoints = 0;
  previous.assessments[0].items[0].actuals[1].awardedPoints = 0;
  previous.assessments[0].extras = [];
  previous.assessments[0].totalPoints = 0;
  db.prepare("insert into weekly_kpi values (?,?)").run(
    addDays(week, -7),
    JSON.stringify(previous),
  );
  const earlier = structuredClone(previous);
  earlier.revision = "T0321-earlier-saved-score";
  earlier.assessments[0].totalPoints = 37.5;
  earlier.assessments[0].items[0].actuals[0].awardedPoints = 25;
  earlier.assessments[0].items[0].actuals[1].awardedPoints = 0;
  earlier.assessments[0].items[0].actuals[0].value = 1;
  earlier.assessments[0].extras = structuredClone(state.assessments[0].extras);
  earlier.sets[0].items[0].tracks[0].meaning =
    "Selected session count, gated by authored qualification";
  db.prepare("insert into weekly_kpi values (?,?)").run(
    addDays(week, -21),
    JSON.stringify(earlier),
  );
  const unassessed = structuredClone(state);
  unassessed.revision = "T0321-latest-unassessed";
  unassessed.assessments = [unassessed.assessments[0]];
  db.prepare("insert into weekly_kpi values (?,?)").run(
    addDays(week, -14),
    JSON.stringify(unassessed),
  );
  seedMeasurementRecipe(db, week, automatic);
}

const AUTHORED_RECIPE_SQL =
  "select count(*) as count, sum(duration_sec) / 60.0 as duration from activity where sport in ('hiking','walking') and started_at >= :week_start_ms and started_at < :week_end_ms";
function seedMeasurementRecipe(
  db: Database.Database,
  week: string,
  automatic: boolean,
) {
  const signature = (unit: string, meaning: string) =>
    JSON.stringify(["numeric", unit, meaning]);
  db.prepare(
    "insert into weekly_kpi_recipe(concept_id,version,recipe_json) values (?,?,?)",
  ).run(
    "authored-sessions",
    1,
    JSON.stringify({
      conceptId: "authored-sessions",
      version: 1,
      sql: AUTHORED_RECIPE_SQL,
      tracks: [
        {
          key: "count",
          signature: signature("sessions", "Selected session count"),
        },
        {
          key: "duration",
          signature: signature("minutes", "Selected session duration"),
        },
      ],
      savedAt: "2026-11-01T12:00:00.000Z",
    }),
  );
  if (automatic)
    db.prepare(
      "insert into weekly_kpi_recipe(concept_id,version,recipe_json) values (?,?,?)",
    ).run(
      "authored-outing",
      1,
      JSON.stringify({
        conceptId: "authored-outing",
        version: 1,
        sql: "select max(duration_sec) / 60.0 as longest from activity where sport in ('hiking','walking') and duration_sec >= 18000 and started_at >= :week_start_ms and started_at < :week_end_ms",
        tracks: [
          {
            key: "longest",
            signature: signature("minutes", OUTING_MEANING),
          },
        ],
        savedAt: "2026-11-01T12:00:00.000Z",
      }),
    );
  const start = Date.parse(weekInterval(week, "UTC").from);
  const insert = db.prepare(
    "insert into activity(id,garmin_id,name,sport,started_at,local_date,duration_sec,elevation_gain_meters) values (?,?,?,?,?,?,?,?)",
  );
  insert.run(
    "T0328-a",
    "T0328-a",
    "Authored hike",
    "hiking",
    start + 60_000,
    week,
    4500,
    300,
  );
  insert.run(
    "T0328-b",
    "T0328-b",
    "Authored walk",
    "walking",
    start + 120_000,
    week,
    4500,
    50,
  );
  insert.run(
    "T0337-previous",
    "T0337-previous",
    "Authored previous hike",
    "hiking",
    Date.parse(weekInterval(addDays(week, -7), "UTC").from) + 60_000,
    addDays(week, -7),
    6480,
    432,
  );
}

export function seedWeeklyComparison(db: Database.Database, now = new Date()) {
  seedWeeklyKpis(db, false, true, now);
  const week = weeklyCalendar(
    now,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  ).weekStart;
  const { state_json } = db
    .prepare("select state_json from weekly_kpi where week_start = ?")
    .get(week) as { state_json: string };
  const current = JSON.parse(state_json) as WeeklyKpis;
  const latest = current.sets.find(({ id }) => id === current.latestId)!;
  latest.savedAt = now.toISOString();
  const [count, duration] = latest.items[0].tracks;
  count.pointsRule = { kind: "proportional" };
  count.meaning = "Selected hiking, walking and snowboard session count";
  duration.meaning = "Selected hiking, walking and snowboard timer Time";
  duration.pointsRule = { kind: "proportional" };
  duration.requiresCondition = "condition";
  const sleep = {
    key: "days",
    kind: "numeric" as const,
    unit: "days",
    meaning: "Days with recorded sleep detail",
    target: { comparator: "at-least" as const, value: 7 },
    availablePoints: 20,
    pointsRule: { kind: "proportional" as const },
  };
  latest.items.push({
    id: "sleep-days",
    conceptId: "authored-sleep",
    label: "Authored sleep days",
    tracks: [sleep],
  });
  const manual = latest.items.find(({ id }) => id === "context")!.tracks[0];
  manual.availablePoints = 5;
  count.availablePoints = 45;
  count.target!.value = 3;
  db.prepare("update weekly_kpi set state_json = ? where week_start = ?").run(
    JSON.stringify(current),
    week,
  );
  const recipe = db.prepare("insert into weekly_kpi_recipe values (?,?,?)");
  const save = (
    conceptId: string,
    version: number,
    sql: string,
    tracks: KpiSet["items"][number]["tracks"],
  ) =>
    recipe.run(
      conceptId,
      version,
      JSON.stringify({
        conceptId,
        version,
        sql,
        savedAt: latest.savedAt,
        tracks: tracks.map(({ key, kind, unit, meaning }) => ({
          key,
          signature: JSON.stringify([kind, unit, meaning]),
        })),
      }),
    );
  const sql =
    "select count(*) as count, sum(duration_sec) / 60.0 as duration, count(*) - count(duration_sec) as missing_source from activity where sport in ('hiking','walking','snowboarding') and started_at >= :week_start_ms and started_at < :week_end_ms";
  save("authored-sessions", 2, sql, [count, duration]);
  save("authored-sessions", 3, sql, [
    { ...count, meaning: "Different selection; not compatible" },
    duration,
  ]);
  save(
    "authored-sleep",
    1,
    "select count(distinct date) as days from daily_sleep_detail where date >= date(:week_start_ms/1000, 'unixepoch') and date < date(:week_end_ms/1000, 'unixepoch')",
    [sleep],
  );
  const activity = db.prepare(
    "insert into activity(id,garmin_id,name,sport,started_at,local_date,duration_sec) values (?,?,?,?,?,?,?)",
  );
  for (const [offset, sport, seconds] of [
    [7, "snowboarding", null],
    [14, "snowboarding", 3600],
    [21, "walking", 7200],
  ] as const) {
    const id = `T0510-${offset}`;
    activity.run(
      id,
      id,
      "Authored comparison activity",
      sport,
      Date.parse(`${addDays(week, -offset)}T12:00:00Z`),
      addDays(week, -offset),
      seconds,
    );
  }
  const coverage = db.prepare(
    "insert into garmin_data_coverage values ('sleep','date',?,'empty',null,?)",
  );
  for (let day = 0; day < 7; day++)
    coverage.run(addDays(week, -28 + day), now.getTime());
}
