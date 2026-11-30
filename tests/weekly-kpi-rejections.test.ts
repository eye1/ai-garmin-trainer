import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { migrateDatabase } from "../src/lib/db/migrations";
import { createWeeklyStore } from "../src/lib/db/weekly-repository";
import { orchestrateTrainerChat } from "../src/lib/ai/orchestrator";
import { executeWeeklyTool } from "../src/lib/ai/tool-weekly";
import { TRAINER_SYSTEM_PROMPT } from "../src/lib/ai/trainer-instructions";
import { createWeekly } from "../src/lib/weekly/application";
import type {
  KpiChange,
  KpiSetInput,
  WeeklyKpis,
} from "../src/lib/weekly/kpi-contracts";
import type { WeeklyTurn } from "../src/lib/weekly/contracts";
import type { TrainerToolCall } from "../src/lib/ai/tool-types";

// Authored synthetic incident shape: Monday 2026-11-30, previous week 2026-11-23
// with a planned original and an adaptation of nine items, no assessment, no review.
const now = new Date("2026-11-30T12:00:00Z");
const previousWeek = "2026-11-23";
const currentWeek = "2026-11-30";
const turn: WeeklyTurn = {
  conversationId: "authored",
  turnId: "user",
  previousAssistantId: null,
  timeZone: "UTC",
};
let db: Database.Database;
let app: ReturnType<typeof createWeekly>;
let id = 0;

function items(proportional = false): KpiSetInput["items"] {
  return Array.from({ length: 9 }, (_, index) => ({
    id: `item-${index + 1}`,
    conceptId: `concept-${index + 1}`,
    label: `Authored KPI ${index + 1}`,
    tracks: [
      {
        key: "minutes",
        kind: "numeric" as const,
        unit: "min",
        meaning: `Authored duration ${index + 1}`,
        target: { comparator: "at-least" as const, value: 60 },
        availablePoints: 10,
        ...(proportional
          ? { pointsRule: { kind: "proportional" as const } }
          : {}),
      },
    ],
  }));
}
function seed(week: string) {
  const state: WeeklyKpis = {
    revision: "seed",
    timeZone: "UTC",
    originalId: "original",
    latestId: "adapted",
    reviewDefinedId: null,
    sets: [
      {
        id: "original",
        origin: "planned",
        savedAt: "2026-11-23T08:00:00.000Z",
        items: items(),
      },
      {
        id: "adapted",
        origin: "adaptation",
        savedAt: "2026-11-25T08:00:00.000Z",
        items: items(),
      },
    ],
    assessments: [],
  };
  createWeeklyStore(() => db).saveKpis(week, state);
}
const adaptation = (): KpiChange => ({
  weekStart: previousWeek,
  commitment: { origin: "adaptation", items: items(true) },
});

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

async function run(passes: TrainerToolCall[][]) {
  let pass = 0;
  const systems: string[] = [];
  const result = await orchestrateTrainerChat(
    {
      system: TRAINER_SYSTEM_PROMPT,
      userRequest: "Rescore last week",
      weeklyTurn: turn,
      debug: { enabled: true, provider: "ollama", model: "authored" },
    },
    {
      generate: async ({ system }) => {
        systems.push(
          typeof system === "string"
            ? system
            : `${system.policy}\n${system.context}`,
        );
        const calls = passes[pass++];
        return calls ? { toolCalls: calls } : { text: "Done." };
      },
      executeTool: async (input) => executeWeeklyTool(input, app),
    },
  );
  return { result, systems };
}
const read = (weekStart: string): TrainerToolCall => ({
  toolName: "getWeeklyKpis",
  input: { weekStart },
});

