import { expect, it } from "vitest";
import {
  INVALID_PROVIDER_RESPONSE,
  budgetWrapUpText,
  savedPlanningResultText,
  toolFailureLimitationText,
  unrecoveredWeeklySave,
  weeklySaveLimitationText,
} from "../src/lib/ai/turn-fallback-text";
import type { TrainerToolStep } from "../src/lib/ai/tool-types";

function step(
  tool: TrainerToolStep["tool"],
  overrides: Partial<TrainerToolStep> = {},
): TrainerToolStep {
  return {
    index: 1,
    tool,
    status: "rejected",
    summary: "Authored result.",
    privacy: "local",
    ...overrides,
  };
}

const budget =
  "I stopped gathering evidence within the 30-execution allowance. I could not produce a verified final analysis from the available results; any requested Garmin metrics not established by those results remain unverified.";

it("keeps the fixed response for empty or malformed output", () => {
  expect(INVALID_PROVIDER_RESPONSE).toBe(
    "I could not get a valid response from the configured model. The response was empty or malformed.",
  );
});

it.each([
  [
    "multiple_tool_calls",
    "I tried to continue the local Garmin analysis, but the model selected multiple tools at once. I did not run an unsafe action. Please ask me to retry the ranking with one SQL query, or narrow the criteria you want me to use.",
  ],
  [
    "multiple_tool_calls_with_side_effect",
    "The model selected more than one local action, but this trainer now supports sequential valid tool execution. I could not run this response for another validation reason; please retry with a narrower Garmin request.",
  ],
  ["tool_budget_exceeded", budget],
  [
    "multiple_tool_calls_no_safe_tool",
    "The model selected multiple tools, but none was safe and valid to run as the next single action. I did not execute them blindly; please retry with one narrower local Garmin request.",
  ],
  [
    "malformed_input",
    "I could not select a safe local Garmin tool for that response, so I did not execute any tool. Please retry with one narrower request.",
  ],
])(
  "explains provider selection reason %s before other failures",
  (reason, expected) => {
    expect(
      toolFailureLimitationText([
        step("runReadOnlySql"),
        step("providerToolSelection", { index: 2, reason }),
      ]),
    ).toBe(expected);
  },
);

it("distinguishes one SQL attempt without detail from several with correction guidance", () => {
  expect(toolFailureLimitationText([step("runReadOnlySql")])).toBe(
    "I couldn't complete that local Garmin ranking after one SQL attempt. I can try again with a simpler ranking such as duration, distance, elevation gain, calories, or heart rate if you choose one.",
  );
  expect(
    toolFailureLimitationText([
      step("runReadOnlySql", { status: "succeeded" }),
      step("runReadOnlySql", {
        index: 2,
        reason: "invalid_sql",
        correctionHint: "Use a supported column.",
      }),
    ]),
  ).toBe(
    "I couldn't complete that local Garmin ranking after 2 SQL attempts. Reason: invalid_sql. Use a supported column.",
  );
});

it.each([
  [
    "kpi_set_unavailable",
    { canonical: { complete: true, sets: [] } },
    "The requested saved goals version is unavailable for that week. No goals are saved for that week. This read changed nothing.",
  ],
  [
    "kpi_set_unavailable",
    { canonical: { complete: false, sets: [] } },
    "The requested saved goals version is unavailable for that week. I cannot claim that version was read; any available canonical targets are separate evidence. This read changed nothing.",
  ],
  [
    "invalid_week",
    undefined,
    "I couldn't read weekly goals because the requested week is invalid; a valid Monday date is required. Nothing was changed.",
  ],
  [
    "read_failed",
    undefined,
    "I couldn't confirm the saved weekly goal data because the lookup failed. This is a data-access problem, not evidence that no goals are saved. No save was attempted by this read.",
  ],
])(
  "explains KPI lookup rejection %s without claiming a write",
  (reason, result, expected) => {
    expect(
      toolFailureLimitationText([step("getWeeklyKpis", { reason, result })]),
    ).toBe(expected);
  },
);

it("distinguishes incomplete read and uncertain plan save", () => {
  expect(toolFailureLimitationText([step("getTrainingPlan")])).toBe(
    "I couldn't read the complete current plan safely, so I can't review the missing sections from its preview. This read did not change the plan.",
  );
  expect(
    toolFailureLimitationText([step("saveTrainingPlan", { status: "failed" })]),
  ).toBe(
    "I couldn't confirm that the plan was saved. Check the current saved plan before retrying; I won't claim a successful update without persistence evidence.",
  );
});

it.each([
  [
    "complete_plan_read_required",
    "I need a complete current-plan read in a previous planning step before revising it. Read the plan again before retrying.",
  ],
  [
    "training_plan_changed_read_again",
    "The saved plan changed after I read it. Read the latest plan and reapply only the intended edits.",
  ],
  [
    "plan_edit_not_unique_or_overlapping",
    "The proposed edits did not match unique, non-overlapping text in the plan. Read it again and choose exact distinct passages.",
  ],
  [
    "invalid_plan_content_length",
    "The proposed plan was empty or exceeded the supported length. Keep the plan nonempty and within 32,000 characters.",
  ],
  [
    "malformed_input",
    "The save arguments were invalid. Use either exact edits or a complete document for an explicitly requested creation or replacement, not both.",
  ],
  [
    "unlisted",
    "The proposed save did not meet the supported plan-edit requirements. Read the current plan and check the requested changes before retrying.",
  ],
])("explains why plan save was rejected: %s", (reason, explanation) => {
  expect(
    toolFailureLimitationText([step("saveTrainingPlan", { reason })]),
  ).toBe(
    `This plan save was rejected. ${explanation} The rejected save did not change the plan.`,
  );
});

