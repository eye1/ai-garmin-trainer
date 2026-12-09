import type { DecodedActivityFit } from "./official-fit";
import type { FitDynamics } from "./extra-types";

type Fields = Record<string, unknown>;
type Sample = { at: number; fields: Fields };

type Window = { start: number; end: number };
export type ActivityTrimSummary = {
  window: Window;
  fields: Fields;
};

const TRIM_TOLERANCE_MS = 3000;
const MAX_SAMPLE_GAP_MS = 30_000;

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function utc(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(\.\d+)?Z?$/.exec(
    value,
  );
  if (!match) return undefined;
  const time = `${match[1]}T${match[2]}`;
  const at = Date.parse(`${time}${match[3] ?? ""}Z`);
  // Date.parse may roll invalid calendar dates into the next month.
  return Number.isFinite(at) && new Date(at).toISOString().startsWith(time)
    ? at
    : undefined;
}

export function activityTrimSummary(row: Fields): ActivityTrimSummary | null {
  const nested = row.summaryDTO;
  const fields: Fields = {
    ...(nested && typeof nested === "object" && !Array.isArray(nested)
      ? nested
      : {}),
  };
  for (const [key, value] of Object.entries(row)) {
    if (value != null && key !== "summaryDTO") fields[key] = value;
  }
  const start = utc(fields.startTimeGMT);
  const elapsed = finite(fields.elapsedDuration);
  if (start === undefined || elapsed === undefined || elapsed <= 0) return null;
  const end = start + Math.round(elapsed * 1000);
  if (end <= start || !Number.isFinite(new Date(end).getTime())) return null;
  const reportedEnd = utc(fields.endTimeGMT);
  if (
    fields.endTimeGMT != null &&
    (reportedEnd === undefined ||
      Math.abs(reportedEnd - end) > TRIM_TOLERANCE_MS)
  )
    return null;
  return { window: { start, end }, fields };
}

function stats(samples: Sample[], key: string) {
  let min = Infinity;
  let max = -Infinity;
  let total = 0;
  let count = 0;
  for (const { fields } of samples) {
    const value = finite(fields[key]);
    if (value === undefined) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
    total += value;
    count++;
  }
  return count ? { min, max, avg: total / count } : null;
}

function sampleMeasurements(samples: Sample[]): Fields {
  const speed = stats(samples, "enhanced_speed");
  const hr = stats(samples, "heart_rate_bpm");
  const elevation = stats(samples, "enhanced_altitude");
  const distance = stats(samples, "distance");
  const power = stats(samples, "power_w");
  let ascent = 0;
  let descent = 0;
  let observedMs = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    const gap = b.at - a.at;
    if (gap <= MAX_SAMPLE_GAP_MS) observedMs += gap;
    const low = finite(a.fields.enhanced_altitude);
    const high = finite(b.fields.enhanced_altitude);
    if (low !== undefined && high !== undefined) {
      ascent += Math.max(0, high - low);
      descent += Math.max(0, low - high);
    }
  }
  return {
    total_distance_m: distance ? distance.max - distance.min : undefined,
    total_timer_time_s: samples.length > 1 ? observedMs / 1000 : undefined,
    min_speed_mps: speed?.min,
    avg_speed_mps: speed?.avg,
    max_speed_mps: speed?.max,
    min_hr_bpm: hr?.min,
    avg_heart_rate_bpm: hr?.avg,
    max_hr_bpm: hr?.max,
    min_altitude_m: elevation?.min,
    avg_altitude_m: elevation?.avg,
    max_altitude_m: elevation?.max,
    total_ascent_m: elevation ? ascent : undefined,
    total_descent_m: elevation ? descent : undefined,
    avg_power_w: power?.avg,
    max_power_w: power?.max,
    avg_cadence_rpm: stats(samples, "cadence_rpm")?.avg,
  };
}

const SUMMARY_FIELDS = {
  total_timer_time_s: "duration",
  total_distance_m: "distance",
  avg_speed_mps: "averageSpeed",
  max_speed_mps: "maxSpeed",
  min_hr_bpm: "minHR",
  avg_heart_rate_bpm: "averageHR",
  max_hr_bpm: "maxHR",
  min_altitude_m: "minElevation",
  avg_altitude_m: "avgElevation",
  max_altitude_m: "maxElevation",
  total_ascent_m: "elevationGain",
  total_descent_m: "elevationLoss",
  avg_power_w: "averagePower",
  max_power_w: "maxPower",
  normalized_power_w: "normalizedPower",
  total_calories: "calories",
} as const;

function compact(fields: Fields): Fields {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
}

