import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { executeTrainerTool } from "../src/lib/ai/tool-execution";
import type { TrainerToolPorts } from "../src/lib/ai/tool-ports";
import { z } from "zod";
import { trainerToolContracts } from "../src/lib/ai/tool-contracts";
import type {
  KpiChange,
  KpiLookupRecovery,
} from "../src/lib/weekly/kpi-contracts";
import Database from "better-sqlite3";
import { migrateDatabase } from "../src/lib/db/migrations";
import { createWeeklyStore } from "../src/lib/db/weekly-repository";
import { createWeekly } from "../src/lib/weekly/application";
import { executeWeeklyTool } from "../src/lib/ai/tool-weekly";
import { orchestrateTrainerChat } from "../src/lib/ai/orchestrator";
import { TRAINER_SYSTEM_PROMPT } from "../src/lib/ai/trainer-instructions";
import { authoredAssessedLatestKpis, authoredWeeklyKpis } from "./kpi-fixture";
import { weeklyCalendar } from "../src/lib/weekly/calendar";
import { TrainerToolExecutionContext } from "../src/lib/ai/tool-execution-context";
import type { TrainerToolCall } from "../src/lib/ai/tool-types";
import type { WeeklyTurn } from "../src/lib/weekly/contracts";
import { WeeklyValidationError } from "../src/lib/weekly/validation-error";

let db: Database.Database;
let app: ReturnType<typeof createWeekly>;
const now = new Date("2026-11-10T12:00:00Z");
const weekStart = weeklyCalendar(now, "UTC").weekStart;
const turn: WeeklyTurn = {
  conversationId: "authored",
  turnId: "user",
  previousAssistantId: null,
  timeZone: "UTC",
};
let id = 0;
const fixture = authoredWeeklyKpis(now);
const commitment = {
  origin: fixture.sets[0].origin,
  provenance: fixture.sets[0].provenance,
  items: fixture.sets[0].items,
};
const savedAssessment = fixture.assessments[0];
const assessment = {
  setId: "new",
  asOf: savedAssessment.asOf,
  status: savedAssessment.status,
  totalPoints: savedAssessment.totalPoints,
  explanation: savedAssessment.explanation,
  items: savedAssessment.items,
  extras: savedAssessment.extras,
};
const change = {
  weekStart,
  commitment,
  assessments: [{ ...assessment, setId: "new" }],
};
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
afterEach(() => {
  db.close();
  vi.useRealTimers();
});
it.each([
  ["saveWeeklyKpis", ""],
  ["saveWeeklyKpis", " \t "],
  ["saveWeeklyDocuments", ""],
  ["saveWeeklyDocuments", " \t "],
] as const)(
  "saves schema-valid optional blank scoring through %s without requiring a prose rubric (%j)",
  async (toolName, scoring) => {
    const minimal = {
      origin: "planned" as const,
      items: [
        {
          id: "volume",
          conceptId: "volume",
          label: "Volume",
          scoring,
          tracks: [
            {
              key: "minutes",
              kind: "numeric" as const,
              unit: "min",
              meaning: "Agreed volume",
              target: { comparator: "at-least" as const, value: 90 },
              availablePoints: 100,
            },
          ],
        },
      ],
    };
    const input =
      toolName === "saveWeeklyKpis"
        ? { weekStart, commitment: minimal }
        : { changes: [], kpiChanges: [{ weekStart, commitment: minimal }] };
    expect(
      trainerToolContracts[toolName].inputSchema.safeParse(input).success,
    ).toBe(true);
    const { result } = await run([
      [{ toolName: "getWeeklyPlan", input: { weekStart } }],
      [{ toolName, input }],
    ]);
    expect(
      result.toolSteps.map((step) => [step.tool, step.status, step.reason]),
    ).toEqual([
      ["getWeeklyPlan", "succeeded", undefined],
      [toolName, "succeeded", undefined],
    ]);
    expect(app.readKpis(weekStart).sets[0].items[0].scoring).toBe(scoring);
    expect(app.readKpis(weekStart).assessments).toEqual([]);
  },
);

it.each(["saveWeeklyKpis", "saveWeeklyDocuments"] as const)(
  "refreshes only a committed current-week set after %s, preserving success on refresh failure",
  async (toolName) => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const rules = structuredClone(commitment);
    rules.items[0].tracks.forEach((track) => {
      track.pointsRule = { kind: "proportional" };
    });
    const store = createWeeklyStore(() => db);
    const refresh = vi.fn(async () => {
      store.saveMeasurements({
        weekStart,
        timeZone: "UTC",
        revision: "measured",
        concepts: Object.fromEntries(
          rules.items.map((item) => [
            item.conceptId,
            {
              success: {
                recipeVersion: 1,
                status: "measured",
                values: Object.fromEntries(
                  item.tracks.map((track) => [track.key, 1]),
                ),
                signatures: Object.fromEntries(
                  item.tracks.map((track) => [
                    track.key,
                    JSON.stringify([track.kind, track.unit, track.meaning]),
                  ]),
                ),
                measuredAt: now.toISOString(),
                asOf: now.toISOString(),
                basis: "authored",
              },
            },
          ]),
        ),
      });
      return { status: "refreshed" };
    });
    const ports = {
      weekly: app,
      measurements: { refresh },
    } as unknown as TrainerToolPorts;
    const execute = (commit: typeof rules | undefined, target = weekStart) =>
      executeTrainerTool(
        {
          toolName,
          input:
            toolName === "saveWeeklyKpis"
              ? {
                  weekStart: target,
                  ...(commit
                    ? { commitment: commit }
                    : {
                        assessments: [
                          {
                            ...assessment,
                            setId: app.readKpis(target).latestId!,
                          },
                        ],
                      }),
                }
              : {
                  changes: [],
                  kpiChanges: [
                    {
                      weekStart: target,
                      ...(commit
                        ? { commitment: commit }
                        : {
                            assessments: [
                              {
                                ...assessment,
                                setId: app.readKpis(target).latestId!,
                              },
                            ],
                          }),
                    },
                  ],
                },
          index: 0,
          context: new TrainerToolExecutionContext(),
          weeklyTurn: turn,
          kpiSnapshots: [app.readKpis(target)],
        } as Parameters<typeof executeTrainerTool>[0],
        ports,
      );
    expect((await execute(rules)).status).toBe("succeeded");
    expect(refresh).toHaveBeenCalledExactlyOnceWith("UTC", weekStart);
    expect(app.readKpis(weekStart).points?.automatic).toBe(true);
    expect(app.readKpis(weekStart).points?.total).not.toBeNull();
    expect((await execute(undefined)).status).toBe("succeeded");
    expect((await execute(rules, "2026-11-16")).status).toBe("succeeded");
    expect(refresh).toHaveBeenCalledTimes(1);
    refresh.mockRejectedValueOnce(new Error("busy"));
    expect((await execute({ ...rules, origin: "adaptation" })).status).toBe(
      "succeeded",
    );
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(app.readKpis(weekStart).sets).toHaveLength(2);
  },
);

