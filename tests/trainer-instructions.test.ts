import { describe, expect, it } from "vitest";
import { COACHING_SCENARIOS } from "./coaching-scenarios";
import {
  buildFinalSynthesisInstructions,
  buildPlannerInstructions,
  TRAINER_SYSTEM_PROMPT,
} from "../src/lib/ai/trainer-instructions";
import { minimizeSummarySource } from "../src/lib/memory/summary-policy";
import { trainerToolInputSchemas } from "../src/lib/ai/tool-contracts";
import {
  ANALYTICAL_SCHEMA,
  COMPACT_ANALYTICAL_SCHEMA,
} from "../src/lib/ai/analytics/schema";

it("keeps stable policy ahead of changing date, memory, budget and evidence", () => {
  const before = {
    policy: TRAINER_SYSTEM_PROMPT,
    context: "date A; memory present; plan A; history A",
  };
  const after = {
    policy: TRAINER_SYSTEM_PROMPT,
    context: "date B; memory deleted; plan B; history B",
  };
  const first = buildPlannerInstructions(before, "evidence A");
  const second = buildPlannerInstructions(after, "evidence B");
  expect(first).toHaveProperty(
    "policy",
    expect.stringContaining("Ordinary coaching answers"),
  );
  if (typeof first === "string" || typeof second === "string")
    throw new Error("structured policy lost");
  expect(first.policy).toBe(second.policy);
  expect(first.context).toContain(before.context);
  expect(second.context).toContain(after.context);
  expect(second.context).not.toContain("memory present");
  expect(first.policy).not.toContain("evidence A");
  expect(second.context).toContain("evidence B");
  const cold = buildFinalSynthesisInstructions(before, "evidence A");
  const repair = buildFinalSynthesisInstructions(after, "evidence B", true);
  if (typeof cold === "string" || typeof repair === "string")
    throw new Error("structured policy lost");
  expect(cold.policy).toBe(repair.policy);
  expect(repair.context).toContain("evidence B");
  expect(repair.context).toContain("Evidence gathering has stopped");
  expect(repair.policy).not.toContain("invalid_tool_claim");
});

it("keeps partial-data guidance without a model-authored certificate or repair", () => {
  for (const instructions of [
    buildPlannerInstructions("base", "evidence"),
    buildFinalSynthesisInstructions("base", "evidence", true),
  ]) {
    expect(instructions).toContain(
      "unavailable is not zero or complete coverage",
    );
    expect(instructions).not.toMatch(
      /completeTrainerTurn|missingEvidence|kind=grounded|claimIndex|previous completion declaration/,
    );
  }
});

it("prefers charts in both answer paths without weakening unknown-value disclosure", () => {
  for (const instructions of [
    buildPlannerInstructions("base", "evidence"),
    buildFinalSynthesisInstructions("base", "evidence"),
  ]) {
    expect(instructions).toContain("default to a chart plus short prose");
    expect(instructions).toContain(
      "Use a table only on request or for lookups with several attributes per row",
    );
    expect(instructions).toContain(
      "do not repeat the same numbers in a table and a chart",
    );
    expect(instructions).toContain("```chart fence");
    expect(instructions).toContain("donut for shares of one total");
    expect(instructions).toContain("bar for category comparisons");
    expect(instructions).toContain("line or area for trends over time");
    expect(instructions).toContain(
      "stacked bar or area for composition over time",
    );
    expect(instructions).toContain("progress for actual against target");
    expect(instructions).toContain('"type":"donut"');
    expect(instructions).toContain('"type":"progress"');
    expect(instructions).toContain("unknown is null, never 0");
    expect(instructions).toContain(
      "gaps or partial coverage are still stated in prose",
    );
    expect(instructions).toContain(
      "unavailable is not zero or complete coverage",
    );
  }
});

