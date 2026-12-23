import type { SummaryInspection } from "./memory-inspection";

export function canDensifyWithModel(
  densify: SummaryInspection["densify"],
  model: string | undefined,
): boolean {
  return model === undefined
    ? !!densify?.available
    : !!densify?.sourceAvailable &&
        (densify.models?.options.some((option) => option.value === model) ??
          false);
}