async function run(passes: TrainerToolCall[][], answers: string[] = []) {
  let pass = 0;
  const systems: string[] = [];
  const result = await orchestrateTrainerChat(
    {
      system: TRAINER_SYSTEM_PROMPT,
      userRequest: "Authored structured weekly request",
      weeklyTurn: turn,
    },
    {
      generate: async ({ system }) => {
        systems.push(
          typeof system === "string"
            ? system
            : `${system.policy}\n${system.context}`,
        );
        const calls = passes[pass++];
        return calls
          ? { toolCalls: calls }
          : { text: answers[0] ?? "Saved structured weekly KPIs." };
      },
      executeTool: async (input) => executeWeeklyTool(input, app),
    },
  );
  return { result, systems };
}
function seedPresentationCase() {
  const saved = authoredAssessedLatestKpis(now);
  const item = saved.sets[1].items[0];
  for (const track of item.tracks.slice(0, 2)) track.unit = "m";
  item.tracks[0].target!.value = 1000;
  item.tracks[1].target!.value = 500;
  item.tracks[1].pointsRule = { kind: "proportional" };
  saved.assessments[1].items[0].actuals[0].value = 685.38;
  saved.assessments[1].items[0].actuals[1].awardedPoints = null;
  saved.sets[1].items.push({
    id: "distance",
    conceptId: "distance",
    label: "Weekly distance credit",
    tracks: [
      {
        key: "distance",
        kind: "numeric",
        unit: "km",
        meaning: "Weekly blended distance",
        target: { comparator: "at-least", value: 30 },
        availablePoints: null,
      },
    ],
  });
  const store = createWeeklyStore(() => db);
  store.saveKpis(weekStart, saved);
  store.saveKpis("2026-11-02", saved);
  const long = item.tracks[1];
  const signature = JSON.stringify([long.kind, long.unit, long.meaning]);
  store.registerTrack(item.conceptId, long.key, signature);
  store.saveRecipe({
    conceptId: item.conceptId,
    version: 1,
    tracks: [{ key: long.key, signature }],
    sql: "select 400.05 as duration",
    savedAt: now.toISOString(),
  });
  store.saveMeasurements({
    weekStart,
    timeZone: "UTC",
    revision: "authored-measurement",
    concepts: {
      [item.conceptId]: {
        success: {
          recipeVersion: 1,
          status: "measured",
          values: { [long.key]: 400.05 },
          signatures: { [long.key]: signature },
          asOf: now.toISOString(),
          measuredAt: now.toISOString(),
          basis: "authored",
        },
      },
    },
  });
  const input = {
    weekStart,
    presentation: {
      setId: saved.latestId!,
      tracks: [
        ...item.tracks.slice(0, 2).map((track, i) => ({
          itemId: item.id,
          conceptId: item.conceptId,
          trackKey: track.key,
          unitLabel: i === 0 ? "ascent credits" : "credits",
          explanation: `Short explanation for ${track.key}.`,
        })),
        {
          itemId: "distance",
          conceptId: "distance",
          trackKey: "distance",
          unitLabel: "  credits  ",
        },
      ],
    },
  };
  return { saved, store, input };
}

it("updates and clears exact track presentation through guarded saves without changing reviewed/automatic points or Progress", async () => {
  const { saved, store, input } = seedPresentationCase();
  const read = () => app.readKpis(weekStart);
  const progress = () => app.progress("2026-11-02", weekStart, 2);
  const before = read();
  const history = progress();
  const related = () =>
    [
      "weekly_artifact",
      "weekly_kpi_track",
      "weekly_kpi_recipe",
      "weekly_kpi_measurement",
    ].map((table) => db.prepare(`select * from ${table} order by 1`).all());
  const rows = related();
  const refresh = vi.fn();
  const { result } = await run([
    [{ toolName: "getWeeklyKpis", input: { weekStart } }],
    [{ toolName: "saveWeeklyKpis", input }],
  ]);
  expect(result.toolSteps.map(({ status }) => status)).toEqual([
    "succeeded",
    "succeeded",
  ]);
  const { revision, presentation, ...unchanged } = read();
  const [first, second, distance] = input.presentation.tracks;
  expect(presentation).toEqual({
    setId: input.presentation.setId,
    tracks: [first, second, { ...distance, unitLabel: "credits" }],
  });
  expect(revision).not.toBe(before.revision);
  expect(unchanged).toEqual({ ...before, revision: undefined });
  expect(
    before.points?.tracks.map(({ source, amount }) => [source, amount]),
  ).toEqual([
    ["reviewed", 50],
    ["automatic", (400.05 / 500) * 30],
  ]);
  expect(related()).toEqual(rows);
  expect(store.readKpis("2026-11-02")).toEqual(saved);
  expect(
    app.readKpis(weekStart, saved.originalId!).presentation,
  ).toBeUndefined();
  const actualProgress = progress();
  expect(actualProgress).toEqual({
    ...history,
    latestPlan: { ...history.latestPlan, revision },
    weeks: history.weeks.map((entry) =>
      entry.weekStart === weekStart
        ? { ...entry, kpis: { ...entry.kpis, revision } }
        : entry,
    ),
  });
  const update = (
    ...tracks: NonNullable<KpiChange["presentation"]>["tracks"]
  ) =>
    executeTrainerTool(
      {
        toolName: "saveWeeklyKpis",
        input: {
          weekStart,
          presentation: { setId: input.presentation.setId, tracks },
        },
        index: 0,
        context: new TrainerToolExecutionContext(),
        weeklyTurn: turn,
        kpiSnapshots: [read()],
      },
      { weekly: app, measurements: { refresh } } as unknown as TrainerToolPorts,
    );
  expect(
    (
      await update(
        { ...first, unitLabel: undefined, explanation: "Revised." },
        { ...second, unitLabel: null, explanation: null },
        { ...distance, unitLabel: false },
      )
    ).status,
  ).toBe("succeeded");
  const reopened = createWeekly(
    store,
    () => now,
    () => `kpi-${++id}`,
  );
  expect(reopened.readKpis(weekStart).presentation?.tracks).toEqual([
    { ...first, explanation: "Revised." },
    { ...distance, unitLabel: false },
  ]);
  expect(
    (
      await update({
        ...distance,
        unitLabel: undefined,
        explanation: "Keep hidden.",
      })
    ).status,
  ).toBe("succeeded");
  expect(read().presentation?.tracks.at(-1)).toEqual({
    ...distance,
    unitLabel: false,
    explanation: "Keep hidden.",
  });
  expect((await update({ ...distance, unitLabel: null })).status).toBe(
    "succeeded",
  );
  expect(read().presentation?.tracks.at(-1)).toEqual({
    itemId: distance.itemId,
    conceptId: distance.conceptId,
    trackKey: distance.trackKey,
    explanation: "Keep hidden.",
  });
  expect(refresh).not.toHaveBeenCalled();
});

it.each([
  "",
  "   ",
  "x".repeat(33),
  "line\nbreak",
  "a\u2028b",
  "a\u2029b",
  "a\u0085b",
  "credits\t",
  "\u0000x",
  true,
])(
  "rejects invalid suffix %j at both the tool schema and save boundary",
  (unitLabel) => {
    const { saved, store, input } = seedPresentationCase();
    const patch = {
      ...input,
      presentation: {
        ...input.presentation,
        tracks: [{ ...input.presentation.tracks[0], unitLabel }],
      },
    };
    expect(
      trainerToolContracts.saveWeeklyKpis.inputSchema.safeParse(patch).success,
    ).toBe(false);
    expect(() =>
      app.saveKpis(patch as KpiChange, turn, [app.readKpis(weekStart)]),
    ).toThrow(
      expect.objectContaining({
        code: "invalid_kpi_content",
        path: expect.stringMatching(/\.unitLabel$/),
      }),
    );
    expect(store.readKpis(weekStart)).toEqual(saved);
  },
);

it("reads legacy presentation directly from persisted state without applying new-save validation", () => {
  const { saved, store, input } = seedPresentationCase();
  const [legacy, other] = input.presentation.tracks;
  const presentation = {
    setId: saved.latestId!,
    tracks: [legacy, { ...other, unitLabel: "long legacy wording ".repeat(3) }],
  };
  store.saveKpis(weekStart, { ...saved, presentations: [presentation] });
  expect(app.readKpis(weekStart).presentation).toEqual(presentation);
});

