import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateDatabase } from "../src/lib/db/migrations";
import { createWeeklyStore } from "../src/lib/db/weekly-repository";
import { createWeekly } from "../src/lib/weekly/application";
import { createKpiMeasurements } from "../src/lib/weekly/measurements";
import { kpiActual, latestKpiScore } from "../src/lib/weekly/kpis";
import { executeTrainerTool } from "../src/lib/ai/tool-execution";
import { TrainerToolExecutionContext } from "../src/lib/ai/tool-execution-context";
import type { TrainerToolPorts } from "../src/lib/ai/tool-ports";
import type { TrainerToolExecutionInput } from "../src/lib/ai/tool-execution-input";
import { WeeklyValidationError } from "../src/lib/weekly/validation-error";
import type { WeeklyTurn } from "../src/lib/weekly/contracts";
import type {
  KpiChange,
  KpiMeasurementExecution,
  KpiRead,
  KpiSetInput,
  WeeklyKpis,
} from "../src/lib/weekly/kpi-contracts";

// Authored synthetic incident shape (no operator data): Monday 2026-11-30, with
// the previous week 2026-11-23 planned around a gated long outing. Redefining
// that rule minted replacement concepts, which were then assessed.
const now = new Date("2026-11-30T12:00:00Z");
const previous = "2026-11-23";
const current = "2026-11-30";
const older = "2026-11-16";
const turn: WeeklyTurn = {
  conversationId: "authored",
  turnId: "user",
  previousAssistantId: null,
  timeZone: "UTC",
};
const GATED = "Longest outing, only when at least 105 min or 400 m ascent";
const UNGATED = "Longest outing of the week, no qualification gate";
const sql =
  "select max(duration_sec)/60.0 as time from activity where started_at >= :week_start_ms and started_at < :week_end_ms";

function items(
  meaning: string,
  conceptId = "long-outing",
): KpiSetInput["items"] {
  return [
    {
      id: "long",
      conceptId,
      label: "Long outing",
      tracks: [
        {
          key: "time",
          kind: "numeric",
          unit: "min",
          meaning,
          target: { comparator: "at-least", value: 120 },
          availablePoints: 40,
          pointsRule: { kind: "proportional" },
        },
      ],
    },
  ];
}

let db: Database.Database;
let n = 0;
let measuredMinutes: Record<string, number>;
const runs: { weekStart: string; concepts: string[] }[] = [];
const execution: KpiMeasurementExecution = {
  async run(recipes, window) {
    runs.push({
      weekStart: window.weekStart,
      concepts: recipes.map((r) => r.conceptId),
    });
    return {
      basis: "b",
      outcomes: recipes.map((r) => ({
        conceptId: r.conceptId,
        status: "measured" as const,
        values: { time: measuredMinutes[window.weekStart] ?? null },
      })),
    };
  },
  basis: () => "b",
};
function setup() {
  const store = createWeeklyStore(() => db);
  const weekly = createWeekly(
    { ...store, isCurrentTurn: () => true },
    () => now,
    () => `id-${++n}`,
  );
  const measurements = createKpiMeasurements(
    { ...store, isCurrentTurn: () => true },
    execution,
    () => now,
    () => `m-${++n}`,
  );
  return { store, weekly, measurements };
}
function seedWeek(weekStart: string, meaning: string) {
  const state: WeeklyKpis = {
    revision: `seed-${weekStart}`,
    timeZone: "UTC",
    originalId: `original-${weekStart}`,
    latestId: `original-${weekStart}`,
    reviewDefinedId: null,
    sets: [
      {
        id: `original-${weekStart}`,
        origin: "planned",
        savedAt: `${weekStart}T08:00:00.000Z`,
        items: items(meaning),
      },
    ],
    assessments: [],
  };
  const { store } = setup();
  store.saveKpis(weekStart, state);
  for (const track of state.sets[0].items[0].tracks)
    store.registerTrack(
      "long-outing",
      track.key,
      JSON.stringify([track.kind, track.unit, track.meaning]),
    );
}
const assessment = (setId: string) => ({
  setId,
  asOf: "2026-11-30T10:00:00.000Z",
  status: "supported" as const,
  totalPoints: 40,
  extras: [],
  items: [
    {
      itemId: "long",
      status: "supported" as const,
      actuals: [{ trackKey: "time", value: 130, awardedPoints: 40 }],
      evidence: { origin: "garmin" as const, references: [] },
    },
  ],
});
function rejection(work: () => unknown): WeeklyValidationError {
  try {
    work();
  } catch (error) {
    if (error instanceof WeeklyValidationError) return error;
    throw error;
  }
  throw new Error("expected a weekly rejection");
}
async function rejectionOf(work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    if (error instanceof WeeklyValidationError) return error;
    throw error;
  }
  throw new Error("expected a weekly rejection");
}

