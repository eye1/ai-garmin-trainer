import {
  SLEEP_STAGE_FIELDS,
  type HealthDashboardDay,
  type HealthDashboardMode,
} from "./contracts";

export function recordedTotalCalories(
  day:
    | { totalCalories?: number | null; calories: number | null }
    | null
    | undefined,
): number | null {
  return day ? (day.totalCalories ?? day.calories) : null;
}

function formatCalendarDate(dateValue: string): string {
  const parsed = new Date(`${dateValue}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateValue;
  return parsed.toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function sumNumbers(values: Array<number | null>): number | null {
  const present = values.filter(
    (value): value is number =>
      typeof value === "number" && Number.isFinite(value),
  );
  if (present.length === 0) return null;
  return present.reduce((total, value) => total + value, 0);
}

function averageNumbers(values: Array<number | null>): number | null {
  const present = values.filter(
    (value): value is number =>
      typeof value === "number" && Number.isFinite(value),
  );
  if (present.length === 0) return null;
  return present.reduce((total, value) => total + value, 0) / present.length;
}

function periodKey(
  date: string,
  mode: Exclude<HealthDashboardMode, "daily">,
): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  if (mode === "monthly") return date.slice(0, 7);
  const day = parsed.getUTCDay() || 7;
  parsed.setUTCDate(parsed.getUTCDate() + 1 - day);
  return parsed.toISOString().slice(0, 10);
}

function periodLabel(
  key: string,
  mode: Exclude<HealthDashboardMode, "daily">,
): string {
  if (mode === "monthly") {
    const parsed = new Date(`${key}-01T00:00:00Z`);
    return Number.isNaN(parsed.getTime())
      ? key
      : parsed.toLocaleDateString(undefined, {
          month: "short",
          year: "numeric",
          timeZone: "UTC",
        });
  }
  return `Week of ${formatCalendarDate(key)}`;
}

const HEALTH_ROLLUP_WINDOW_SIZE = 8;

type HealthRollup = {
  key: string;
  label: string;
  dayCount: number;
  sleepMinutes: number | null;
  sleepScore: number | null;
  sleepDeepMinutes: number | null;
  sleepLightMinutes: number | null;
  sleepRemMinutes: number | null;
  sleepAwakeMinutes: number | null;
  sleepNapMinutes: number | null;
  steps: number | null;
  activeCalories: number | null;
  restingCalories: number | null;
  totalCalories: number | null;
  intensityMinutes: number | null;
  restingHeartRate: number | null;
  hrvMs: number | null;
  stressAvg: number | null;
};

export function healthRollups(
  days: HealthDashboardDay[],
  mode: Exclude<HealthDashboardMode, "daily">,
): HealthRollup[] {
  const grouped = new Map<string, HealthDashboardDay[]>();
  for (const day of days.slice().reverse()) {
    const key = periodKey(day.date, mode);
    grouped.set(key, [...(grouped.get(key) ?? []), day]);
  }
  return Array.from(grouped.entries()).map(([key, rows]) => ({
    key,
    label: periodLabel(key, mode),
    dayCount: rows.length,
    sleepMinutes: averageNumbers(rows.map((day) => day.sleepMinutes)),
    sleepScore: averageNumbers(rows.map((day) => day.sleepScore)),
    sleepDeepMinutes: averageNumbers(rows.map((day) => day.sleepDeepMinutes)),
    sleepLightMinutes: averageNumbers(rows.map((day) => day.sleepLightMinutes)),
    sleepRemMinutes: averageNumbers(rows.map((day) => day.sleepRemMinutes)),
    sleepAwakeMinutes: averageNumbers(rows.map((day) => day.sleepAwakeMinutes)),
    sleepNapMinutes: averageNumbers(rows.map((day) => day.sleepNapMinutes)),
    steps: sumNumbers(rows.map((day) => day.steps)),
    activeCalories: sumNumbers(rows.map((day) => day.activeCalories)),
    restingCalories: sumNumbers(rows.map((day) => day.restingCalories)),
    totalCalories: sumNumbers(rows.map(recordedTotalCalories)),
    intensityMinutes: sumNumbers(rows.map((day) => day.intensityMinutes)),
    restingHeartRate: averageNumbers(rows.map((day) => day.restingHeartRate)),
    hrvMs: averageNumbers(rows.map((day) => day.hrvMs)),
    stressAvg: averageNumbers(rows.map((day) => day.stressAvg)),
  }));
}

function hasFiniteRollupMetric(
  rollups: HealthRollup[],
  metric: (rollup: HealthRollup) => number | null,
) {
  return rollups.some((rollup) => {
    const value = metric(rollup);
    return typeof value === "number" && Number.isFinite(value);
  });
}

export const SEPARATE_SLEEP_FIELDS = SLEEP_STAGE_FIELDS.filter(
  ([label]) => label === "Awake" || label === "Nap",
);

export function hasSeparateSleepRollup(rollups: HealthRollup[]): boolean {
  return SEPARATE_SLEEP_FIELDS.some(([, field]) =>
    hasFiniteRollupMetric(rollups, (rollup) => rollup[field]),
  );
}

export function healthRollupWindow(allRollups: HealthRollup[], page: number) {
  const maxPage = Math.max(
    0,
    Math.ceil(allRollups.length / HEALTH_ROLLUP_WINDOW_SIZE) - 1,
  );
  const clampedPage = Math.min(page, maxPage);
  const end = allRollups.length - clampedPage * HEALTH_ROLLUP_WINDOW_SIZE;
  const start = Math.max(0, end - HEALTH_ROLLUP_WINDOW_SIZE);
  const rollups = allRollups.slice(start, end);
  const rangeLabel =
    rollups.length === 0
      ? "No available periods"
      : rollups.length === 1
        ? rollups[0].label
        : `${rollups[0].label} – ${rollups[rollups.length - 1].label}`;
  return {
    rollups,
    page: clampedPage,
    canBrowseOlder: clampedPage < maxPage,
    canBrowseNewer: clampedPage > 0,
    rangeLabel,
  };
}