function clippedLaps(
  laps: Fields[],
  samples: Sample[],
  window: Window,
): Fields[] {
  const result: Fields[] = [];
  let crossingStart = false;
  let crossingEnd = false;
  for (const lap of laps) {
    const start = utc(lap.start_time);
    const elapsed = finite(lap.total_elapsed_time_s);
    if (start === undefined || elapsed === undefined || elapsed <= 0) continue;
    const end = start + Math.round(elapsed * 1000);
    if (end <= window.start || start >= window.end) continue;
    if (start >= window.start && end <= window.end) {
      result.push(lap);
      continue;
    }
    // Only one sequential lap can cross each boundary. Do not recompute
    // overlapping duplicate source laps or scan the stream for each of them.
    if (
      (start < window.start && crossingStart) ||
      (end > window.end && crossingEnd)
    )
      continue;
    if (start < window.start) crossingStart = true;
    if (end > window.end) crossingEnd = true;
    const from = Math.max(start, window.start);
    const to = Math.min(end, window.end);
    const inside = samples.filter(({ at }) => at >= from && at <= to);
    if (!inside.length) continue;
    result.push(
      compact({
        ...sampleMeasurements(inside),
        lap_number: lap.lap_number,
        start_time: new Date(from).toISOString(),
        total_elapsed_time_s: (to - from) / 1000,
      }),
    );
  }
  return result;
}

const EMPTY_DYNAMICS: FitDynamics = {
  avgCadenceCpm: null,
  maxCadenceCpm: null,
  totalCycles: null,
  avgVerticalOscillationCm: null,
  avgStanceTimeMs: null,
  avgStanceTimeBalancePct: null,
  avgVerticalRatioPct: null,
  avgStepLengthM: null,
  avgGradeAdjustedSpeedMps: null,
};

export function clipActivityFit(
  fit: DecodedActivityFit,
  summary: ActivityTrimSummary | undefined,
):
  | { kind: "unchanged" | "mismatch" }
  | { kind: "trimmed"; fit: DecodedActivityFit } {
  if (!summary) return { kind: "unchanged" };
  const { window, fields } = summary;
  const samples: Sample[] = [];
  let first = Infinity;
  let last = -Infinity;
  for (const point of fit.detail.records) {
    const at = utc(point.timestamp);
    if (at === undefined) continue;
    first = Math.min(first, at);
    last = Math.max(last, at);
    if (at >= window.start && at <= window.end)
      samples.push({ at, fields: point });
  }
  if (first === Infinity) return { kind: "unchanged" };
  if (!samples.length) return { kind: "mismatch" };
  if (
    window.start - first <= TRIM_TOLERANCE_MS &&
    last - window.end <= TRIM_TOLERANCE_MS
  )
    return { kind: "unchanged" };

  samples.sort((a, b) => a.at - b.at);
  const origin = samples.find(
    ({ fields }) => finite(fields.distance) !== undefined,
  );
  const firstDistance = finite(origin?.fields.distance) ?? 0;
  for (const sample of samples) {
    const distance = finite(sample.fields.distance);
    if (distance !== undefined)
      sample.fields = {
        ...sample.fields,
        distance: Math.max(0, distance - firstDistance),
      };
  }
  const elapsed = (window.end - window.start) / 1000;
  const session: Fields = {
    ...sampleMeasurements(samples),
    sport: fit.detail.session.sport,
    sub_sport: fit.detail.session.sub_sport,
    start_time: new Date(window.start).toISOString(),
    total_elapsed_time_s: elapsed,
  };
  for (const [key, field] of Object.entries(SUMMARY_FIELDS)) {
    const value = finite(fields[field]);
    if (
      value !== undefined &&
      (key !== "total_timer_time_s" || (value >= 0 && value <= elapsed))
    )
      session[key] = value;
  }
  const laps = clippedLaps(fit.detail.laps, samples, window);
  const unavailable = {
    status: "unavailable",
    reason: "activity-trimmed",
  } as const;
  return {
    kind: "trimmed",
    fit: {
      ...fit,
      zoneSeconds: null,
      detail: {
        session: compact(session),
        laps,
        records: samples.map(({ fields }) => fields),
      },
      extras: {
        snowSplits: { ...unavailable, rows: [] },
        session: EMPTY_DYNAMICS,
        laps: laps.map((lap) => ({
          lapNumber: lap.lap_number as number,
          startTime: lap.start_time as string,
          dynamics: EMPTY_DYNAMICS,
        })),
        lapZones: [],
        lapZoneStatus: unavailable,
      },
    },
  };
}