beforeEach(() => {
  db = new Database(":memory:");
  migrateDatabase(db);
  n = 0;
  runs.length = 0;
  measuredMinutes = { [previous]: 95, [current]: 130, [older]: 125 };
  seedWeek(older, GATED);
  seedWeek(previous, GATED);
  seedWeek(current, GATED);
});
afterEach(() => db.close());

describe("incident regression: redefining an assessed, unreviewed previous week", () => {
  /** The incident: replacement concepts were adapted in and then assessed. */
  async function incident() {
    const { weekly, measurements } = setup();
    // The gated recipe was established on the current week (v1).
    await measurements.saveRecipes(
      current,
      [{ conceptId: "long-outing", sql, tracks: ["time"] }],
      turn,
      [weekly.readKpis(current)],
    );
    weekly.saveKpis(
      {
        weekStart: previous,
        commitment: {
          origin: "adaptation",
          items: items(UNGATED, "long-outing-ungated"),
        },
        assessments: [{ ...assessment("new") }],
      },
      turn,
      [weekly.readKpis(previous)],
    );
    return { weekly, measurements };
  }

  it("re-adapts on the original concept with the ungated meaning, measures it and keeps one series", async () => {
    const { weekly, measurements } = await incident();
    const readmit: KpiChange = {
      weekStart: previous,
      commitment: { origin: "adaptation", items: items(UNGATED) },
    };
    weekly.saveKpis(readmit, turn, [weekly.readKpis(previous)]);
    const redefined = weekly.readKpis(previous);
    const latest = redefined.sets.find(
      (set) => set.id === redefined.latestPlanSetId,
    )!;
    expect(latest.items.map((item) => item.conceptId)).toEqual(["long-outing"]);
    // A previous-week recipe for the new rule fills its points.
    const saved = await measurements.saveRecipes(
      previous,
      [
        {
          conceptId: "long-outing",
          sql: `${sql} and 1=1`,
          tracks: ["time"],
        },
      ],
      turn,
      [redefined],
    );
    expect(saved).toMatchObject({
      status: "saved",
      saved: [{ conceptId: "long-outing", version: 2 }],
    });
    // Verified on the target and its preceding week; only the target publishes.
    expect(runs.slice(-2).map((r) => r.weekStart)).toEqual([previous, older]);
    expect(createWeeklyStore(() => db).readMeasurements(older)).toBeNull();
    const after: KpiRead = weekly.readKpis(previous);
    const track = after.sets.find((s) => s.id === after.latestPlanSetId)!
      .items[0].tracks[0];
    expect(kpiActual(after, "long-outing", track)).toMatchObject({
      source: "measured",
      value: 95,
    });
    expect(latestKpiScore(after).total).toBeCloseTo((95 / 120) * 40);
    // The current week keeps measuring with the gated v1 it still matches.
    runs.length = 0;
    expect(await measurements.refresh("UTC", current)).toMatchObject({
      status: "refreshed",
    });
    const currentRead = weekly.readKpis(current);
    expect(currentRead.measured?.concepts["long-outing"].success).toMatchObject(
      { recipeVersion: 1, values: { time: 130 } },
    );
    // Progress sees one concept across weeks with each week's own meaning.
    const progress = weekly.progress(older, current, 12);
    expect(
      progress.weeks.map(
        ({ kpis }) =>
          kpis.sets.find((s) => s.id === kpis.latestPlanSetId)?.items[0]
            .conceptId,
      ),
    ).toEqual(["long-outing", "long-outing", "long-outing"]);
  });

  it("still refuses once the previous week is reviewed, and refuses older weeks", async () => {
    const { weekly, measurements } = await incident();
    createWeeklyStore(() => db).save({
      weekStart: previous,
      timeZone: "UTC",
      revision: "r",
      original: null,
      latest: null,
      review: {
        title: "Review",
        contentMarkdown: "Reviewed",
        revision: "rr",
        savedAt: "2026-11-30T09:00:00.000Z",
        asOf: "2026-11-30T09:00:00.000Z",
        planRevision: null,
      },
    });
    const readmit: KpiChange = {
      weekStart: previous,
      commitment: { origin: "adaptation", items: items(UNGATED) },
    };
    expect(
      rejection(() =>
        weekly.saveKpis(readmit, turn, [weekly.readKpis(previous)]),
      ).code,
    ).toBe("previous_week_reviewed");
    const recipe = [{ conceptId: "long-outing", sql, tracks: ["time"] }];
    expect(
      (
        await rejectionOf(() =>
          measurements.saveRecipes(previous, recipe, turn, [
            weekly.readKpis(previous),
          ]),
        )
      ).code,
    ).toBe("previous_week_reviewed");
    expect(
      (
        await rejectionOf(() =>
          measurements.saveRecipes(older, recipe, turn, [
            weekly.readKpis(older),
          ]),
        )
      ).code,
    ).toBe("historical_or_distant_plan_read_only");
  });
});

