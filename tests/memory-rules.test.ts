import { expect, it } from "vitest";
import { canDensifyWithModel } from "@/app/dashboard/memory-rules";
import type { SummaryInspection } from "@/app/dashboard/memory-inspection";

const ready = {
  available: true,
  sourceAvailable: true,
  models: {
    default: { label: "Default", available: true },
    options: [{ value: "Exact:Model", label: "Alternative" }],
  },
  review: null,
};

it.each<[string, SummaryInspection["densify"], string | undefined, boolean]>([
  ["missing inspection", undefined, undefined, false],
  [
    "missing source for default",
    { available: true, review: null },
    undefined,
    true,
  ],
  ["unavailable default", { ...ready, available: false }, undefined, false],
  [
    "alternative despite unavailable default",
    { ...ready, available: false },
    "Exact:Model",
    true,
  ],
  [
    "alternative without source",
    { ...ready, sourceAvailable: false },
    "Exact:Model",
    false,
  ],
  [
    "alternative without catalog",
    { ...ready, models: undefined },
    "Exact:Model",
    false,
  ],
  ["different identity", ready, "exact:model", false],
  ["empty explicit selection", ready, "", false],
])("checks Densify availability: %s", (_label, inspection, model, eligible) => {
  expect(canDensifyWithModel(inspection, model)).toBe(eligible);
});