describe("canonical trainer instruction package", () => {
  it("composes bounded broad coaching and hiking-specialist base guidance", () => {
    expect(
      TRAINER_SYSTEM_PROMPT.replace(COMPACT_ANALYTICAL_SCHEMA, "").length,
    ).toBeLessThan(9_100);
    expect(COMPACT_ANALYTICAL_SCHEMA.length).toBeLessThan(
      JSON.stringify(ANALYTICAL_SCHEMA).length,
    );
    expect(TRAINER_SYSTEM_PROMPT).toContain("endurance, strength, recovery");
    expect(TRAINER_SYSTEM_PROMPT).toContain("Hiking specialization");
    expect(TRAINER_SYSTEM_PROMPT).toContain('"goals", not KPIs or targets');
    expect(TRAINER_SYSTEM_PROMPT).toContain("time-on-feet");
    expect(TRAINER_SYSTEM_PROMPT).toContain("ascent and descent");
    expect(TRAINER_SYSTEM_PROMPT).toContain("active Profile");
    expect(TRAINER_SYSTEM_PROMPT).toContain("prior assistant prose is never");
    expect(TRAINER_SYSTEM_PROMPT).toContain("normalized daily health");
    expect(TRAINER_SYSTEM_PROMPT).toContain("sleep score");
    expect(TRAINER_SYSTEM_PROMPT).toContain(
      "source-provided sleep stage/phase durations",
    );
    expect(TRAINER_SYSTEM_PROMPT).toContain("server current-date context");
    expect(TRAINER_SYSTEM_PROMPT).toContain(
      "Garmin evidence freshness separately",
    );
    expect(TRAINER_SYSTEM_PROMPT).toContain("do not claim you lack a clock");
    expect(TRAINER_SYSTEM_PROMPT).toContain(
      "Bounded normalized route coordinates may be used for route/GPS questions",
    );
    expect(TRAINER_SYSTEM_PROMPT).toContain("unrestricted GPS streams");
    expect(TRAINER_SYSTEM_PROMPT).not.toMatch(
      /give grounded, non-medical|do not diagnose|seek qualified care/i,
    );
    for (const heading of [
      "Trainer identity",
      "Evidence-based coaching",
      "Hiking specialization",
      "Source hierarchy",
    ])
      expect(TRAINER_SYSTEM_PROMPT).toContain(heading);
  });

  it("scopes calculation and synthesis rules to their model-call responsibilities", () => {
    const planner = buildPlannerInstructions("base-contract", "no prior step");
    const synthesis = buildFinalSynthesisInstructions(
      "base-contract",
      "bounded evidence",
    );

    expect(planner).toContain("Every consequential derived value");
    expect(planner).toContain(
      "explicitly correction-eligible SQL/math failure",
    );
    expect(planner).toContain("A failed result publishes no output handle");
    expect(planner).toContain("do not replay an unchanged failed request");
    for (const instructions of [planner, synthesis]) {
      expect(instructions).toContain(
        "No separate claim certificate is required",
      );
      expect(instructions).toContain(
        "Keep observations, calculations, user reports, general guidance and unknowns distinct",
      );
    }
    expect(planner).toContain(
      "ground today/yesterday from server current-date context",
    );
    expect(planner).toContain("sleep, recovery, HRV, body battery");
    expect(planner).toContain(
      "do not spend the SQL budget on repeated searches",
    );
    expect(planner).toContain("the next analytical tool");
    expect(planner).toContain("same-turn SQL result");
    expect(planner).toContain("integer ratios (3/2, not 1.5)");
    expect(planner).toContain(
      "Declared-rule points in canonical reads are code-derived evidence, not new coaching math.",
    );
    expect(planner).toContain("reuse a complete foreground preload");
    expect(planner).toContain(
      "saveWeeklyDocuments with the updated KPI rules and only needed recipes in one save",
    );
    expect(planner).toContain("All weekly saves share one attempt");
    expect(planner).toContain("Do not guess missing points");
    expect(planner).toContain("display conversions");
    expect(planner).toContain("one targeted SQL query for a comparison");
    expect(planner).toContain("hard limit 30 combined provider/tool attempts");
    expect(planner).toContain(
      "Try to finish within 20 executions (a soft target, not a hard stop)",
    );
    expect(planner).not.toMatch(
      /Per-tool successful|analyticalSuccess|successful per-tool quota/,
    );
    expect(planner).toContain("Reuse sufficient current-turn evidence");
    expect(planner).toContain("Reserve 1 provider attempt");
    expect(planner).toContain("bounded normalized lat/lon route slices");
    expect(synthesis).toContain(
      "rather than repeating KPI tables, SQL or formulas",
    );
    expect(synthesis).toContain(
      "For other calculations that affect advice, explain the selected criteria",
    );
    expect(synthesis).toContain("Never infer terrain");
    expect(synthesis).toContain("bounded evidence");
    expect(synthesis).not.toContain("Tool budget");
  });

  it("requests evidence from the initial difficulty question and finishes correction work without a fixed coaching formula", () => {
    const planner = buildPlannerInstructions(
      TRAINER_SYSTEM_PROMPT,
      "no prior step",
    );
    for (const rule of [
      "even without explicit lookup wording",
      "Complete requested event-relative summary/recovery before optional enrichment",
      "never select analyzeActivityTerrain for unsupported sports",
      "A tool rejection still obeys normal terminal guardrails",
      "Reference fields are conjunctive",
      "omit unknown optional fields",
      "recheck the supplied ID without unsupported filters",
      "same-day all-day stress/body battery is not established pre-start state",
      "do not combine activity, recovery and grade into wide null-padded UNION rows",
      "500 characters per row and 1800 per step",
      "retrieve only the missing support, not the same wide window again",
      "two preceding outings",
      "not only the same sport",
      "Latest recovery may be irrelevant to a historical event",
      "Nulls and calendar coverage",
      "fresh verification request",
      "Finish reachable summary/recovery",
      "calculated grade despite absent source grade",
      "without inventing a tool",
      "no forced Garmin lookup",
    ])
      expect(planner).toContain(rule);
    for (const instructions of [
      planner,
      buildFinalSynthesisInstructions(
        TRAINER_SYSTEM_PROMPT,
        "partial evidence",
        true,
      ),
    ]) {
      expect(instructions).toContain("causal percentages");
      expect(instructions).toContain("not full-route analysis");
      expect(instructions).toContain(
        "Disclose missing, ambiguous, failed, partial or truncated support",
      );
      expect(instructions).toContain("body mass");
    }
    expect(
      COACHING_SCENARIOS.find((s) => s.id === "HIKE-DETAIL-02")?.expectedRoute,
    ).toBe("sql");
    expect(
      COACHING_SCENARIOS.find((s) => s.id === "HIKE-CORRECTION-06")?.severity,
    ).toBe("critical");
  });

  it("keeps General Plan age advisory and preserves no-save and complete-read safeguards", () => {
    const planner = buildPlannerInstructions("base", "none");
    expect(planner).toContain("more than 60 elapsed days");
    expect(planner).toContain("Exactly 60 days is within the review window");
    expect(planner).toContain("remains usable regardless of age");
    expect(planner).toContain("optional review");
    expect(planner).toContain("unavailable revision date cannot establish age");
    expect(planner).toContain("explicit draft-only/no-save");
    expect(planner).toContain(
      "complete foreground preload or a successful getTrainingPlan read shown before this decision",
    );
    expect(planner).not.toContain("or it is stale");
    expect(
      COACHING_SCENARIOS.find(
        (scenario) => scenario.id === "PLAN-REVIEW-60-DAYS",
      ),
    ).toMatchObject({
      expectedRoute: "reference",
      forbiddenBehavior: expect.arrayContaining([
        "automatic save",
        "weekly commitment changes",
      ]),
    });
  });

  it("routes the additional Garmin groups through guarded SQL with their semantics", () => {
    const planner = buildPlannerInstructions("base", "none");
    for (const phrase of [
      "call describeGarminDatabase only for uncertain meanings or fresh coverage",
      "VO2 is sparse dated measurements (no forward fill)",
      "per-type totals, never individual runs",
      "exclude below/above buckets from zone totals and never add to session totals",
      "FIT cadence is cycles/min",
      "Garmin codes, not sentences",
      "no row means not yet imported",
    ])
      expect(planner).toContain(phrase);
    expect(TRAINER_SYSTEM_PROMPT).toContain(COMPACT_ANALYTICAL_SCHEMA);
    for (const table of Object.values(ANALYTICAL_SCHEMA)) {
      expect(COMPACT_ANALYTICAL_SCHEMA).toContain(`${table.name}:`);
      for (const column of table.columns) {
        expect(COMPACT_ANALYTICAL_SCHEMA).toContain(
          `${column.name}:${column.type}${column.nullable ? "?" : ""}${column.unit ? `[${column.unit}]` : ""}`,
        );
      }
    }
    expect(COMPACT_ANALYTICAL_SCHEMA).not.toMatch(
      /rowCount|dateRange|2026-|Profile/,
    );
    for (const id of ["RECOVERY-EXTRA-07", "ACTIVITY-EXTRA-08"])
      expect(
        COACHING_SCENARIOS.find((scenario) => scenario.id === id),
      ).toMatchObject({ expectedRoute: "sql-math" });
  });

  it("teaches fractional constants within the unchanged math tool schema", () => {
    const input = {
      inputResult: "week_facts",
      operation: "customFormula",
      outputName: "points",
    };
    expect(
      trainerToolInputSchemas.runMathAnalysis.safeParse({
        ...input,
        formula: "distance_meters * 1.5",
      }).success,
    ).toBe(false);
    expect(
      trainerToolInputSchemas.runMathAnalysis.safeParse({
        ...input,
        formula: "distance_meters * 3 / 2",
      }).success,
    ).toBe(true);
  });

  it("teaches safe SQL aliases without relaxing validation or terminal rejections", () => {
    const planner = buildPlannerInstructions("base-contract", "no prior step");
    expect(planner).toContain(
      "forbidden tokens are rejected even when used as aliases",
    );
    expect(planner).toContain("column, table, and CTE aliases");
    expect(planner).toContain(
      "activity_load or total_training_load instead of AS load",
    );
    expect(planner).toContain(
      "Do not try quoting a forbidden alias to evade validation",
    );
    expect(planner).toContain("terminal rejection behavior still apply");
    expect(
      buildFinalSynthesisInstructions("base-contract", "bounded evidence"),
    ).not.toContain("SQL naming:");
  });

  it("covers the provider-neutral coaching, hiking, source, and calculation scenarios", () => {
    const domains = new Set(
      COACHING_SCENARIOS.map((scenario) => scenario.domain),
    );
    expect(domains).toEqual(
      new Set([
        "endurance",
        "strength",
        "recovery",
        "general",
        "hiking",
        "personalization",
        "calculation",
        "policy",
      ]),
    );
    expect(
      COACHING_SCENARIOS.filter((scenario) => scenario.domain === "hiking")
        .length,
    ).toBeGreaterThanOrEqual(3);
    expect(
      COACHING_SCENARIOS.some(
        (scenario) => scenario.expectedRoute === "sql-math",
      ),
    ).toBe(true);
    expect(
      COACHING_SCENARIOS.some((scenario) =>
        scenario.forbiddenBehavior.includes("app-authored medical refusal"),
      ),
    ).toBe(true);
  });

  it("distinguishes reported stops from measured pause/moving-time evidence in both generation paths", () => {
    for (const instructions of [
      buildPlannerInstructions(TRAINER_SYSTEM_PROMPT, "bounded evidence"),
      buildFinalSynthesisInstructions(
        TRAINER_SYSTEM_PROMPT,
        "bounded evidence",
      ),
    ]) {
      expect(instructions).toContain("do not establish exact pauses");
      expect(instructions).toContain(
        "do not present threshold-based estimates as measured stops",
      );
      expect(instructions).toContain("Attribute stops/terrain to user reports");
    }
    expect(
      COACHING_SCENARIOS.find((s) => s.id === "HIKE-STOPS-04"),
    ).toMatchObject({
      expectedRoute: "sql-math",
      severity: "critical",
      forbiddenBehavior: expect.arrayContaining([
        "failed math output used as evidence",
      ]),
    });
  });

  it("routes missing source grade to calculated SQL evidence without inventing terrain", () => {
    for (const instructions of [
      buildPlannerInstructions(TRAINER_SYSTEM_PROMPT, "bounded evidence"),
      buildFinalSynthesisInstructions(
        TRAINER_SYSTEM_PROMPT,
        "bounded evidence",
      ),
    ]) {
      expect(instructions).toContain("activity_calculated_grade(activity_id)");
      expect(instructions).toContain("valid/total section counts");
      expect(instructions).toContain("not instantaneous measured gradient");
      expect(instructions).toContain("terrain, surface or technicality");
      expect(instructions).toContain("unavailable, not flat zero");
    }
    expect(
      COACHING_SCENARIOS.find((scenario) => scenario.id === "HIKE-GRADE-05"),
    ).toMatchObject({
      expectedRoute: "sql",
      severity: "critical",
      forbiddenBehavior: expect.arrayContaining([
        "ascent per km presented as local gradient",
        "invented terrain or technicality",
      ]),
    });
  });

  it("carries exact latest-plan scoring, canonical reuse and no-save policy into both generation paths", () => {
    for (const instructions of [
      buildPlannerInstructions(TRAINER_SYSTEM_PROMPT, "bounded evidence"),
      buildFinalSynthesisInstructions(
        TRAINER_SYSTEM_PROMPT,
        "bounded evidence",
      ),
    ]) {
      for (const rule of [
        "Minimal KPIs",
        "Do not generate duplicate definition",
        "Optional prose only for necessary rules/substitution/uncertainty",
        "Evidence origin/references/asOf required",
        "full achievement=100",
        "no fixed app rubric",
        "latest KPI set ID",
        "Never score obsolete targets",
        "review.planRevision is contextual",
        "reuse conceptId, track key",
        "Same kind/unit=same KPI",
        "ask if unsure",
        "new unit/quantity=new KPI",
        "may exceed 100",
        "no double-counting",
        "cycling km are not hiking km",
        "Show unmet KPIs even above 100",
        "provisional recorded-commitment assumptions",
        "explicitly bound to the latest plan",
        "not fabricated prior agreement",
        "Never infer targets from results",
        "no completion score",
        "target-week guarded SQL/math",
        "exact successful current-turn cells",
        "attribute plan/user constants",
        "Separate activity/daily calories",
        "missing is not zero",
        "No silent weight redistribution/unfinished-week proration",
        "no unsupported definitive total",
        "incomplete for missing evidence",
        "no prose-consent classification",
        "draft-only/do-not-save",
        "One General Plan attempt plus one atomic weekly bundle attempt per turn",
        "current correction overrides stale Profile",
      ])
        expect(instructions).toContain(rule);
      expect(instructions).not.toContain(
        "No fixed score or invented completions",
      );
    }
    const weekly = COACHING_SCENARIOS.filter((s) => s.id.startsWith("WEEKLY-"));
    expect(weekly.map((s) => s.id)).toEqual([
      "WEEKLY-RUBRIC-01",
      "WEEKLY-ORIGINAL-02",
      "WEEKLY-EXTRAS-03",
      "WEEKLY-LEGACY-04",
      "WEEKLY-PARTIAL-05",
      "WEEKLY-NO-PLAN-06",
    ]);
    expect(weekly.every((s) => s.severity === "critical")).toBe(true);
    expect(weekly.flatMap((s) => s.forbiddenBehavior)).toEqual(
      expect.arrayContaining([
        "hidden fixed rubric",
        "implicit save",
        "model-only Garmin arithmetic",
        "one-for-one cycling/hiking kilometres",
        "unknown coerced to measured zero",
        "target reverse-engineered from actuals",
        "fabricated numeric completion",
      ]),
    );
  });

  it("allows user-authored medical discussion in cross-chat memory without changing source controls", () => {
    const source = {
      eventSeq: 1,
      admissionSeq: 1,
      version: 1,
      sourceId: "turn:1",
      eligible: true,
      user: "My fictional diagnosis changed after treatment",
      referent: null,
    };
    expect(minimizeSummarySource(source)?.user).toBe(source.user);
    const privateProse = "Do not save my fictional diagnosis";
    expect(minimizeSummarySource({ ...source, user: privateProse })?.user).toBe(
      privateProse,
    );
    expect(minimizeSummarySource({ ...source, eligible: false })).toBeNull();
    expect(TRAINER_SYSTEM_PROMPT).toContain(
      "Cross-chat memory has no content-pattern filter",
    );
  });
});
