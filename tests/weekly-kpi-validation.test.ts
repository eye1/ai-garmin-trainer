import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { trainerToolInputSchemas } from "../src/lib/ai/tool-contracts";
import { migrateDatabase } from "../src/lib/db/migrations";
import { createWeeklyStore } from "../src/lib/db/weekly-repository";
import { createWeekly } from "../src/lib/weekly/application";
import type { KpiChange } from "../src/lib/weekly/kpi-contracts";
import { WeeklyValidationError } from "../src/lib/weekly/validation-error";

const now = new Date("2026-11-30T12:00:00Z");
const week = "2026-11-30";
const turn = {
  conversationId: "authored",
  turnId: "user",
  previousAssistantId: null,
  timeZone: "UTC",
};
let db: Database.Database;
let app: ReturnType<typeof createWeekly>;
let id = 0;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const item = (n: number): Json => ({
  id: `item-${n}`,
  conceptId: `concept-${n}`,
  label: `Authored ${n}`,
  tracks: [
    {
      key: "minutes",
      kind: "numeric",
      unit: "min",
      meaning: `Duration ${n}`,
      target: { comparator: "at-least", value: 60 },
      availablePoints: 10,
    },
    {
      key: "condition",
      kind: "qualifying",
      unit: "yes/no",
      meaning: `Condition ${n}`,
      target: { comparator: "equal", value: true },
    },
  ],
});
const actuals = (): Json[] => [
  { trackKey: "minutes", value: 60, awardedPoints: 10 },
  { trackKey: "condition", value: true },
];
const result = (n: number): Json => ({
  itemId: `item-${n}`,
  status: "supported",
  actuals: actuals(),
  evidence: { origin: "garmin", references: [] },
});
function base(): Json {
  return {
    weekStart: week,
    commitment: { origin: "planned", items: [item(1), item(2)] },
    assessments: [
      {
        setId: "new",
        asOf: "2026-11-30T11:00:00.000Z",
        status: "supported",
        totalPoints: 20,
        extras: [],
        items: [result(1), result(2)],
      },
    ],
  };
}

beforeEach(() => {
  db = new Database(":memory:");
  migrateDatabase(db);
  id = 0;
  db.prepare(
    "insert into conversation(id,title,created_at,updated_at) values ('authored','Authored',1,1)",
  ).run();
  db.prepare(
    "insert into message(id,conversation_id,role,content,created_at) values ('user','authored','user','Authored task',1)",
  ).run();
  app = createWeekly(
    createWeeklyStore(() => db),
    () => now,
    () => `kpi-${++id}`,
  );
});
afterEach(() => db.close());

function rejection(change: Json): WeeklyValidationError {
  try {
    app.saveKpis(change as KpiChange, turn, [app.readKpis(change.weekStart)]);
  } catch (error) {
    if (error instanceof WeeklyValidationError) return error;
    throw error;
  }
  throw new Error("expected a weekly rejection");
}

it("accepts the baseline change", () => {
  expect(trainerToolInputSchemas.saveWeeklyKpis.safeParse(base()).success).toBe(
    true,
  );
  app.saveKpis(base() as KpiChange, turn, [app.readKpis(week)]);
  expect(app.readKpis(week).assessments).toHaveLength(1);
});

// Each row is a content rule the provider schema cannot (or deliberately does
// not) express. The schema accepts it; the domain refuses it with an exact
// field, code and rule instead of a bare invalid_kpi_content.
const mismatches: Array<
  [string, (change: Json) => void, string, string, string]