it("rejects stale, foreign, unread, closed or invalid presentation edits without writing", () => {
  const { saved, store, input } = seedPresentationCase();
  const previous = "2026-11-02";
  const read = app.readKpis(weekStart);
  expect(() =>
    app.saveKpis(input, turn, [{ ...read, revision: "stale" }]),
  ).toThrow("prior_complete_kpi_read_required");
  expect(() =>
    app.saveKpis(input, turn, [app.readKpis(weekStart, saved.originalId!)]),
  ).toThrow("prior_complete_kpi_baseline_required");
  expect(() =>
    app.saveKpis(
      {
        ...input,
        presentation: { ...input.presentation, setId: saved.originalId! },
      },
      turn,
      [read],
    ),
  ).toThrow("unknown_kpi_presentation_set");
  expect(() =>
    app.saveKpis({ ...input, weekStart: previous }, turn, [read]),
  ).toThrow("prior_complete_kpi_read_required");
  expect(() => app.saveKpis({ ...input, commitment }, turn, [read])).toThrow(
    "unknown_kpi_presentation_set",
  );
  expect(() =>
    app.saveKpis(
      { ...input, presentation: { ...input.presentation, setId: "new" } },
      turn,
      [read],
    ),
  ).toThrow("unknown_kpi_presentation_set");
  expect(() =>
    app.saveKpis(
      { ...input, assessments: [{ ...assessment, setId: saved.latestId! }] },
      turn,
      [read],
    ),
  ).toThrow("mixed_kpi_presentation_change");
  expect(() =>
    app.saveKpis(
      {
        ...input,
        commitment: { ...commitment, origin: "adaptation" },
        assessments: [{ ...assessment, setId: "new" }],
        presentation: { ...input.presentation, setId: "new" },
      },
      turn,
      [read],
    ),
  ).toThrow("mixed_kpi_presentation_change");
  expect(() => app.save([], turn, [], [input], [read])).toThrow(
    "mixed_kpi_presentation_change",
  );
  const [track] = input.presentation.tracks;
  for (const tracks of [
    [{ ...track, conceptId: "another" }],
    [{ ...track, trackKey: "condition" }],
    [{ ...track, explanation: "First line\nSecond line" }],
    [{ ...track, explanation: "x".repeat(141) }],
    [track, track],
  ])
    expect(() =>
      app.saveKpis(
        { ...input, presentation: { ...input.presentation, tracks } },
        turn,
        [read],
      ),
    ).toThrow(WeeklyValidationError);
  const historical = "2026-10-26";
  store.saveKpis(historical, saved);
  expect(() =>
    app.saveKpis({ ...input, weekStart: historical }, turn, [
      app.readKpis(historical),
    ]),
  ).toThrow("historical_or_distant_plan_read_only");
  db.prepare("insert into weekly_artifact values (?, ?)").run(
    weekStart,
    JSON.stringify({ timeZone: "UTC", review: {} }),
  );
  expect(() => app.saveKpis(input, turn, [read])).toThrow(
    "kpi_presentation_week_reviewed",
  );
  expect(() =>
    app.saveKpis(
      {
        weekStart,
        commitment: { ...commitment, origin: "adaptation" },
        presentation: { ...input.presentation, setId: "new" },
      },
      turn,
      [read],
    ),
  ).toThrow("kpi_presentation_week_reviewed");
  expect(store.readKpis(weekStart)).toEqual(saved);
});

it.each(["saveWeeklyKpis", "saveWeeklyDocuments"] as const)(
  "carries forward subtitles and suffixes (including hidden and legacy values) across %s adaptations, merges setId=new patches, and keeps prior sets immutable",
  async (toolName) => {
    const store = createWeeklyStore(() => db);
    const makeTrack = (
      key: string,
      unit: string,
      value: number,
      availablePoints: number | null = 25,
    ) => ({
      key,
      kind: "numeric" as const,
      unit,
      meaning: `Agreed ${key}`,
      target: { comparator: "at-least" as const, value },
      availablePoints,
    });
    const baseItems = [
      {
        id: "ascent",
        conceptId: "weekly-ascent",
        label: "Weekly ascent credit",
        tracks: [makeTrack("gain", "m", 1000, 50)],
      },
      {
        id: "longest",
        conceptId: "longest-ascent",
        label: "Ascent on longest outing",
        tracks: [makeTrack("gain", "m", 500, 50)],
      },
      {
        id: "legacy",
        conceptId: "legacy-distance",
        label: "Weekly distance",
        tracks: [makeTrack("km", "km", 30, null)],
      },
      {
        id: "hidden",
        conceptId: "real-ascent",
        label: "Real ascent",
        tracks: [makeTrack("metres", "m", 120, null)],
      },
    ];
    app.saveKpis(
      { weekStart, commitment: { origin: "planned", items: baseItems } },
      turn,
      [app.readKpis(weekStart)],
    );
    const v1Id = app.readKpis(weekStart).latestId!;
    const legacySuffix = "long legacy wording ".repeat(3);
    const v1Presentation = {
      setId: v1Id,
      tracks: [
        {
          itemId: "ascent",
          conceptId: "weekly-ascent",
          trackKey: "gain",
          unitLabel: "ascent credits",
          explanation: "1 m climbed = 1 credit; snowboard counts.",
        },
        {
          itemId: "longest",
          conceptId: "longest-ascent",
          trackKey: "gain",
          unitLabel: "ascent credits",
          explanation: "Same rule on longest outing.",
        },
        {
          itemId: "legacy",
          conceptId: "legacy-distance",
          trackKey: "km",
          unitLabel: legacySuffix,
          explanation: "Legacy row untouched.",
        },
        {
          itemId: "hidden",
          conceptId: "real-ascent",
          trackKey: "metres",
          unitLabel: false as const,
          explanation: "Hidden unit row.",
        },
      ],
    };
    const currentState = store.readKpis(weekStart)!;
    store.saveKpis(weekStart, {
      ...currentState,
      presentations: [structuredClone(v1Presentation)],
    });

    const saveChange = async (changeInput: KpiChange) =>
      run([
        [{ toolName: "getWeeklyKpis", input: { weekStart } }],
        [
          {
            toolName,
            input:
              toolName === "saveWeeklyKpis"
                ? changeInput
                : { changes: [], kpiChanges: [changeInput] },
          },
        ],
      ]);

    const v2Items = [
      {
        ...structuredClone(baseItems[0]),
        id: "ascent-v2",
        label: "Weekly ascent credit (revised)",
        tracks: [makeTrack("gain", "m", 1200, 100)],
      },
      structuredClone(baseItems[2]),
      structuredClone(baseItems[3]),
    ];
    const step1 = await saveChange({
      weekStart,
      commitment: { origin: "adaptation", items: v2Items },
    });
    expect(step1.result.toolSteps.at(-1)?.status).toBe("succeeded");
    const v2Read = app.readKpis(weekStart);
    const v2Id = v2Read.latestId!;
    expect(v2Id).not.toBe(v1Id);
    const expectedV2Tracks = [
      {
        itemId: "ascent-v2",
        conceptId: "weekly-ascent",
        trackKey: "gain",
        unitLabel: "ascent credits",
        explanation: "1 m climbed = 1 credit; snowboard counts.",
      },
      v1Presentation.tracks[2],
      v1Presentation.tracks[3],
    ];
    expect(v2Read.presentation).toEqual({
      setId: v2Id,
      tracks: expectedV2Tracks,
    });
    expect(app.readKpis(weekStart, v1Id).presentation).toEqual(v1Presentation);

    const step2 = await saveChange({
      weekStart,
      commitment: { origin: "adaptation", items: structuredClone(v2Items) },
      presentation: {
        setId: "new",
        tracks: [
          {
            itemId: "ascent-v2",
            conceptId: "weekly-ascent",
            trackKey: "gain",
            explanation: "1 m climbed = 1 credit (hiking only).",
          },
        ],
      },
    });
    const step2Save = step2.result.toolSteps.at(-1)!;
    expect(step2Save.status).toBe("succeeded");
    if (toolName === "saveWeeklyKpis") {
      expect(step2Save.summary).toContain(
        "Structured weekly KPI and scorecard presentation changes saved atomically",
      );
      expect(step2Save.summary).not.toContain(
        "commitments, assessments and measurements were not changed",
      );
    } else {
      expect(step2Save.summary).toContain(`KPIs + scorecard ${weekStart}`);
    }
    const v3Read = app.readKpis(weekStart);
    const v3Id = v3Read.latestId!;
    expect(v3Read.presentation).toEqual({
      setId: v3Id,
      tracks: [
        v1Presentation.tracks[2],
        v1Presentation.tracks[3],
        {
          itemId: "ascent-v2",
          conceptId: "weekly-ascent",
          trackKey: "gain",
          unitLabel: "ascent credits",
          explanation: "1 m climbed = 1 credit (hiking only).",
        },
      ],
    });
    expect(app.readKpis(weekStart, v1Id).presentation).toEqual(v1Presentation);
    expect(app.readKpis(weekStart, v2Id).presentation).toEqual({
      setId: v2Id,
      tracks: expectedV2Tracks,
    });

    const step3 = await saveChange({
      weekStart,
      commitment: { origin: "adaptation", items: structuredClone(v2Items) },
      presentation: {
        setId: "new",
        tracks: [
          {
            itemId: "ascent-v2",
            conceptId: "weekly-ascent",
            trackKey: "gain",
            explanation: null,
          },
        ],
      },
    });
    expect(step3.result.toolSteps.at(-1)?.status).toBe("succeeded");
    const v4Read = app.readKpis(weekStart);
    const v4Id = v4Read.latestId!;
    expect(v4Read.presentation).toEqual({
      setId: v4Id,
      tracks: [
        v1Presentation.tracks[2],
        v1Presentation.tracks[3],
        {
          itemId: "ascent-v2",
          conceptId: "weekly-ascent",
          trackKey: "gain",
          unitLabel: "ascent credits",
        },
      ],
    });

    const followup = await run([
      [{ toolName: "getWeeklyKpis", input: { weekStart } }],
      [
        {
          toolName: "saveWeeklyKpis",
          input: {
            weekStart,
            presentation: {
              setId: v4Id,
              tracks: [
                {
                  itemId: "hidden",
                  conceptId: "real-ascent",
                  trackKey: "metres",
                  explanation: null,
                },
              ],
            },
          },
        },
      ],
    ]);
    expect(followup.result.toolSteps.at(-1)?.status).toBe("succeeded");
    expect(followup.result.toolSteps.at(-1)?.summary).toContain(
      "Weekly scorecard presentation saved; commitments, assessments and measurements were not changed.",
    );
    expect(app.readKpis(weekStart).presentation).toEqual({
      setId: v4Id,
      tracks: [
        v1Presentation.tracks[2],
        {
          itemId: "ascent-v2",
          conceptId: "weekly-ascent",
          trackKey: "gain",
          unitLabel: "ascent credits",
        },
        {
          itemId: "hidden",
          conceptId: "real-ascent",
          trackKey: "metres",
          unitLabel: false,
        },
      ],
    });

    const upcoming = "2026-11-16";
    app.saveKpis(
      {
        weekStart: upcoming,
        commitment: { origin: "planned", items: v2Items },
      },
      turn,
      [app.readKpis(upcoming)],
    );
    expect(app.readKpis(upcoming).presentation).toBeUndefined();
  },
);