it("rescores the unreviewed, unassessed previous week with proportional points", async () => {
  seed(previousWeek);
  const { result } = await run([
    [read(previousWeek)],
    [{ toolName: "saveWeeklyKpis", input: adaptation() }],
  ]);
  expect(result.toolSteps.map((s) => [s.tool, s.status, s.reason])).toEqual([
    ["getWeeklyKpis", "succeeded", undefined],
    ["saveWeeklyKpis", "succeeded", undefined],
  ]);
  const saved = app.readKpis(previousWeek);
  expect(saved.availableSets).toHaveLength(3);
  expect(saved.originalId).toBe("original");
  expect(saved.latestId).not.toBe("adapted");
  const latest = saved.sets.find((set) => set.id === saved.latestId)!;
  expect(latest.items[0].tracks[0].pointsRule).toEqual({
    kind: "proportional",
  });
});

it("rescores the previous week through saveWeeklyDocuments.kpiChanges and refuses reviewed, assessed and older weeks", async () => {
  seed(previousWeek);
  const bundle = (change: KpiChange): TrainerToolCall[] => [
    {
      toolName: "saveWeeklyDocuments",
      input: { changes: [], kpiChanges: [change] },
    },
  ];
  const { result } = await run([[read(previousWeek)], bundle(adaptation())]);
  expect(result.toolSteps.map((s) => [s.tool, s.status])).toEqual([
    ["getWeeklyKpis", "succeeded"],
    ["saveWeeklyDocuments", "succeeded"],
  ]);
  expect(app.readKpis(previousWeek).availableSets).toHaveLength(3);

  // Reviewed: the narrative review closes the week to adaptation.
  const reviewed = "2026-11-16";
  seed(reviewed);
  createWeeklyStore(() => db).save({
    weekStart: reviewed,
    timeZone: "UTC",
    revision: "r",
    original: null,
    latest: null,
    review: {
      title: "Review",
      contentMarkdown: "Reviewed",
      revision: "rr",
      savedAt: "2026-11-22T09:00:00.000Z",
      asOf: "2026-11-22T09:00:00.000Z",
      planRevision: null,
    },
  });
  const older = await run([
    [read(reviewed)],
    bundle({ ...adaptation(), weekStart: reviewed }),
  ]);
  const refusal = older.result.toolSteps.at(-1)!;
  expect(refusal).toMatchObject({
    status: "rejected",
    reason: "historical_or_distant_plan_read_only",
    detail: { path: "kpiChanges[0].weekStart" },
  });
});

it("names the code, path and rule of a partial assessment rejection", async () => {
  seed(currentWeek);
  const partial: KpiChange = {
    weekStart: currentWeek,
    assessments: [
      {
        setId: "adapted",
        asOf: "2026-11-30T11:00:00.000Z",
        status: "supported",
        totalPoints: 10,
        extras: [],
        items: [
          {
            itemId: "item-1",
            status: "supported",
            actuals: [{ trackKey: "minutes", value: 60, awardedPoints: 10 }],
            evidence: { origin: "garmin", references: [] },
          },
        ],
      },
    ],
  };
  const { result } = await run([
    [read(currentWeek)],
    [{ toolName: "saveWeeklyKpis", input: partial }],
  ]);
  const save = result.toolSteps.find((s) => s.tool === "saveWeeklyKpis")!;
  expect(save.status).toBe("rejected");
  expect(save.reason).toBe("invalid_kpi_content");
  expect(save.detail).toMatchObject({
    path: "assessments[0].items",
    rule: expect.stringContaining("all 9"),
  });
  expect(result.text).toContain("assessments[0].items");
  expect(result.text).not.toContain("safety guardrails");
});

// ---- Model feedback and the one corrected retry --------------------------------

function assessmentFor(items: number[]): KpiChange {
  return {
    weekStart: currentWeek,
    assessments: [
      {
        setId: "adapted",
        asOf: "2026-11-30T11:00:00.000Z",
        status: "supported",
        totalPoints: 10 * items.length,
        extras: [],
        items: items.map((n) => ({
          itemId: `item-${n}`,
          status: "supported" as const,
          actuals: [{ trackKey: "minutes", value: 60, awardedPoints: 10 }],
          evidence: { origin: "garmin" as const, references: [] },
        })),
      },
    ],
  };
}
const all9 = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const save = (input: KpiChange): TrainerToolCall => ({
  toolName: "saveWeeklyKpis",
  input,
});