describe("track identity", () => {
  it("keeps a legacy [kind, unit, meaning] signature readable: meaning edits pass, kind/unit changes refuse, rows stay unrewritten", () => {
    const store = createWeeklyStore(() => db);
    const row = () =>
      db
        .prepare(
          "select signature from weekly_kpi_track where concept_id='long-outing' and track_key='time'",
        )
        .get();
    const before = row();
    store.registerTrack(
      "long-outing",
      "time",
      JSON.stringify(["numeric", "min", UNGATED]),
    );
    expect(row()).toEqual(before);
    for (const changed of [
      ["numeric", "km", GATED],
      ["qualifying", "min", GATED],
    ])
      expect(
        rejection(() =>
          store.registerTrack("long-outing", "time", JSON.stringify(changed)),
        ).code,
      ).toBe("incompatible_kpi_track_identity");
    expect(row()).toEqual(before);
  });
});

describe("previous-week recipes", () => {
  it("refuses a previous week without a saved original", async () => {
    db.prepare("delete from weekly_kpi where week_start=?").run(previous);
    const { measurements, weekly } = setup();
    const error = await rejectionOf(() =>
      measurements.saveRecipes(
        previous,
        [{ conceptId: "long-outing", sql, tracks: ["time"] }],
        turn,
        [weekly.readKpis(previous)],
      ),
    );
    expect(error.code).toBe("historical_or_distant_plan_read_only");
  });

  it("measures each week with the newest version matching its own meaning, and reports unchanged against that version", async () => {
    const { weekly, measurements } = setup();
    await measurements.saveRecipes(
      current,
      [{ conceptId: "long-outing", sql, tracks: ["time"] }],
      turn,
      [weekly.readKpis(current)],
    );
    weekly.saveKpis(
      {
        weekStart: previous,
        commitment: { origin: "adaptation", items: items(UNGATED) },
      },
      turn,
      [weekly.readKpis(previous)],
    );
    // v1 no longer matches the redefined previous week: nothing to measure.
    expect(await measurements.refresh("UTC", previous)).toMatchObject({
      status: "no_recipes",
    });
    // The same SQL is a new version for the new meaning, not "unchanged".
    expect(
      await measurements.saveRecipes(
        previous,
        [{ conceptId: "long-outing", sql, tracks: ["time"] }],
        turn,
        [weekly.readKpis(previous)],
      ),
    ).toMatchObject({ saved: [{ version: 2 }], unchanged: 0 });
    // Re-saving it for the current week is unchanged: v1 still applies there.
    expect(
      await measurements.saveRecipes(
        current,
        [{ conceptId: "long-outing", sql, tracks: ["time"] }],
        turn,
        [weekly.readKpis(current)],
      ),
    ).toMatchObject({ saved: [], unchanged: 1 });
    await measurements.refresh("UTC", current);
    await measurements.refresh("UTC", previous);
    const version = (week: string) =>
      weekly.readKpis(week).measured?.concepts["long-outing"].success
        ?.recipeVersion;
    expect([version(previous), version(current)]).toEqual([2, 1]);
  });
});