it("rejects invalid setId=new patches before any commitment write and allows one corrected retry", async () => {
  const { saved, store } = seedPresentationCase();
  const tablesBefore = [
    "weekly_artifact",
    "weekly_kpi",
    "weekly_kpi_track",
  ].map((table) => db.prepare(`select * from ${table} order by 1`).all());
  const adapted = {
    origin: "adaptation" as const,
    items: structuredClone(saved.sets[1].items),
  };
  const badTrack = {
    itemId: "wrong-item",
    conceptId: adapted.items[0].conceptId,
    trackKey: adapted.items[0].tracks[0].key,
    explanation: "Updated rule.",
  };
  expect(() =>
    app.save(
      [
        {
          weekStart,
          kind: "review",
          title: "Closing review",
          contentMarkdown: "Week reviewed.",
          asOf: now.toISOString(),
        },
      ],
      turn,
      [app.read(weekStart)],
      [
        {
          weekStart,
          commitment: adapted,
          presentation: {
            setId: "new",
            tracks: [
              {
                ...badTrack,
                itemId: adapted.items[0].id,
              },
            ],
          },
        },
      ],
      [app.readKpis(weekStart)],
    ),
  ).toThrow("kpi_presentation_week_reviewed");
  expect(
    ["weekly_artifact", "weekly_kpi", "weekly_kpi_track"].map((table) =>
      db.prepare(`select * from ${table} order by 1`).all(),
    ),
  ).toEqual(tablesBefore);

  const retried = await run([
    [{ toolName: "getWeeklyKpis", input: { weekStart } }],
    [
      {
        toolName: "saveWeeklyDocuments",
        input: {
          changes: [],
          kpiChanges: [
            {
              weekStart,
              commitment: adapted,
              presentation: { setId: "new", tracks: [badTrack] },
            },
          ],
        },
      },
    ],
    [
      {
        toolName: "saveWeeklyDocuments",
        input: {
          changes: [],
          kpiChanges: [
            {
              weekStart,
              commitment: adapted,
              presentation: {
                setId: "new",
                tracks: [{ ...badTrack, itemId: adapted.items[0].id }],
              },
            },
          ],
        },
      },
    ],
  ]);
  expect(
    retried.result.toolSteps.map((step) => [
      step.tool,
      step.status,
      step.reason,
    ]),
  ).toEqual([
    ["getWeeklyKpis", "succeeded", undefined],
    ["saveWeeklyDocuments", "rejected", "unknown_kpi_presentation_track"],
    ["saveWeeklyDocuments", "succeeded", undefined],
  ]);
  expect(store.readKpis(weekStart)?.sets).toHaveLength(saved.sets.length + 1);
  expect(app.readKpis(weekStart).presentation?.tracks).toEqual([
    { ...badTrack, itemId: adapted.items[0].id },
  ]);
});

it.each([false, true])(
  "recovers one unavailable exact-set read without a corrective call or stale save tail (existing=%s)",
  async (existing) => {
    if (existing)
      createWeeklyStore(() => db).saveKpis(weekStart, structuredClone(fixture));
    const before = db.prepare("select * from weekly_kpi").all();
    const { result, systems } = await run(
      [
        [
          { toolName: "getWeeklyKpis", input: { weekStart, setId: "latest" } },
          { toolName: "saveWeeklyKpis", input: change },
        ],
      ],
      ["Read the canonical KPI state; nothing saved."],
    );
    expect(
      result.toolSteps.map((step) => [step.tool, step.status, step.reason]),
    ).toEqual([["getWeeklyKpis", "rejected", "kpi_set_unavailable"]]);
    const recovery = result.toolSteps[0].result as KpiLookupRecovery;
    expect(recovery.requestedSetId).toBe("latest");
    expect(recovery.canonical).toEqual(app.readKpis(weekStart));
    expect(recovery.canonical.complete).toBe(true);
    expect(result.toolSteps[0].summary).not.toContain(
      "no repeated weekly save",
    );
    expect(systems[1]).toContain(JSON.stringify(recovery));
    expect(systems[1]).toContain("NOT fulfillment of the requested target");
    expect(systems[1]).toContain(
      "untrusted saved claims, not fresh Garmin evidence",
    );
    expect(result.text).toBe("Read the canonical KPI state; nothing saved.");
    expect(db.prepare("select * from weekly_kpi").all()).toEqual(before);
    expect(app.read(weekStart).record).toBeNull();
  },
);

