import { expect, it } from "vitest";
import type { ChatGrounding } from "@/app/dashboard/contracts";
import {
  mergeConversationRename,
  savedTrainingPlan,
  shouldRefreshWeekly,
} from "@/app/dashboard/chat-rules";

const plan = { tool: "saveTrainingPlan", status: "succeeded" } as const;
const weekly = { tool: "saveWeeklyDocuments", status: "succeeded" } as const;
const read = { tool: "getSyncStatus", status: "succeeded" } as const;

it.each<[string, ChatGrounding | null | undefined, boolean, boolean]>([
  ["no evidence", undefined, false, false],
  ["null evidence", null, false, false],
  ["legacy plan", { tool: plan.tool }, true, false],
  ["legacy weekly", { tool: weekly.tool }, false, false],
  ["empty steps", { tool: plan.tool, toolSteps: [] }, false, false],
  [
    "both before a read",
    { tool: read.tool, toolSteps: [plan, weekly, read] },
    true,
    true,
  ],
  [
    "plan only",
    { toolSteps: [plan, { ...weekly, status: "failed" }] },
    true,
    false,
  ],
  [
    "weekly only",
    { tool: plan.tool, toolSteps: [{ ...plan, status: "rejected" }, weekly] },
    false,
    true,
  ],
  [
    "failed plan and rejected weekly",
    {
      toolSteps: [
        { ...plan, status: "failed" },
        { ...weekly, status: "rejected" },
        read,
      ],
    },
    false,
    false,
  ],
  [
    "other weekly effect",
    { toolSteps: [{ tool: "refreshKpiMeasurements", status: "succeeded" }] },
    false,
    true,
  ],
])("routes chat refresh: %s", (_label, grounding, general, currentWeek) => {
  expect(savedTrainingPlan(grounding)).toBe(general);
  expect(shouldRefreshWeekly(grounding)).toBe(currentWeek);
});

it.each([
  ["2026-12-01", "2026-12-02", "2026-12-02"],
  ["2026-12-02", "2026-12-01", "2026-12-02"],
  ["2026-12-02", "2026-12-02", "2026-12-02"],
])(
  "merges a rename over %s with acknowledgement %s",
  (updatedAt, renamedAt, latest) => {
    const item = {
      id: "chat",
      title: "Old",
      titlePending: true,
      createdAt: "2026-11-30",
      updatedAt,
    };
    expect(
      mergeConversationRename(item, { title: "New", updatedAt: renamedAt }),
    ).toEqual({
      ...item,
      title: "New",
      updatedAt: latest,
    });
  },
);