> = [
  [
    "duplicate item id",
    (c) => (c.commitment.items[1].id = "item-1"),
    "invalid_kpi_content",
    "commitment.items[1].id",
    "must be unique",
  ],
  [
    "duplicate concept id",
    (c) => (c.commitment.items[1].conceptId = "concept-1"),
    "invalid_kpi_content",
    "commitment.items[1].conceptId",
    "must be unique",
  ],
  [
    "duplicate track key",
    (c) => (c.commitment.items[0].tracks[1].key = "minutes"),
    "invalid_kpi_content",
    "commitment.items[0].tracks[1].key",
    "must be unique",
  ],
  [
    "blank label",
    (c) => (c.commitment.items[0].label = "  "),
    "invalid_kpi_content",
    "commitment.items[0].label",
    "non-blank",
  ],
  [
    "blank unit",
    (c) => (c.commitment.items[0].tracks[0].unit = " "),
    "invalid_kpi_content",
    "commitment.items[0].tracks[0].unit",
    "non-blank",
  ],
  [
    "blank meaning",
    (c) => (c.commitment.items[0].tracks[0].meaning = "\t"),
    "invalid_kpi_content",
    "commitment.items[0].tracks[0].meaning",
    "non-blank",
  ],
  [
    "qualifying target with a non-equal comparator",
    (c) => (c.commitment.items[0].tracks[1].target.comparator = "at-least"),
    "invalid_kpi_content",
    "commitment.items[0].tracks[1].target.comparator",
    'comparator "equal"',
  ],
  [
    "qualifying target with a numeric value",
    (c) => (c.commitment.items[0].tracks[1].target.value = 1),
    "invalid_kpi_content",
    "commitment.items[0].tracks[1].target.value",
    "true or false",
  ],
  [
    "qualifying target with upper",
    (c) => (c.commitment.items[0].tracks[1].target.upper = 2),
    "invalid_kpi_content",
    "commitment.items[0].tracks[1].target.upper",
    "omit upper",
  ],
  [
    "numeric target with a boolean value",
    (c) => (c.commitment.items[0].tracks[0].target.value = true),
    "invalid_kpi_content",
    "commitment.items[0].tracks[0].target.value",
    "finite number",
  ],
  [
    "range target with upper below value",
    (c) =>
      (c.commitment.items[0].tracks[0].target = {
        comparator: "range",
        value: 60,
        upper: 30,
      }),
    "invalid_kpi_content",
    "commitment.items[0].tracks[0].target.upper",
    "at least value (60)",
  ],
  [
    "range target without upper",
    (c) =>
      (c.commitment.items[0].tracks[0].target = {
        comparator: "range",
        value: 60,
      }),
    "invalid_kpi_content",
    "commitment.items[0].tracks[0].target.upper",
    "upper",
  ],
  [
    "non-range target with upper",
    (c) => (c.commitment.items[0].tracks[0].target.upper = 90),
    "invalid_kpi_content",
    "commitment.items[0].tracks[0].target.upper",
    'only "range" uses it',
  ],
  [
    "points on a qualifying track",
    (c) => (c.commitment.items[0].tracks[1].availablePoints = 5),
    "kpi_qualifying_points_unsupported",
    "commitment.items[0].tracks[1].availablePoints",
    "cannot be scored",
  ],
  [
    "proportional rule with an at-most target",
    (c) => {
      const track = c.commitment.items[0].tracks[0];
      track.target.comparator = "at-most";
      track.pointsRule = { kind: "proportional" };
    },
    "invalid_kpi_points_rule",
    "commitment.items[0].tracks[0].target",
    '"at-least" target greater than 0',
  ],
  [
    "threshold rule without a target",
    (c) => {
      const track = c.commitment.items[0].tracks[0];
      track.target = null;
      track.pointsRule = { kind: "threshold" };
    },
    "invalid_kpi_points_rule",
    "commitment.items[0].tracks[0].target",
    "numeric target",
  ],
  [
    "perUnit cap above the allocation",
    (c) =>
      (c.commitment.items[0].tracks[0].pointsRule = {
        kind: "perUnit",
        points: 1,
        cap: 11,
      }),
    "invalid_kpi_points_rule",
    "commitment.items[0].tracks[0].pointsRule.cap",
    "track allocation (10)",
  ],
  [
    "rule on a track without its own points",
    (c) => {
      const track = c.commitment.items[0].tracks[0];
      delete track.availablePoints;
      track.pointsRule = { kind: "proportional" };
    },
    "invalid_kpi_points_rule",
    "commitment.items[0].tracks[0].availablePoints",
    "own availablePoints",
  ],
  [
    "requiresCondition naming a numeric track",
    (c) => {
      const track = c.commitment.items[0].tracks[0];
      track.pointsRule = { kind: "proportional" };
      track.requiresCondition = "minutes";
    },
    "invalid_kpi_condition",
    "commitment.items[0].tracks[0].requiresCondition",
    "qualifying track key",
  ],
  [
    "requiresCondition without a rule",
    (c) => (c.commitment.items[0].tracks[0].requiresCondition = "condition"),
    "invalid_kpi_condition",
    "commitment.items[0].tracks[0].requiresCondition",
    "together with a pointsRule",
  ],
  [
    "assessment missing set items",
    (c) => c.assessments[0].items.pop(),
    "invalid_kpi_content",
    "assessments[0].items",
    "all 2 set items (got 1; missing: item-2)",
  ],
  [
    "assessment repeating an item",
    (c) => (c.assessments[0].items[1].itemId = "item-1"),
    "invalid_kpi_content",
    "assessments[0].items[1].itemId",
    "must be unique",
  ],
  [
    "assessment item for an unknown item",
    (c) => (c.assessments[0].items[1].itemId = "item-9"),
    "unknown_kpi_item",
    "assessments[0].items[1].itemId",
    "use one of: item-1, item-2",
  ],
  [
    "fewer actuals than tracks",
    (c) => c.assessments[0].items[0].actuals.pop(),
    "invalid_kpi_content",
    "assessments[0].items[0].actuals",
    "one actual per track (2: minutes, condition; got 1)",
  ],
  [
    "repeated actual track key",
    (c) => (c.assessments[0].items[0].actuals[1].trackKey = "minutes"),
    "invalid_kpi_content",
    "assessments[0].items[0].actuals[1].trackKey",
    "must be unique",
  ],
  [
    "actual for an unknown track",
    (c) => (c.assessments[0].items[0].actuals[1].trackKey = "other"),
    "unknown_kpi_track",
    "assessments[0].items[0].actuals[1].trackKey",
    "use one of: minutes, condition",
  ],
  [
    "numeric track given a boolean actual",
    (c) => (c.assessments[0].items[0].actuals[0].value = true),
    "incompatible_kpi_actual",
    "assessments[0].items[0].actuals[0].value",
    "finite number or null",
  ],
  [
    "qualifying track given a numeric actual",
    (c) => (c.assessments[0].items[0].actuals[1].value = 3),
    "incompatible_kpi_actual",
    "assessments[0].items[0].actuals[1].value",
    "true, false or null",
  ],
  [
    "scored track without awardedPoints",
    (c) => delete c.assessments[0].items[0].actuals[0].awardedPoints,
    "invalid_kpi_track_award",
    "assessments[0].items[0].actuals[0].awardedPoints",
    "needs awardedPoints",
  ],
  [
    "unscored track with awardedPoints",
    (c) => (c.assessments[0].items[0].actuals[1].awardedPoints = 1),
    "invalid_kpi_track_award",
    "assessments[0].items[0].actuals[1].awardedPoints",
    "must omit awardedPoints",
  ],
  [
    "assessment cutoff in the future",
    (c) => (c.assessments[0].asOf = "2026-12-05T00:00:00.000Z"),
    "invalid_assessment_cutoff",
    "assessments[0].asOf",
    "must not be in the future",
  ],
  [
    "assessment cutoff before the week",
    (c) => (c.assessments[0].asOf = "2026-11-01T00:00:00.000Z"),
    "invalid_assessment_cutoff",
    "assessments[0].asOf",
    "before the start of the week",
  ],
  [
    "whitespace-only evidence qualification",
    (c) => (c.assessments[0].items[0].evidence.qualification = "   "),
    "invalid_kpi_content",
    "assessments[0].items[0].evidence.qualification",
    "non-blank",
  ],
];