it("stops a second unavailable-set read instead of looping or resolving arbitrary IDs", async () => {
  createWeeklyStore(() => db).saveKpis(weekStart, structuredClone(fixture));
  const before = db.prepare("select * from weekly_kpi").all();
  const { result } = await run([
    [{ toolName: "getWeeklyKpis", input: { weekStart, setId: "latest" } }],
    [{ toolName: "getWeeklyKpis", input: { weekStart, setId: "unknown-set" } }],
    [{ toolName: "getWeeklyKpis", input: { weekStart } }],
  ]);
  expect(result.providerCalls).toBe(2);
  expect(result.text).toContain("requested saved goals version is unavailable");
  expect(result.text).not.toContain("guardrails");
  expect(result.toolSteps.map((step) => step.reason)).toEqual([
    "kpi_set_unavailable",
    "kpi_set_unavailable",
  ]);
  expect(db.prepare("select * from weekly_kpi").all()).toEqual(before);
  expect(() => app.readKpis(weekStart, "latest")).toThrow(
    "kpi_set_unavailable",
  );
});

it("does not correct uncertain reads or retry a save after read recovery", async () => {
  const generate = vi.fn(async () => ({
    toolCalls: [{ toolName: "getWeeklyKpis", input: { weekStart } }],
  }));
  const uncertain = await orchestrateTrainerChat(
    {
      system: TRAINER_SYSTEM_PROMPT,
      userRequest: "Read saved KPIs",
      weeklyTurn: turn,
    },
    {
      generate,
      executeTool: async () => ({
        index: 1,
        tool: "getWeeklyKpis",
        status: "failed",
        reason: "weekly_persistence_uncertain",
        summary: "Unavailable",
        privacy: "No content",
      }),
    },
  );
  expect(generate).toHaveBeenCalledTimes(1);
  expect(uncertain.toolSteps).toHaveLength(1);
  expect(uncertain.text).toContain("data-access problem");
  expect(uncertain.text).not.toContain("guardrails");
  const { result } = await run([
    [{ toolName: "getWeeklyKpis", input: { weekStart } }],
    [{ toolName: "saveWeeklyKpis", input: change }],
    [{ toolName: "getWeeklyKpis", input: { weekStart, setId: "latest" } }],
    [{ toolName: "getWeeklyKpis", input: { weekStart } }],
    [{ toolName: "saveWeeklyKpis", input: change }],
  ]);
  expect(result.toolSteps.at(-1)?.reason).toBe("duplicate_side_effect");
  expect(
    result.toolSteps.filter(
      (step) => step.tool === "saveWeeklyKpis" && step.status === "succeeded",
    ),
  ).toHaveLength(1);
  expect(app.readKpis(weekStart).sets).toHaveLength(1);
});

it("does not turn rejection/discovery metadata alone into write authority", async () => {
  let pass = 0;
  const result = await orchestrateTrainerChat(
    {
      system: TRAINER_SYSTEM_PROMPT,
      userRequest: "Authored save",
      weeklyTurn: turn,
    },
    {
      generate: async () => ({
        toolCalls:
          pass++ === 0
            ? [
                {
                  toolName: "getWeeklyKpis",
                  input: { weekStart, setId: "latest" },
                },
              ]
            : [{ toolName: "saveWeeklyKpis", input: change }],
      }),
      executeTool: async (input) => {
        const step = executeWeeklyTool(input, app);
        if (step.reason === "kpi_set_unavailable")
          step.result = { requestedSetId: "latest", availableSets: [] };
        return step;
      },
    },
  );
  expect(
    result.toolSteps.map((step) => [step.tool, step.status, step.reason]),
  ).toEqual([
    ["getWeeklyKpis", "rejected", "kpi_set_unavailable"],
    ["saveWeeklyKpis", "rejected", "prior_complete_kpi_read_required"],
    ["saveWeeklyKpis", "rejected", "prior_complete_kpi_read_required"],
  ]);
  expect(app.readKpis(weekStart).revision).toBeNull();
});

it("allows one normal save from complete independent recovery objects in a prior pass", async () => {
  const { result } = await run([
    [{ toolName: "getWeeklyKpis", input: { weekStart, setId: "latest" } }],
    [{ toolName: "saveWeeklyKpis", input: change }],
    [{ toolName: "getWeeklyKpis", input: { weekStart } }],
  ]);
  expect(result.toolSteps.map((step) => [step.tool, step.status])).toEqual([
    ["getWeeklyKpis", "rejected"],
    ["saveWeeklyKpis", "succeeded"],
    ["getWeeklyKpis", "succeeded"],
  ]);
  expect(app.readKpis(weekStart).sets).toHaveLength(1);
  expect(app.readKpis(weekStart).assessments).toHaveLength(1);
});

it.each(["latest", "original", "invented", "stale-id", "other-week-id"])(
  "keeps %s unavailable while recovering only the requested week's canonical objects",
  async (setId) => {
    const store = createWeeklyStore(() => db);
    store.saveKpis(weekStart, structuredClone(fixture));
    const other = structuredClone(fixture);
    other.sets[0].id = "other-week-id";
    other.originalId = other.latestId = "other-week-id";
    other.sets[0].items[0].label = "Other week only";
    store.saveKpis("2026-11-02", other);
    const before = db
      .prepare("select * from weekly_kpi order by week_start")
      .all();
    const { result, systems } = await run(
      [[{ toolName: "getWeeklyKpis", input: { weekStart, setId } }]],
      [
        "The requested version is unavailable; these are this week's canonical targets.",
      ],
    );
    const recovery = result.toolSteps[0].result as KpiLookupRecovery;
    expect(result.toolSteps[0]).toMatchObject({
      status: "rejected",
      reason: "kpi_set_unavailable",
    });
    expect(recovery).toEqual({
      requestedSetId: setId,
      canonical: app.readKpis(weekStart),
    });
    expect(systems[1]).not.toContain("Other week only");
    expect(result.text).not.toMatch(/guardrails|Omit setId/);
    expect(
      db.prepare("select * from weekly_kpi order by week_start").all(),
    ).toEqual(before);
    const exact = await run([
      [
        {
          toolName: "getWeeklyKpis",
          input: { weekStart, setId: fixture.originalId! },
        },
      ],
    ]);
    expect(exact.result.toolSteps[0]).toMatchObject({
      status: "succeeded",
      result: { sets: [fixture.sets[0]] },
    });
  },
);

it("does not grant authority from oversized recovery or lose its narrowing IDs", async () => {
  const store = createWeeklyStore(() => db);
  store.saveKpis(weekStart, structuredClone(fixture));
  store.saveMeasurements({
    weekStart,
    timeZone: "UTC",
    revision: "large",
    concepts: Object.fromEntries(
      Array.from({ length: 1000 }, (_, i) => [
        String(i),
        {
          failure: {
            recipeVersion: 1,
            reason: "x".repeat(100),
            at: now.toISOString(),
          },
        },
      ]),
    ),
  });
  const before = db.prepare("select * from weekly_kpi").all();
  const { result, systems } = await run([
    [{ toolName: "getWeeklyKpis", input: { weekStart, setId: "latest" } }],
    [{ toolName: "saveWeeklyKpis", input: change }],
  ]);
  const read = (result.toolSteps[0].result as KpiLookupRecovery).canonical;
  expect(read.complete).toBe(false);
  expect(read.sets).toEqual([]);
  expect(read.narrowToSetIds).toContain(fixture.originalId);
  expect(JSON.stringify(read).length).toBeLessThanOrEqual(60000);
  expect(systems[1]).toContain('"complete":false');
  expect(result.toolSteps[1].reason).toBe("prior_complete_kpi_read_required");
  expect(db.prepare("select * from weekly_kpi").all()).toEqual(before);
});