it("shows the rejection to the model and accepts exactly one corrected save", async () => {
  seed(currentWeek);
  const { result, systems } = await run([
    [read(currentWeek)],
    [save(assessmentFor([1]))],
    [save(assessmentFor(all9))],
  ]);
  expect(result.toolSteps.map((s) => [s.tool, s.status, s.reason])).toEqual([
    ["getWeeklyKpis", "succeeded", undefined],
    ["saveWeeklyKpis", "rejected", "invalid_kpi_content"],
    ["saveWeeklyKpis", "succeeded", undefined],
  ]);
  // The model's next planning pass carries the exact path and rule.
  const afterRejection = systems[2];
  expect(afterRejection).toContain("assessments[0].items");
  expect(afterRejection).toContain("all 9 set items");
  // The retry used the pre-rejection read: no fresh read was needed or run.
  expect(app.readKpis(currentWeek).assessments).toHaveLength(1);
  expect(result.text).toBe("Done.");
});

it("stops after a second rejection and names it in the reply", async () => {
  seed(currentWeek);
  const { result } = await run([
    [read(currentWeek)],
    [save(assessmentFor([1]))],
    [save(assessmentFor([1, 2]))],
    [save(assessmentFor(all9))],
  ]);
  const saves = result.toolSteps.filter((s) => s.tool === "saveWeeklyKpis");
  expect(saves.map((s) => s.status)).toEqual(["rejected", "rejected"]);
  expect(result.providerCalls).toBe(3);
  expect(result.text).toContain("assessments[0].items");
  expect(result.text).toContain("got 2");
  expect(result.text).toContain("Nothing was saved");
  expect(result.text).toContain("second attempt was rejected too");
  expect(result.text).not.toContain("safety guardrails");
  expect(app.readKpis(currentWeek).assessments).toEqual([]);
});

it("discards the dependent batch tail after a rejection", async () => {
  seed(currentWeek);
  const { result } = await run([
    [read(currentWeek)],
    [save(assessmentFor([1])), save(assessmentFor(all9))],
    [save(assessmentFor(all9))],
  ]);
  const saves = result.toolSteps.filter((s) => s.tool === "saveWeeklyKpis");
  // The same-batch tail never ran: its save is the one from the next pass,
  // after the model saw the rejection. Read, batch, correction, final answer.
  expect(saves.map((s) => s.status)).toEqual(["rejected", "succeeded"]);
  expect(result.toolSteps.map((s) => s.index)).toEqual([1, 2, 3]);
  expect(result.providerCalls).toBe(4);
});

it("never retries after an unexpected failure, and keeps its detail", async () => {
  seed(currentWeek);
  const failing = {
    ...app,
    saveKpis: () => {
      throw new Error("SQLITE_BUSY: database is locked");
    },
  };
  let pass = 0;
  const passes: TrainerToolCall[][] = [
    [read(currentWeek)],
    [save(assessmentFor(all9))],
    [save(assessmentFor(all9))],
  ];
  const result = await orchestrateTrainerChat(
    {
      system: TRAINER_SYSTEM_PROMPT,
      userRequest: "Save",
      weeklyTurn: turn,
      debug: { enabled: true, provider: "ollama", model: "authored" },
    },
    {
      generate: async () => {
        const calls = passes[pass++];
        return calls ? { toolCalls: calls } : { text: "Done." };
      },
      executeTool: async (input) =>
        executeWeeklyTool(input, failing as unknown as typeof app),
    },
  );
  const saves = result.toolSteps.filter((s) => s.tool === "saveWeeklyKpis");
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({
    status: "failed",
    reason: "weekly_persistence_uncertain",
    detail: {
      errorClass: "Error",
      message: expect.stringContaining("SQLITE_BUSY"),
    },
  });
  expect(result.providerCalls).toBe(2);
  expect(result.text).toContain("SQLITE_BUSY");
  expect(result.text).toContain("may or may not have been saved");
});

