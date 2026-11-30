import { WeeklyValidationError } from "./validation-error";

export function validTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 100 || /^[+-]/.test(value))
    return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0);
    return true;
  } catch {
    return false;
  }
}
function civilDate(now: Date, timeZone: string): string {
  if (!validTimeZone(timeZone))
    throw new WeeklyValidationError(
      "invalid_time_zone",
      "timeZone",
      `"${String(timeZone)}" is not a valid IANA time zone`,
    );
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (key: string) => parts.find((item) => item.type === key)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function validWeek(value: string): boolean {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value &&
    date.getUTCDay() === 1
  );
}
export function addDays(value: string, days: number): string {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function midnight(date: string, timeZone: string): string {
  const target = Date.parse(`${date}T00:00:00Z`);
  let instant = target;
  // Convert civil midnight using the zone's offset at the candidate, not a fixed week duration.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(instant);
    const part = (key: string) =>
      parts.find((item) => item.type === key)?.value;
    const observed = Date.parse(
      `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}Z`,
    );
    const delta = target - observed;
    if (!delta) return new Date(instant).toISOString();
    instant += delta;
  }
  throw new WeeklyValidationError(
    "unsupported_calendar_midnight",
    "timeZone",
    `the calendar of ${timeZone} has no resolvable local midnight for ${date}`,
  );
}
export function weekInterval(weekStart: string, timeZone: string) {
  if (!validWeek(weekStart) || !validTimeZone(timeZone))
    throw new WeeklyValidationError(
      "invalid_week_calendar",
      "weekStart",
      "needs a Monday in YYYY-MM-DD form and a valid time zone",
    );
  return {
    from: midnight(weekStart, timeZone),
    until: midnight(addDays(weekStart, 7), timeZone),
  };
}
export function weeklyCalendar(now: Date, timeZone: string) {
  const today = civilDate(now, timeZone);
  const day = new Date(`${today}T12:00:00Z`).getUTCDay();
  const weekStart = addDays(today, -((day + 6) % 7));
  return {
    today,
    timeZone,
    weekStart,
    weekEnd: addDays(weekStart, 6),
    upcoming: addDays(weekStart, 7),
    sunday: day === 0,
  };
}

/** Calendar months back from the current week's Monday, in display order. */
export const PROGRESS_PERIODS = ["1m", "2m", "3m", "6m", "12m"] as const;
export type ProgressPeriod = (typeof PROGRESS_PERIODS)[number];
/** Largest preset span: Last 12 months always covers 54 inclusive weeks. */
export const PROGRESS_MAX_WEEKS = 54;

function monthsBefore(value: string, months: number): string {
  const [year, month, day] = value.split("-").map(Number);
  const index = year * 12 + (month - 1) - months;
  const targetYear = Math.floor(index / 12);
  const targetMonth = index % 12;
  const lastDay = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(day, lastDay)))
    .toISOString()
    .slice(0, 10);
}

/** Inclusive Monday range ending with the current week for one preset. */
export function progressPeriodRange(
  period: ProgressPeriod,
  currentWeekStart: string,
): { from: string; through: string } {
  if (!validWeek(currentWeekStart))
    throw new WeeklyValidationError(
      "invalid_week",
      "weekStart",
      "must be a Monday in YYYY-MM-DD form",
    );
  const amount = Number(period.slice(0, -1));
  const date = monthsBefore(currentWeekStart, amount);
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return { from: addDays(date, -((day + 6) % 7)), through: currentWeekStart };
}