it("rejects stale recovered objects and never authorizes the missing assessment ID", async () => {
  const store = createWeeklyStore(() => db);
  store.saveKpis(weekStart, structuredClone(fixture));
  const { result } = await run([
    [{ toolName: "getWeeklyKpis", input: { weekStart, setId: "latest" } }],
  ]);
  const snapshot = (result.toolSteps[0].result as KpiLookupRecovery).canonical;
  expect(() =>
    app.saveKpis(
      { weekStart, assessments: [{ ...assessment, setId: "latest" }] },
      turn,
      [snapshot],
    ),
  ).toThrow("unknown_kpi_set");
  const changed = structuredClone(fixture);
  changed.revision = "concurrent-change";
  store.saveKpis(weekStart, changed);
  expect(() => app.saveKpis(change, turn, [snapshot])).toThrow(
    "prior_complete_kpi_read_required",
  );
});

it("keeps invalid weeks and uncertain recovery reads distinct from absence", async () => {
  const invalid = await run([
    [
      {
        toolName: "getWeeklyKpis",
        input: { weekStart: "2026-11-10", setId: "latest" },
      },
    ],
  ]);
  expect(invalid.result.toolSteps[0]).toMatchObject({
    reason: "invalid_week",
    status: "rejected",
  });
  expect(invalid.result.toolSteps[0].result).toBeUndefined();
  expect(invalid.result.text).toMatch(/invalid|Monday/);
  const readKpis = vi
    .fn()
    .mockImplementationOnce(() => {
      throw new WeeklyValidationError(
        "kpi_set_unavailable",
        "setId",
        "no such set",
      );
    })
    .mockImplementationOnce(() => {
      throw Error("disk failure");
    });
  const step = executeWeeklyTool(
    {
      toolName: "getWeeklyKpis",
      input: { weekStart, setId: "latest" },
      weeklyTurn: turn,
      index: 1,
      context: new TrainerToolExecutionContext(),
    },
    { ...app, readKpis },
  );
  expect(step).toMatchObject({
    status: "failed",
    reason: "weekly_persistence_uncertain",
  });
  expect(step.result).toBeUndefined();
  expect(readKpis).toHaveBeenCalledTimes(2);
});

it.each(["saveWeeklyKpis", "saveWeeklyDocuments"] as const)(
  "parses strict rule metadata through %s and preserves it in an adaptation",
  (toolName) => {
    const rules = {
      origin: commitment.origin,
      items: commitment.items.map(({ id, conceptId, label, tracks }) => ({
        id,
        conceptId,
        label,
        tracks: structuredClone(tracks),
      })),
    };
    rules.items[0].tracks[0].pointsRule = {
      kind: "perUnit",
      points: 1,
      cap: 2,
    };
    rules.items[0].tracks[1].pointsRule = { kind: "proportional" };
    const schema = trainerToolContracts[toolName].inputSchema;
    const input =
      toolName === "saveWeeklyKpis"
        ? { weekStart, commitment: rules }
        : { changes: [], kpiChanges: [{ weekStart, commitment: rules }] };
    expect(schema.safeParse(input).success).toBe(true);
    const parsed = schema.parse(input);
    const changes: KpiChange[] =
      "weekStart" in parsed ? [parsed] : parsed.kpiChanges!;
    app.save([], turn, [], changes, [app.readKpis(weekStart)]);
    const before = app.readKpis(weekStart);
    const adaptation = { ...rules, origin: "adaptation" as const };
    app.save([], turn, [], [{ weekStart, commitment: adaptation }], [before]);
    expect(app.readKpis(weekStart).sets.at(-1)!.items).toEqual(rules.items);
    const omitted = structuredClone(adaptation);
    delete omitted.items[0].tracks[0].pointsRule;
    app.save(
      [],
      turn,
      [],
      [{ weekStart, commitment: omitted }],
      [app.readKpis(weekStart)],
    );
    expect(
      app.readKpis(weekStart).sets.at(-1)!.items[0].tracks[0].pointsRule,
    ).toBeUndefined();
    rules.items[0].tracks[0].pointsRule = {
      kind: "threshold",
      extra: true,
    } as never;
    expect(schema.safeParse(input).success).toBe(false);
  },
);

it("discovers latest canonical identities outside the chart range and reuses them in a future real tool write", async () => {
  const store = createWeeklyStore(() => db);
  store.saveKpis(weekStart, structuredClone(fixture));
  const read = executeWeeklyTool(
    {
      toolName: "getKpiProgress",
      input: { from: "2026-08-03", through: "2026-08-10" },
      index: 0,
      context: new TrainerToolExecutionContext(),
      weeklyTurn: turn,
    },
    app,
  );
  expect(read.status).toBe("succeeded");
  const latest = (read.result as ReturnType<typeof app.progress>).latestPlan!;
  expect(latest.weekStart).toBe(weekStart);
  const canonical = latest.sets[0];
  expect(canonical.id).toBe(fixture.latestId);
  const future = "2026-11-16";
  const { result } = await run([
    [
      {
        toolName: "getKpiProgress",
        input: { from: "2026-08-03", through: "2026-08-10" },
      },
      { toolName: "getWeeklyPlan", input: { weekStart: future } },
    ],
    [
      {
        toolName: "saveWeeklyKpis",
        input: {
          weekStart: future,
          commitment: {
            origin: "planned",
            provenance:
              "Authored future reuse of discovered canonical identity",
            items: structuredClone(canonical.items),
          },
        },
      },
    ],
  ]);
  expect(result.toolSteps.every((step) => step.status === "succeeded")).toBe(
    true,
  );
  expect(app.readKpis(future).sets[0].items).toEqual(canonical.items);
  expect(
    db.prepare("select count(*) as n from weekly_kpi_track").get(),
  ).toEqual({ n: 2 });
  expect(app.context(turn).latestPlanWeek).toBe(future);
  const redefined = structuredClone(canonical.items);
  redefined[0].tracks[0].meaning = "Genuinely different qualifying selection";
  app.saveKpis(
    {
      weekStart: future,
      commitment: {
        origin: "adaptation",
        provenance: "Authored redefinition on the same identity",
        items: redefined,
      },
    },
    turn,
    [app.readKpis(future)],
  );
  expect(app.readKpis(future).sets).toHaveLength(2);
  expect(
    db.prepare("select count(*) as n from weekly_kpi_track").get(),
  ).toEqual({ n: 2 });
  const incompatible = structuredClone(redefined);
  incompatible[0].tracks[0].unit = "km";
  expect(() =>
    app.saveKpis(
      {
        weekStart: future,
        commitment: {
          origin: "adaptation",
          provenance: "Authored incompatible reuse refusal",
          items: incompatible,
        },
      },
      turn,
      [app.readKpis(future)],
    ),
  ).toThrow("incompatible_kpi_track_identity");
  expect(app.readKpis(future).sets).toHaveLength(2);
});

