import type { NormalizedActivity } from "../garmin/types";

type ActivityLabelSource = "garmin" | "fallback";

export type ActivityDisplayLabel = {
  label: string;
  labelSource: ActivityLabelSource;
};

export function displayActivityLabel(
  activity: Pick<
    NormalizedActivity,
    "garminId" | "name" | "sport" | "localDate"
  >,
): ActivityDisplayLabel {
  const sourceName = activity.name?.trim();
  if (sourceName) return { label: sourceName, labelSource: "garmin" };
  return {
    label: `Imported ${activity.sport} on ${activity.localDate} (Garmin ID ${activity.garminId})`,
    labelSource: "fallback",
  };
}
