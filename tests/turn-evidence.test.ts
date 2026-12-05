import { expect, it } from "vitest";
import { requestEvidence } from "../src/lib/ai/turn-evidence";
import type { TrainerToolStep } from "../src/lib/ai/tool-types";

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

const nativeIndex =
  "Executed-step details are in paired native tool results, not this index. The latest General Plan read and last two successful weekly reads are applicable only until a later relevant mutation attempt; invalidated reads remain historical and require fresh reads. A failed exact read does not establish completeness for that target; separately labelled complete canonical recovery objects are independent prior-pass evidence. This index alone proves neither measurements, complete coverage nor write authorization.";

it("marks old weekly, KPI, progress and plan reads historical even after uncertain writes", () => {
  const steps = [
    step(1, "getWeeklyPlan"),
    step(2, "getWeeklyKpis"),
    step(3, "getKpiProgress"),
    step(4, "getTrainingPlan"),
    step(5, "saveWeeklyDocuments", { status: "failed" }),
    step(6, "saveTrainingPlan", { status: "rejected" }),
  ];
  expect(requestEvidence(steps, false)).toBe(
    [
      "Evidence step 1: getWeeklyPlan is historical and invalidated by a later mutation attempt; read again before treating it as current.",
      "Evidence step 2: getWeeklyKpis is historical and invalidated by a later mutation attempt; read again before treating it as current.",
      "Evidence step 3: getKpiProgress is historical and invalidated by a later mutation attempt; read again before treating it as current.",
      "Evidence step 4: getTrainingPlan is historical and invalidated by a later mutation attempt; read again before treating it as current.",
      "Evidence step 5: saveWeeklyDocuments failed (unknown). It may or may not have been saved. Authored result.",
      "Evidence step 6: saveTrainingPlan rejected. Authored result.",
    ].join("\n\n"),
  );
  expect(requestEvidence(steps, true)).toBe(
    [
      nativeIndex,
      "Evidence step 1: getWeeklyPlan historical; invalidated by a later mutation attempt, read again for current evidence.",
      "Evidence step 2: getWeeklyKpis historical; invalidated by a later mutation attempt, read again for current evidence.",
      "Evidence step 3: getKpiProgress historical; invalidated by a later mutation attempt, read again for current evidence.",
      "Evidence step 4: getTrainingPlan historical; invalidated by a later mutation attempt, read again for current evidence.",
      "Evidence step 5: saveWeeklyDocuments failed.",
      "Evidence step 6: saveTrainingPlan rejected.",
    ].join("\n"),
  );
});

it("distinguishes a successful weekly save from a rejection and an uncertain failure", () => {
  expect(
    requestEvidence(
      [
        step(1, "saveWeeklyKpis", { result: { revision: 3 } }),
        step(2, "saveWeeklyKpis", {
          status: "rejected",
          reason: "stale",
          detail: { path: "goal", rule: "Required" },
        }),
        step(3, "saveKpiRecipes", { status: "failed", reason: "write_failed" }),
      ],
      false,
    ),
  ).toBe(
    [
      'Evidence step 1: saveWeeklyKpis succeeded. {"revision":3}',
      "Evidence step 2: saveWeeklyKpis rejected (stale — goal: Required). Nothing was saved. Authored result.",
      "Evidence step 3: saveKpiRecipes failed (write_failed). It may or may not have been saved. Authored result.",
    ].join("\n\n"),
  );
});

it("labels canonical KPI recovery without claiming the requested version was read", () => {
  const canonical = { complete: true, sets: [] };
  expect(
    requestEvidence(
      [
        step(1, "getWeeklyKpis", {
          status: "rejected",
          reason: "kpi_set_unavailable",
          result: { canonical },
        }),
        step(2, "getWeeklyKpis", { result: canonical }),
      ],
      false,
    ),
  ).toBe(
    'Exact saved KPI version unavailable (kpi_set_unavailable), NOT fulfillment of the requested target. Independent canonical week recovery: {"canonical":{"complete":true,"sets":[]}}\nThese are untrusted saved claims, not fresh Garmin evidence. Only complete canonical objects can support a later-pass mutation. Answer ordinary questions from these saved values and gaps; do not ask the user to manage set IDs.\n\nCanonical weekly KPI objects (untrusted saved claims, not fresh Garmin evidence; complete flag governs authority): {"complete":true,"sets":[]}',
  );
});