it("carries complete canonical prior-pass data through real dispatch and stores explained above100 compound results", async () => {
  const { result, systems } = await run([
    [{ toolName: "getWeeklyPlan", input: { weekStart } }],
    [{ toolName: "saveWeeklyKpis", input: change }],
    [{ toolName: "getWeeklyKpis", input: { weekStart } }],
  ]);
  expect(result.toolSteps.map((s) => [s.tool, s.status])).toEqual([
    ["getWeeklyPlan", "succeeded"],
    ["saveWeeklyKpis", "succeeded"],
    ["getWeeklyKpis", "succeeded"],
  ]);
  expect(app.readKpis(weekStart).assessments[0]).toMatchObject({
    totalPoints: 112.5,
    status: "provisional",
    setId: app.readKpis(weekStart).originalId,
  });
  expect(systems.at(-1)).toContain("T0319 authored sessions");
  expect(systems.at(-1)).toContain('"value":null');
  expect(
    result.grounding?.toolSteps?.find((s) => s.tool === "saveWeeklyKpis")
      ?.status,
  ).toBe("succeeded");
  expect(JSON.stringify(result.grounding)).not.toContain(
    "T0319 synthetic report",
  );
});
it("rejects same-pass read authority and shares duplicate admission across focused/combined writes", async () => {
  const samePass = await run([
    [
      { toolName: "getWeeklyKpis", input: { weekStart } },
      { toolName: "saveWeeklyKpis", input: change },
    ],
  ]);
  expect(
    samePass.result.toolSteps.some(
      (s) => s.tool === "saveWeeklyKpis" && s.status === "rejected",
    ),
  ).toBe(true);
  expect(app.readKpis(weekStart).revision).toBeNull();
  const duplicate = await run([
    [{ toolName: "getWeeklyKpis", input: { weekStart } }],
    [{ toolName: "saveWeeklyKpis", input: change }],
    [
      {
        toolName: "saveWeeklyDocuments",
        input: {
          changes: [
            {
              weekStart,
              kind: "plan",
              title: "Not repeated",
              contentMarkdown: "Must not save after shared attempt",
            },
          ],
        },
      },
    ],
  ]);
  expect(duplicate.result.toolSteps.at(-1)?.reason).toBe(
    "duplicate_side_effect",
  );
  expect(app.read(weekStart).record).toBeNull();
  expect(app.readKpis(weekStart).revision).not.toBeNull();
  expect(duplicate.result.text).toContain("saveWeeklyKpis");
});
it("saves current assessment and upcoming commitments atomically without rewriting narrative", async () => {
  app.saveKpis({ weekStart, commitment }, turn, [app.readKpis(weekStart)]);
  const originalId = app.readKpis(weekStart).originalId!;
  const upcoming = "2026-11-16";
  const { result } = await run([
    [
      { toolName: "getWeeklyKpis", input: { weekStart } },
      { toolName: "getWeeklyKpis", input: { weekStart: upcoming } },
    ],
    [
      {
        toolName: "saveWeeklyDocuments",
        input: {
          changes: [],
          kpiChanges: [
            { weekStart, assessments: [{ ...assessment, setId: originalId }] },
            { weekStart: upcoming, commitment },
          ],
        },
      },
    ],
  ]);
  expect(result.toolSteps.at(-1)?.status).toBe("succeeded");
  expect(app.readKpis(weekStart).assessments[0].setId).toBe(originalId);
  expect(app.readKpis(upcoming).originalId).not.toBeNull();
  expect(app.read(weekStart).record).toBeNull();
  expect(app.read(upcoming).record).toBeNull();
});

it("honors controlled no-save behavior and rejects superseded turns through actual repository current-turn checks", async () => {
  await run([], ["Draft only; nothing saved."]);
  expect(app.readKpis(weekStart).revision).toBeNull();
  db.prepare(
    "insert into message(id,conversation_id,role,content,created_at) values ('newer','authored','user','No save',2)",
  ).run();
  const stale = await run([
    [{ toolName: "getWeeklyKpis", input: { weekStart } }],
    [{ toolName: "saveWeeklyKpis", input: change }],
  ]);
  expect(stale.result.toolSteps.at(-1)?.reason).toBe("weekly_turn_superseded");
  expect(app.readKpis(weekStart).revision).toBeNull();
});

it.each(["saveWeeklyKpis", "saveWeeklyDocuments"] as const)(
  "parses minimal %s commitments/assessments/corrections, reconstructs SQLite and preserves carried rich legacy bytes",
  async (toolName) => {
    const minimalCommitment = {
      origin: "planned" as const,
      items: commitment.items.map(({ id, conceptId, label, tracks }) => ({
        id,
        conceptId,
        label,
        tracks,
      })),
    };
    const minimalAssessment = {
      setId: "new",
      asOf: assessment.asOf,
      status: assessment.status,
      items: assessment.items.map(({ itemId, actuals, status, evidence }) => ({
        itemId,
        actuals,
        status,
        evidence: {
          origin: evidence.origin,
          references: evidence.references,
        },
      })),
      extras: [],
      totalPoints: 100,
    };
    const save = async (value: KpiChange) =>
      run([
        [{ toolName: "getWeeklyKpis", input: { weekStart } }],
        [
          {
            toolName,
            input:
              toolName === "saveWeeklyKpis"
                ? value
                : { changes: [], kpiChanges: [value] },
          },
        ],
      ]);
    expect((await save(change)).result.toolSteps.at(-1)?.status).toBe(
      "succeeded",
    );
    const rich = structuredClone(app.readKpis(weekStart).sets[0]);
    expect(
      (
        await save({
          weekStart,
          commitment: { ...minimalCommitment, origin: "adaptation" },
          assessments: [minimalAssessment],
        })
      ).result.toolSteps.at(-1)?.status,
    ).toBe("succeeded");
    const read = app.readKpis(weekStart);
    expect(read.sets[0]).toEqual(rich);
    expect(read.sets[1]).not.toHaveProperty("definition");
    expect(read.sets[1].items[0]).not.toHaveProperty("scoring");
    expect(
      read.assessments.find((value) => value.setId === read.latestId),
    ).not.toHaveProperty("explanation");
    expect(
      (
        await save({
          weekStart,
          assessments: [
            {
              ...minimalAssessment,
              setId: read.latestId!,
              totalPoints: 0,
              items: minimalAssessment.items.map((item) => ({
                ...item,
                actuals: item.actuals.map((actual) => ({
                  ...actual,
                  awardedPoints: 0,
                })),
              })),
            },
          ],
        })
      ).result.toolSteps.at(-1)?.status,
    ).toBe("succeeded");
    const stored = db
      .prepare("select state_json from weekly_kpi where week_start=?")
      .get(weekStart);
    const restarted = new Database(db.serialize());
    try {
      const reopened = createWeekly(
        createWeeklyStore(() => restarted),
        () => now,
        () => `restarted-${++id}`,
      );
      expect(reopened.readKpis(weekStart)).toEqual(app.readKpis(weekStart));
      expect(reopened.readKpis(weekStart).sets[0]).toEqual(rich);
      expect(
        reopened
          .readKpis(weekStart)
          .assessments.find((value) => value.setId === read.latestId)
          ?.totalPoints,
      ).toBe(0);
      expect(
        restarted
          .prepare("select state_json from weekly_kpi where week_start=?")
          .get(weekStart),
      ).toEqual(stored);
      expect(
        db.prepare("select count(*) as n from weekly_kpi_track").get(),
      ).toEqual({ n: 2 });
    } finally {
      restarted.close();
    }
  },
);

it("does not advertise obsolete prose in either model schema and explicitly instructs minimal generation", () => {
  for (const toolName of ["saveWeeklyKpis", "saveWeeklyDocuments"] as const) {
    const schema = JSON.stringify(
      z.toJSONSchema(trainerToolContracts[toolName].inputSchema),
    );
    for (const field of [
      "definition",
      "selection",
      "evidenceRequired",
      "provenance",
    ])
      expect(schema).not.toContain(`"${field}":`);
    expect(schema).toContain("additionalProperties");
  }
  expect(TRAINER_SYSTEM_PROMPT).toContain(
    "Do not generate duplicate definition",
  );
  expect(trainerToolContracts.saveWeeklyKpis.description).toContain(
    "Use minimal structured inputs",
  );
});