it("still refuses a save after a successful save", async () => {
  seed(currentWeek);
  const { result } = await run([
    [read(currentWeek)],
    [save(assessmentFor(all9))],
    [read(currentWeek)],
    [save(assessmentFor(all9))],
  ]);
  const saves = result.toolSteps.filter((s) => s.tool === "saveWeeklyKpis");
  expect(saves.map((s) => [s.status, s.reason])).toEqual([
    ["succeeded", undefined],
    ["rejected", "duplicate_side_effect"],
  ]);
});

it("does not allow a second save after a rejected save plus a failed retry", async () => {
  seed(currentWeek);
  const { result } = await run([
    [read(currentWeek)],
    [save(assessmentFor([1]))],
    [save(assessmentFor(all9))],
    [read(currentWeek)],
    [save(assessmentFor(all9))],
  ]);
  const saves = result.toolSteps.filter((s) => s.tool === "saveWeeklyKpis");
  expect(saves.map((s) => [s.status, s.reason])).toEqual([
    ["rejected", "invalid_kpi_content"],
    ["succeeded", undefined],
    ["rejected", "duplicate_side_effect"],
  ]);
});

it("answers with the exact reason when the model ends in prose after a rejection", async () => {
  seed(currentWeek);
  let pass = 0;
  const passes: TrainerToolCall[][] = [
    [read(currentWeek)],
    [save(assessmentFor([1]))],
  ];
  const result = await orchestrateTrainerChat(
    { system: TRAINER_SYSTEM_PROMPT, userRequest: "Save", weeklyTurn: turn },
    {
      generate: async () => {
        const calls = passes[pass++];
        return calls
          ? { toolCalls: calls }
          : { text: "All saved, great week!" };
      },
      executeTool: async (input) => executeWeeklyTool(input, app),
    },
  );
  expect(result.text).not.toContain("All saved");
  expect(result.text).toContain("assessments[0].items");
  expect(result.text).toContain("Nothing was saved");
});

// ---- Local debug trace -----------------------------------------------------------

it("keeps a rejected save beyond the step cap with its full input and detail", async () => {
  seed(currentWeek);
  const filler: TrainerToolCall[][] = Array.from({ length: 5 }, () => [
    read(currentWeek),
  ]);
  const bad = assessmentFor([1]);
  const { result } = await run([...filler, [save(bad)]]);
  const trace = result.debugTrace!;
  expect(result.toolSteps.length).toBeGreaterThan(5);
  const kept = trace.toolSteps.find((s) => s.tool === "saveWeeklyKpis")!;
  expect(kept).toBeDefined();
  expect(kept.index).toBe(6);
  expect(kept.status).toBe("rejected");
  expect(kept.validatedInput).toEqual(bad);
  expect(kept.detail).toMatchObject({ path: "assessments[0].items" });
  expect(trace.truncated).toBe(true);
  // Reads beyond the cap stay dropped.
  expect(
    trace.toolSteps.filter((s) => s.tool === "getWeeklyKpis"),
  ).toHaveLength(4);
});

it("keeps schema-rejected weekly saves with the provider's input and issue paths", async () => {
  seed(currentWeek);
  const malformed = {
    weekStart: currentWeek,
    assessments: [{ setId: "adapted" }],
  };
  const { result } = await run([
    [read(currentWeek)],
    [{ toolName: "saveWeeklyKpis", input: malformed }],
  ]);
  const kept = result.debugTrace!.toolSteps.find(
    (s) => s.reason === "malformed_input",
  )!;
  expect(kept.rawInput).toEqual(malformed);
  expect(kept.detail).toMatchObject({
    issues: expect.arrayContaining([
      expect.objectContaining({ path: "assessments[0].asOf" }),
    ]),
  });
  expect(result.text).toContain("assessments[0].asOf");
});