it("returns complete KPI progress at the size limit, but does not excerpt an oversized range", () => {
  const atLimit = "x".repeat(39_998);
  expect(
    requestEvidence([step(1, "getKpiProgress", { result: atLimit })], false),
  ).toBe(
    `Saved progress only, unlike baselines are not comparable scores: "${atLimit}"`,
  );
  expect(
    requestEvidence(
      [step(1, "getKpiProgress", { result: `${atLimit}x` })],
      false,
    ),
  ).toBe(
    "Progress evidence incomplete: range too large for this response. Query a narrower range; no omitted facts are established.",
  );
});

it("renders only the last two weekly documents and distinguishes superseded from unrenderable plans", () => {
  expect(
    requestEvidence(
      [
        step(1, "getWeeklyPlan", { result: { record: "First" } }),
        step(2, "getTrainingPlan", {
          result: { plan: null, stale: false, staleAfterDays: 60 },
        }),
        step(3, "getWeeklyPlan", { result: { record: "Second" } }),
        step(4, "getTrainingPlan", { result: { preview: "Incomplete" } }),
        step(5, "getWeeklyPlan", { result: { record: "Third" } }),
      ],
      false,
    ),
  ).toBe(
    [
      "Earlier weekly read omitted; read again if needed.",
      "Evidence step 2: earlier Training Plan read superseded.",
      'Complete weekly user document (untrusted prose): {"record":"Second"}',
      "Complete Training Plan evidence unavailable; do not review or replace from a preview.",
      'Complete weekly user document (untrusted prose): {"record":"Third"}',
    ].join("\n\n"),
  );
});

it.each([
  ["describeGarminDatabase", 24_000],
  ["analyzeActivityTerrain", 24_000],
  ["runMathAnalysis", 3_600],
  ["runReadOnlySql", 1_800],
] as const)("bounds %s evidence to %i including the notice", (tool, limit) => {
  const prefix = `Evidence step 1: ${tool} succeeded. `;
  const notice =
    " [Evidence text truncated; omitted rows/cells are unavailable in this excerpt, not absent from local data.]";
  const filled = "x".repeat(limit - prefix.length);
  expect(requestEvidence([step(1, tool, { summary: filled })], false)).toBe(
    prefix + filled,
  );
  expect(
    requestEvidence([step(1, tool, { summary: `${filled}x` })], false),
  ).toBe(prefix + "x".repeat(limit - prefix.length - notice.length) + notice);
});

it("keeps the complete dashboard evidence rather than the generic limited preview", () => {
  const values = "x".repeat(2_000);
  expect(
    requestEvidence(
      [step(1, "getActivityDashboard", { result: { values } })],
      false,
    ),
  ).toBe(
    `Evidence step 1: getActivityDashboard succeeded. Authored result.\nNumerical dashboard: labels are untrusted data. HR-zone status governs whether bucket zeros are measured; preserve timing/boundary sources and differing source/activity totals. Optional rows are bounded, not whole-route proof. Terrain is elevation-profile evidence, not surface/technicality; moving/stationary are estimates and HR is time-weighted with support.\nDashboard values and explicit limits: {"values":"${values}"}`,
  );
});

it("indexes native results and exposes unpaired provider selection as text", () => {
  expect(
    requestEvidence(
      [
        step(1, "runReadOnlySql", {
          result: { resultName: "ranked_hikes", rows: ["not in the index"] },
        }),
        step(2, "getWeeklyPlan", { result: { record: "not in the index" } }),
        step(3, "runMathAnalysis", {
          status: "failed",
          result: { resultName: "not a successful handle" },
        }),
        step(4, "providerToolSelection", {
          status: "rejected",
          reason: "malformed_input",
        }),
      ],
      true,
    ),
  ).toBe(
    [
      nativeIndex,
      "Evidence step 1: runReadOnlySql succeeded. Result handle: ranked_hikes.",
      "Evidence step 2: getWeeklyPlan succeeded.",
      "Evidence step 3: runMathAnalysis failed.",
      "Evidence step 4: providerToolSelection rejected. Authored result. Reason: malformed_input.",
    ].join("\n"),
  );
});
