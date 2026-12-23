import { finiteNumberLabel } from "./formatting";

export const activityNumberLabel = (value: number, digits = 0) =>
  value.toLocaleString(undefined, { maximumFractionDigits: digits });

export function primaryBenefitLabel(value: string | null | undefined): string {
  const words = (value ?? "").split(/[_\s]+/).filter(Boolean);
  return words.length
    ? words
        .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
        .join(" ")
    : "Unavailable";
}

export function finiteNumberUnitLabel(
  value: number | null | undefined,
  unit: string,
  fractionDigits = 0,
): string {
  const label = finiteNumberLabel(value, fractionDigits);
  return label === "Unavailable" ? label : `${label} ${unit}`;
}

export function weightedIntensityMinutes(
  moderate: number | null | undefined,
  vigorous: number | null | undefined,
): number | null {
  if (
    typeof moderate !== "number" ||
    !Number.isFinite(moderate) ||
    typeof vigorous !== "number" ||
    !Number.isFinite(vigorous)
  ) {
    return null;
  }
  return moderate + 2 * vigorous;
}

export function durationLabel(seconds: number | null): string {
  if (seconds === null) return "Unavailable";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes.toString().padStart(2, "0")}m`;
  return `${minutes}m`;
}

export function durationDetailLabel(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = Math.round(seconds % 60);
  if (hours > 0) return `${hours}h ${minutes.toString().padStart(2, "0")}m`;
  if (minutes > 0)
    return `${minutes}m ${remainingSeconds.toString().padStart(2, "0")}s`;
  return `${remainingSeconds}s`;
}

export function distanceLabel(meters: number | null): string {
  if (meters === null) return "Unavailable";
  return `${(meters / 1000).toLocaleString(undefined, {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  })} km`;
}

export function metersLabel(meters: number | null): string {
  if (meters === null) return "Unavailable";
  return `${Math.round(meters).toLocaleString()} m`;
}

function paceSecondsLabel(secondsPerKm: number | null) {
  if (
    secondsPerKm === null ||
    !Number.isFinite(secondsPerKm) ||
    secondsPerKm <= 0
  )
    return "Unavailable";
  const roundedSeconds = Math.max(1, Math.round(secondsPerKm));
  const minutes = Math.floor(roundedSeconds / 60);
  const seconds = roundedSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}/km`;
}

export function paceLabel(
  durationSec: number | null,
  distanceMeters: number | null,
) {
  if (durationSec === null || distanceMeters === null || distanceMeters <= 0)
    return "Unavailable";
  return paceSecondsLabel(durationSec / (distanceMeters / 1000));
}

export function speedKmhLabel(speedKmh: number) {
  return `${speedKmh.toLocaleString(undefined, {
    maximumFractionDigits: 1,
  })} km/h`;
}

export function averageSpeedLabel(avgSpeedMps: number | null | undefined) {
  if (
    avgSpeedMps === null ||
    avgSpeedMps === undefined ||
    !Number.isFinite(avgSpeedMps) ||
    avgSpeedMps < 0
  ) {
    return "Unavailable";
  }
  return speedKmhLabel(avgSpeedMps * 3.6);
}

export function gradeReadoutLabel(gradePct: number | null | undefined) {
  if (typeof gradePct !== "number" || !Number.isFinite(gradePct)) {
    return "Grade unavailable";
  }
  const rounded = Math.round(gradePct * 10) / 10;
  const sign = rounded > 0 ? "+" : "";
  return `Grade ${sign}${rounded.toFixed(1)}%`;
}