describe("post-save resulting total", () => {
  function ports(): TrainerToolPorts {
    const { weekly, measurements } = setup();
    const unused = () => {
      throw new Error("unused");
    };
    return {
      analytics: {
        describeGarminDatabase: unused,
        runReadOnlySql: unused,
        analyzeActivityTerrain: unused,
      },
      localData: {
        getActivityDashboard: unused,
        getActivityByGarminId: unused,
        getActivityDetailForAnalytics: unused,
        listActivityDetailAvailability: unused,
        verifyActivityReference: unused,
        summarizeSyncStatus: unused,
        runGarminSync: unused,
        backfillActivityDetail: unused,
      },
      trainingPlan: { readComplete: unused, saveGuarded: unused },
      weekly,
      measurements,
    } as unknown as TrainerToolPorts;
  }
  const call = (
    toolPorts: TrainerToolPorts,
    toolName: string,
    input: unknown,
    weekStart: string,
  ) =>
    executeTrainerTool(
      {
        index: 1,
        context: new TrainerToolExecutionContext(),
        toolName,
        input,
        weeklyTurn: turn,
        kpiSnapshots: [toolPorts.weekly!.readKpis(weekStart)],
      } as TrainerToolExecutionInput,
      toolPorts,
    );

  it("reports a missing total after a KPI save and an available total after the recipe fills it, through both save tools", async () => {
    const toolPorts = ports();
    const change: KpiChange = {
      weekStart: previous,
      commitment: { origin: "adaptation", items: items(UNGATED) },
    };
    const saved = await call(toolPorts, "saveWeeklyKpis", change, previous);
    expect(saved.status).toBe("succeeded");
    expect(saved.result).toMatchObject({
      weekTotals: [
        {
          weekStart: previous,
          status: "unavailable",
          total: null,
          missing: [{ kpi: "Long outing", trackKey: "time" }],
        },
      ],
      weekTotalNotice: expect.stringContaining("do not call the change done"),
    });
    expect(saved.summary).toContain(
      `${previous}: unavailable — missing Long outing · time`,
    );
    const bundled = await call(
      toolPorts,
      "saveWeeklyDocuments",
      { changes: [], kpiChanges: [change] },
      previous,
    );
    expect(bundled.result).toMatchObject({
      weekTotals: [{ weekStart: previous, status: "unavailable" }],
    });
    const recipe = await call(
      toolPorts,
      "saveKpiRecipes",
      {
        weekStart: previous,
        recipes: [{ conceptId: "long-outing", sql, tracks: ["time"] }],
      },
      previous,
    );
    expect(recipe.status).toBe("succeeded");
    expect(recipe.result).toMatchObject({
      weekTotals: [{ weekStart: previous, status: "available", missing: [] }],
    });
    expect(recipe.result).not.toHaveProperty("weekTotalNotice");
    expect(recipe.summary).toMatch(
      /2026-11-23: [\d.]+ \/ 40 points \(provisional\)/,
    );
  });

  it("reports the total as pending when it cannot be read, without changing the saved outcome", async () => {
    const toolPorts = ports();
    const readKpis = toolPorts.weekly!.readKpis;
    let reads = 0;
    toolPorts.weekly!.readKpis = (week, setId) => {
      // The snapshot read and the save succeed; the follow-up total read fails.
      if (++reads > 2) throw new Error("read failed");
      return readKpis(week, setId);
    };
    const saved = await call(
      toolPorts,
      "saveWeeklyKpis",
      {
        weekStart: previous,
        commitment: { origin: "adaptation", items: items(UNGATED) },
      },
      previous,
    );
    expect(saved.status).toBe("succeeded");
    expect(saved.result).toMatchObject({
      weekTotals: [{ weekStart: previous, status: "pending" }],
    });
  });
});
