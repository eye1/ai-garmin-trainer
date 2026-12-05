import { expect, it } from "vitest";
import { planningSnapshots } from "../src/lib/ai/planning-snapshots";
import type { PlanningPreload } from "../src/lib/ai/planning-preload-contracts";
import type { TrainerToolStep } from "../src/lib/ai/tool-types";
import type { CompleteTrainingPlan } from "../src/lib/training-plan/snapshot";
import type { KpiRead } from "../src/lib/weekly/kpi-contracts";

function plan(title: string): CompleteTrainingPlan {
  return {
    plan: {
      title,
      contentMarkdown: "Walk twice.",
      revisedAt: "2026-11-23T00:00:00Z",
    },
    stale: false,
    staleAfterDays: 60,
  };
}

function kpis(weekStart: string): KpiRead {
  return {
    weekStart,
    revision: null,
    timeZone: null,
    originalId: null,
    latestId: null,
    reviewDefinedId: null,
    complete: true,
    sets: [],
    assessments: [],
    availableSets: [],
  };
}

function step(
  index: number,
  tool: TrainerToolStep["tool"],
  overrides: Partial<TrainerToolStep> = {},
): TrainerToolStep {
  return {
    index,
    tool,
    status: "succeeded",
    summary: "Authored result.",
    privacy: "local",
    ...overrides,
  };
}

const preload: PlanningPreload = {
  source: "foreground_preload",
  trainingPlan: { status: "complete", value: plan("Preloaded plan") },
  weeks: [],
};

it("returns the parsed plan and prefers the latest explicit successful read to preload", () => {
  const latest = plan("Latest plan");
  expect(planningSnapshots(preload, []).trainingPlanSnapshot).toStrictEqual(
    plan("Preloaded plan"),
  );
  expect(
    planningSnapshots(preload, [
      step(1, "getTrainingPlan", { result: plan("Earlier plan") }),
      step(2, "getTrainingPlan", { result: latest }),
    ]).trainingPlanSnapshot,
  ).toStrictEqual(latest);
});

it("does not fall back to preload after a failed or incomplete prior plan read", () => {
  expect(
    planningSnapshots(preload, [
      step(1, "getTrainingPlan", { status: "failed" }),
    ]).trainingPlanSnapshot,
  ).toBeUndefined();
  expect(
    planningSnapshots(preload, [
      step(1, "getTrainingPlan", { result: { preview: "Incomplete" } }),
    ]).trainingPlanSnapshot,
  ).toBeUndefined();
});

it("includes complete preloaded documents and KPIs, but excludes unavailable ones", () => {
  const weekStart = "2026-11-23";
  const document = { weekStart, record: null };
  const canonical = kpis(weekStart);
  expect(
    planningSnapshots(
      {
        ...preload,
        weeks: [
          {
            weekStart,
            document: { status: "complete", value: document },
            kpis: { status: "complete", value: canonical },
          },
          {
            weekStart: "2026-11-16",
            document: { status: "unavailable", reason: "incomplete" },
            kpis: { status: "unavailable", reason: "incomplete" },
          },
        ],
      },
      [],
    ),
  ).toStrictEqual({
    trainingPlanSnapshot: plan("Preloaded plan"),
    weeklySnapshots: [document],
    kpiSnapshots: [canonical],
  });
});

it("keeps only the last two successful weekly documents since invalidation, with fresh KPI sources", () => {
  const staleKpis = kpis("2026-11-02");
  const first = { weekStart: "2026-11-09", record: null };
  const recovered = kpis("2026-11-16");
  const second = {
    weekStart: recovered.weekStart,
    record: null,
    kpis: recovered,
  };
  const third = { weekStart: "2026-11-23", record: null };
  const explicit = kpis("2026-11-30");
  const failed = kpis("2026-12-07");
  expect(
    planningSnapshots(undefined, [
      step(1, "getWeeklyPlan", {
        result: {
          weekStart: staleKpis.weekStart,
          record: null,
          kpis: staleKpis,
        },
      }),
      step(2, "getWeeklyKpis", { result: staleKpis }),
      step(3, "saveWeeklyDocuments", { status: "failed" }),
      step(4, "getWeeklyPlan", { result: first }),
      step(5, "getWeeklyPlan", { result: second }),
      step(6, "getWeeklyKpis", {
        status: "rejected",
        reason: "kpi_set_unavailable",
        result: { canonical: explicit },
      }),
      step(7, "getWeeklyPlan", { result: third }),
      step(8, "getWeeklyKpis", { result: kpis(third.weekStart) }),
      step(9, "getWeeklyPlan", {
        status: "failed",
        result: { weekStart: failed.weekStart, record: null, kpis: failed },
      }),
      step(10, "getWeeklyKpis", { status: "failed", result: failed }),
      step(11, "getWeeklyKpis", {
        status: "rejected",
        reason: "kpi_set_unavailable",
      }),
    ]),
  ).toStrictEqual({
    trainingPlanSnapshot: undefined,
    weeklySnapshots: [second, third],
    kpiSnapshots: [recovered, explicit, kpis(third.weekStart)],
  });
});