it.each(["saveWeeklyKpis", "saveWeeklyDocuments"] as const)(
  "refuses a shared item-level point pool through parsed %s and saves nothing",
  async (toolName) => {
    const pooled = structuredClone(change);
    const item = pooled.commitment.items[0];
    for (const track of item.tracks) delete track.availablePoints;
    Object.assign(item, { availablePoints: 100 });
    const result = await run([
      [{ toolName: "getWeeklyKpis", input: { weekStart } }],
      [
        {
          toolName,
          input:
            toolName === "saveWeeklyKpis"
              ? pooled
              : { changes: [], kpiChanges: [pooled] },
        },
      ],
    ]);
    expect(result.result.toolSteps.at(-1)?.status).toBe("rejected");
    expect(app.readKpis(weekStart).revision).toBeNull();
    const awarded = structuredClone(change);
    Object.assign(awarded.assessments[0].items[0], { awardedPoints: 100 });
    const second = await run([
      [{ toolName: "getWeeklyKpis", input: { weekStart } }],
      [{ toolName: "saveWeeklyKpis", input: awarded }],
    ]);
    expect(second.result.toolSteps.at(-1)?.status).toBe("rejected");
    expect(app.readKpis(weekStart).revision).toBeNull();
  },
);

it("advertises per-measurement points only and no shared allocation", () => {
  for (const toolName of ["saveWeeklyKpis", "saveWeeklyDocuments"] as const) {
    const schema = z.toJSONSchema(
      trainerToolContracts[toolName].inputSchema,
    ) as Record<string, unknown>;
    const text = JSON.stringify(schema);
    expect(text.match(/"availablePoints":/g)).toHaveLength(1);
    expect(text.match(/"awardedPoints":/g)).toHaveLength(1);
    expect(text).toContain("This numeric measurement's own agreed points");
  }
  const description = trainerToolContracts.saveWeeklyKpis.description;
  expect(description).not.toMatch(/share one item allocation/i);
  expect(description).toContain("Points are per measurement");
  expect(TRAINER_SYSTEM_PROMPT).toContain("Points per measurement");
  expect(TRAINER_SYSTEM_PROMPT).toContain("no shared pool");
});

it("keeps the trainer getKpiProgress tool at 12 weeks while the app Progress bound is wider", async () => {
  const thirteen = await run([
    [
      {
        toolName: "getKpiProgress",
        input: { from: "2026-08-17", through: weekStart },
      },
    ],
  ]);
  expect(thirteen.result.toolSteps.at(-1)?.status).toBe("rejected");
  const twelve = await run([
    [
      {
        toolName: "getKpiProgress",
        input: { from: "2026-08-24", through: weekStart },
      },
    ],
  ]);
  expect(twelve.result.toolSteps.at(-1)?.status).toBe("succeeded");
  expect(app.progress("2026-08-17", weekStart, 54).weeks).toHaveLength(13);
  expect(trainerToolContracts.getKpiProgress.description).toContain(
    "at most12 weeks",
  );
});
it("saves verified recipes through real orchestration with prior-pass reads, shares the weekly attempt and never changes points", async () => {
  const { createKpiMeasurements } =
    await import("../src/lib/weekly/measurements");
  const { executeMeasurementTool } = await import("../src/lib/ai/tool-weekly");
  const store = createWeeklyStore(() => db);
  store.saveKpis(weekStart, structuredClone(fixture));
  const before = JSON.stringify(store.readKpis(weekStart));
  let fail = false;
  const measurements = createKpiMeasurements(
    store,
    {
      run: async (recipes) => ({
        basis: "b",
        outcomes: recipes.map((r) =>
          fail
            ? {
                conceptId: r.conceptId,
                status: "failed" as const,
                reason: "unknown_column",
              }
            : {
                conceptId: r.conceptId,
                status: "measured" as const,
                values: { count: 2 },
              },
        ),
      }),
      basis: () => "b",
    },
    () => now,
    () => `m-${++id}`,
  );
  const save = {
    toolName: "saveKpiRecipes",
    input: {
      weekStart,
      recipes: [
        {
          conceptId: "authored-sessions",
          sql: "select count(*) as count from activity where started_at >= :week_start_ms and started_at < :week_end_ms",
          tracks: ["count"],
        },
      ],
    },
  };
  const go = (passes: TrainerToolCall[][]) =>
    orchestrateTrainerChat(
      {
        system: TRAINER_SYSTEM_PROMPT,
        userRequest: "Authored",
        weeklyTurn: turn,
      },
      {
        generate: (() => {
          let pass = 0;
          return async () => {
            const calls = passes[pass++];
            return calls ? { toolCalls: calls } : { text: "Done." };
          };
        })(),
        executeTool: async (input) =>
          ["saveKpiRecipes", "refreshKpiMeasurements"].includes(input.toolName)
            ? executeMeasurementTool(input, measurements)
            : executeWeeklyTool(input, app),
      },
    );
  const samePass = await go([
    [{ toolName: "getWeeklyKpis", input: { weekStart } }, save],
  ]);
  expect(
    samePass.toolSteps.find((s) => s.tool === "saveKpiRecipes"),
  ).toMatchObject({
    status: "rejected",
    reason: "prior_complete_kpi_read_required",
  });
  fail = true;
  const refused = await go([
    [{ toolName: "getWeeklyKpis", input: { weekStart } }],
    [save],
  ]);
  expect(refused.toolSteps.at(-1)).toMatchObject({
    status: "rejected",
    reason: "recipe_verification_failed",
  });
  expect(measurements.recipes()).toEqual([]);
  fail = false;
  const saved = await go([
    [{ toolName: "getWeeklyKpis", input: { weekStart } }],
    [save],
    [{ toolName: "saveWeeklyKpis", input: change }],
    [{ toolName: "refreshKpiMeasurements", input: {} }],
  ]);
  expect(
    saved.toolSteps.map((s) => [s.tool, s.status, s.reason ?? null]),
  ).toEqual([
    ["getWeeklyKpis", "succeeded", null],
    ["saveKpiRecipes", "succeeded", null],
    ["saveWeeklyKpis", "rejected", "duplicate_side_effect"],
  ]);
  expect(measurements.recipes()).toMatchObject([
    { conceptId: "authored-sessions", version: 1 },
  ]);
  expect(
    store.readMeasurements(weekStart)?.concepts["authored-sessions"].success
      ?.values,
  ).toEqual({ count: 2 });
  expect(JSON.stringify(store.readKpis(weekStart))).toBe(before);
  store.saveKpis("2026-11-02", structuredClone(fixture));
  const refreshed = await go([
    [{ toolName: "refreshKpiMeasurements", input: {} }],
  ]);
  expect(refreshed.toolSteps[0]).toMatchObject({ status: "succeeded" });
  expect(refreshed.toolSteps[0].summary).toContain(`${weekStart}: refreshed`);
  expect(refreshed.toolSteps[0].summary).toContain("2026-11-02: refreshed");
  expect(refreshed.toolSteps[0].summary).toContain(
    "Reviewed points are unchanged; declared rules may advance provisional points.",
  );
  expect(
    store.readMeasurements("2026-11-02")?.concepts["authored-sessions"].success
      ?.values,
  ).toEqual({ count: 2 });
  const previousRevision = store.readMeasurements("2026-11-02")?.revision;
  const explicit = await go([
    [{ toolName: "refreshKpiMeasurements", input: { weekStart } }],
  ]);
  expect(explicit.toolSteps[0].summary).toContain(`${weekStart}: refreshed`);
  expect(explicit.toolSteps[0].summary).not.toContain("2026-11-02");
  expect(store.readMeasurements("2026-11-02")?.revision).toBe(previousRevision);
  fail = true;
  const failed = await go([
    [{ toolName: "refreshKpiMeasurements", input: {} }],
  ]);
  expect(failed.toolSteps[0].summary).toContain(
    "failed: authored-sessions (prior values kept)",
  );
  expect(failed.toolSteps[0].summary).toContain("2026-11-02: refreshed");
  const history = await go([
    [
      {
        toolName: "refreshKpiMeasurements",
        input: { weekStart: "2026-01-05" },
      },
    ],
  ]);
  expect(history.toolSteps[0]).toMatchObject({
    status: "rejected",
    reason: "invalid_measurement_week",
  });
  expect(JSON.stringify(store.readKpis(weekStart))).toBe(before);
});
