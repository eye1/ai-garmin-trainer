import { describe, expect, it } from "vitest";
import { trainerToolContracts } from "../src/lib/ai/tool-contracts";
import { hasToolEffect } from "../src/lib/ai/tool-effects";
import type { TrainerToolName } from "../src/lib/ai/tool-types";

const members: Record<Parameters<typeof hasToolEffect>[1], TrainerToolName[]> =
  {
    planningSave: [
      "saveTrainingPlan",
      "saveWeeklyDocuments",
      "saveWeeklyKpis",
      "saveKpiRecipes",
    ],
    weeklySave: ["saveWeeklyDocuments", "saveWeeklyKpis", "saveKpiRecipes"],
    correctableWeeklySave: ["saveWeeklyDocuments", "saveWeeklyKpis"],
    retainsFailedInput: [
      "saveWeeklyDocuments",
      "saveWeeklyKpis",
      "saveKpiRecipes",
    ],
    invalidatesWeeklyEvidence: [
      "saveWeeklyDocuments",
      "saveWeeklyKpis",
      "saveKpiRecipes",
      "refreshKpiMeasurements",
      "runGarminSync",
    ],
    localAction: [
      "saveTrainingPlan",
      "saveWeeklyDocuments",
      "saveWeeklyKpis",
      "saveKpiRecipes",
      "refreshKpiMeasurements",
      "runGarminSync",
      "forceRefreshActivityDetail",
    ],
    refreshesWeeklyView: [
      "saveWeeklyDocuments",
      "saveWeeklyKpis",
      "saveKpiRecipes",
      "refreshKpiMeasurements",
    ],
    connectorAction: ["runGarminSync", "forceRefreshActivityDetail"],
    reportsInterruptionAction: [
      "saveTrainingPlan",
      "saveWeeklyDocuments",
      "runGarminSync",
      "forceRefreshActivityDetail",
    ],
  };

describe("trainer tool effects", () => {
  const cases = (Object.keys(members) as (keyof typeof members)[]).map(
    (effect) => ({ effect, expected: members[effect] }),
  );

  it.each(cases)(
    "declares exactly the $effect tools",
    ({ effect, expected }) => {
      const matching = Object.keys(trainerToolContracts).filter((tool) =>
        hasToolEffect(tool, effect),
      );
      expect(new Set(matching)).toEqual(new Set(expected));
    },
  );

  it.each(cases)("ignores unknown tools for $effect", ({ effect }) => {
    for (const tool of [
      "providerToolSelection",
      "unknown",
      "__proto__",
      "constructor",
    ]) {
      expect(hasToolEffect(tool, effect)).toBe(false);
    }
  });
});