it("reports first and second weekly rejections and the recipe failure separately", () => {
  const first = step("saveWeeklyKpis", {
    reason: "invalid_goal",
    correctionAllowed: true,
    detail: { path: "goal", rule: "Required" },
  });
  const second = { ...first, index: 2 };
  expect(toolFailureLimitationText([first])).toBe(
    "I could not save the weekly goal/plan changes: saveWeeklyKpis was rejected with invalid_goal — goal: Required. Nothing was saved. Tell me how to adjust it, or I can try again in a new message.",
  );
  expect(weeklySaveLimitationText(second, [first, second])).toBe(
    "I could not save the weekly goal/plan changes: saveWeeklyKpis was rejected with invalid_goal — goal: Required. Nothing was saved. A corrected second attempt was rejected too, so I stopped. Tell me how to adjust it, or I can try again in a new message.",
  );
  expect(
    toolFailureLimitationText([step("saveKpiRecipes", { status: "failed" })]),
  ).toBe(
    "I could not confirm that the goal measurement recipes were saved: saveKpiRecipes failed (unknown). It may or may not have been saved, so I did not retry. Check the saved weekly state before asking me to try again.",
  );
});

it("reports a generic tool failure, and falls back when there is no failed tool", () => {
  expect(
    toolFailureLimitationText([
      step("getActivityDashboard", {
        reason: "unavailable",
        detail: { rule: "No data" },
      }),
    ]),
  ).toBe(
    "I couldn't complete the local getActivityDashboard request. Reason: unavailable. (No data) Authored result.",
  );
  expect(
    toolFailureLimitationText([
      step("providerToolSelection", { status: "succeeded" }),
    ]),
  ).toBe(
    "I couldn't complete that local Garmin tool request. Please try a narrower request.",
  );
});

it("distinguishes a duplicate with no eligible prior attempt, a failure and a success", () => {
  const duplicate = step("saveTrainingPlan", {
    index: 2,
    reason: "duplicate_side_effect",
  });
  expect(toolFailureLimitationText([duplicate])).toBe(
    "This plan save was rejected. The proposed save did not meet the supported plan-edit requirements. Read the current plan and check the requested changes before retrying. The rejected save did not change the plan.",
  );
  expect(
    toolFailureLimitationText([
      step("saveTrainingPlan", { status: "failed" }),
      duplicate,
    ]),
  ).toBe(
    "I couldn't confirm that the plan was saved. Check the current saved plan before retrying; I won't claim a successful update without persistence evidence.",
  );
  expect(
    toolFailureLimitationText([
      step("saveTrainingPlan", {
        status: "succeeded",
        summary: "  Plan saved.  ",
      }),
      duplicate,
    ]),
  ).toBe(
    "I completed the requested local saveTrainingPlan action once. Plan saved.",
  );
});

it("stops reporting unrecovered saves after a later success and discloses saved writes", () => {
  const rejected = step("saveWeeklyKpis");
  const saved = step("saveWeeklyKpis", {
    index: 2,
    status: "succeeded",
    summary: "Goals saved",
  });
  expect(unrecoveredWeeklySave([rejected])).toBe(rejected);
  expect(unrecoveredWeeklySave([rejected, saved])).toBeNull();
  expect(
    savedPlanningResultText([
      rejected,
      step("getTrainingPlan", { status: "succeeded" }),
    ]),
  ).toBe("");
  expect(
    savedPlanningResultText([
      rejected,
      saved,
      step("saveTrainingPlan", {
        index: 3,
        status: "succeeded",
        summary: "Plan saved",
      }),
    ]),
  ).toBe(
    " Already saved: saveWeeklyKpis: Goals saved; saveTrainingPlan: Plan saved. These successful writes remain saved; separate operations are not atomic together.",
  );
});

it("lists completed local actions once in budget wrap-up and excludes reads and failures", () => {
  const exhausted = step("providerToolSelection", {
    index: 5,
    reason: "tool_budget_exceeded",
  });
  const read = step("getWeeklyPlan", { status: "succeeded" });
  const saved = step("saveWeeklyKpis", { status: "succeeded" });
  expect(budgetWrapUpText([read, exhausted])).toBe(
    `${budget} No further local actions were run during wrap-up.`,
  );
  expect(
    budgetWrapUpText([
      read,
      saved,
      { ...saved, index: 2 },
      step("saveKpiRecipes", { index: 3, status: "failed" }),
      step("saveTrainingPlan", { index: 4, status: "succeeded" }),
      exhausted,
    ]),
  ).toBe(
    `${budget} Completed local actions: saveWeeklyKpis, saveTrainingPlan. These were not repeated during wrap-up.`,
  );
});