describe("schema/validator mismatches name their exact field and rule", () => {
  it.each(mismatches)("%s", (_name, mutate, code, path, rule) => {
    const change = base();
    mutate(change);
    // The provider schema accepts it, so only the domain can explain the refusal.
    expect(
      trainerToolInputSchemas.saveWeeklyKpis.safeParse(change).success,
    ).toBe(true);
    const error = rejection(change);
    expect(error.code).toBe(code);
    expect(error.path).toBe(path);
    expect(error.rule).toContain(rule);
    expect(error.message).toBe(code);
    // Rejected before any write.
    expect(app.readKpis(week).sets).toEqual([]);
  });
});

describe("previous-week adaptation window", () => {
  const previous = "2026-11-23";
  const seed = (assessed = false) => {
    const set = (setId: string, origin: "planned" | "adaptation") => ({
      id: setId,
      origin,
      savedAt: "2026-11-23T08:00:00.000Z",
      items: [item(1)] as never,
    });
    createWeeklyStore(() => db).saveKpis(previous, {
      revision: "seed",
      timeZone: "UTC",
      originalId: "original",
      latestId: "latest",
      reviewDefinedId: null,
      sets: [set("original", "planned"), set("latest", "adaptation")],
      assessments: assessed
        ? [
            {
              setId: "latest",
              revision: "a",
              savedAt: "2026-11-29T08:00:00.000Z",
              asOf: "2026-11-29T08:00:00.000Z",
              status: "supported",
              totalPoints: 10,
              explanation: undefined,
              items: [result(1)] as never,
              extras: [],
            },
          ]
        : [],
    });
  };
  const adapt = (weekStart = previous, origin = "adaptation"): Json => ({
    weekStart,
    commitment: { origin, items: [item(1)] },
  });
  const review = (weekStart: string) =>
    createWeeklyStore(() => db).save({
      weekStart,
      timeZone: "UTC",
      revision: "r",
      original: null,
      latest: null,
      review: {
        title: "Review",
        contentMarkdown: "Reviewed",
        revision: "rr",
        savedAt: "2026-11-29T09:00:00.000Z",
        asOf: "2026-11-29T09:00:00.000Z",
        planRevision: null,
      },
    });

  it("allows an adaptation of an unreviewed, unassessed previous week", () => {
    seed();
    app.saveKpis(adapt() as KpiChange, turn, [app.readKpis(previous)]);
    expect(app.readKpis(previous).availableSets).toHaveLength(3);
  });

  it("allows it through saveWeeklyDocuments.kpiChanges", () => {
    seed();
    app.save([], turn, [], [adapt() as KpiChange], [app.readKpis(previous)]);
    expect(app.readKpis(previous).availableSets).toHaveLength(3);
  });

  it("allows an adaptation of an assessed but unreviewed previous week", () => {
    seed(true);
    for (const bundled of [false, true])
      if (bundled)
        app.save(
          [],
          turn,
          [],
          [adapt() as KpiChange],
          [app.readKpis(previous)],
        );
      else app.saveKpis(adapt() as KpiChange, turn, [app.readKpis(previous)]);
    const read = app.readKpis(previous);
    expect(read.availableSets).toHaveLength(4);
    // The older assessment stays bound to its exact set, not the new latest.
    expect(read.assessments.map((a) => a.setId)).not.toContain(read.latestId);
  });

  it.each([
    ["reviewed", () => (seed(), review(previous)), "previous_week_reviewed"],
    [
      "reviewed and assessed",
      () => (seed(true), review(previous)),
      "previous_week_reviewed",
    ],
  ])("refuses a %s previous week", (_name, arrange, code) => {
    arrange();
    for (const bundled of [false, true]) {
      try {
        if (bundled)
          app.save(
            [],
            turn,
            [],
            [adapt() as KpiChange],
            [app.readKpis(previous)],
          );
        else app.saveKpis(adapt() as KpiChange, turn, [app.readKpis(previous)]);
        throw new Error("expected a rejection");
      } catch (error) {
        expect(error).toBeInstanceOf(WeeklyValidationError);
        const rejected = error as WeeklyValidationError;
        expect(rejected.code).toBe(code);
        expect(rejected.path).toBe(
          bundled ? "kpiChanges[0].weekStart" : "weekStart",
        );
        expect(rejected.rule).toContain("closed to adaptation");
      }
    }
    expect(app.readKpis(previous).availableSets).toHaveLength(2);
  });

  it("refuses a week two weeks old and names the allowed weeks", () => {
    createWeeklyStore(() => db).saveKpis("2026-11-16", {
      revision: "seed",
      timeZone: "UTC",
      originalId: "o",
      latestId: "o",
      reviewDefinedId: null,
      sets: [
        {
          id: "o",
          origin: "planned",
          savedAt: "2026-11-16T08:00:00.000Z",
          items: [item(1)],
        },
      ],
      assessments: [],
    } as never);
    const error = rejection(adapt("2026-11-16"));
    expect(error.code).toBe("historical_or_distant_plan_read_only");
    expect(error.path).toBe("weekStart");
    expect(error.rule).toContain("2026-11-30");
    expect(error.rule).toContain("2026-12-07");
    expect(error.rule).toContain("2026-11-23");
  });

  it("refuses a planned origin for the previous week", () => {
    seed();
    const error = rejection(adapt(previous, "planned"));
    expect(error.code).toBe("historical_or_distant_plan_read_only");
    expect(error.path).toBe("commitment.origin");
    expect(error.rule).toContain('"adaptation"');
  });

  it("refuses a previous week with no original to adapt", () => {
    const error = rejection(adapt());
    expect(error.code).toBe("historical_or_distant_plan_read_only");
    expect(error.rule).toContain("no saved original");
  });

  it("keeps the week open to re-adaptation and a new assessment after an assessment", () => {
    seed();
    const change = adapt() as Json;
    change.assessments = [
      {
        setId: "new",
        asOf: "2026-11-29T20:00:00.000Z",
        status: "supported",
        totalPoints: 10,
        extras: [],
        items: [{ ...result(1), actuals: actuals() }],
      },
    ];
    app.saveKpis(change as KpiChange, turn, [app.readKpis(previous)]);
    expect(app.readKpis(previous).assessments).toHaveLength(1);
    // Re-adapt, then assess the new set in the same change.
    app.saveKpis(change as KpiChange, turn, [app.readKpis(previous)]);
    const read = app.readKpis(previous);
    expect(read.availableSets).toHaveLength(4);
    expect(read.assessments.map((a) => a.setId)).toContain(read.latestId);
    review(previous);
    expect(rejection(adapt()).code).toBe("previous_week_reviewed");
  });
});
