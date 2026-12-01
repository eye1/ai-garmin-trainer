// Seeded generators for demo data: activities and health days from a few
// parameters. They return raw fixture records (the same shape as authored
// files), which the caller validates with the ordinary schemas. Output is
// deterministic: the same spec and anchor always produce the same records.
// Everything generated is fictional; nothing reads or derives real data.
import { createHash } from "node:crypto";
import { z } from "zod";

const DAY_MS = 86_400_000;
/** Longest date range one generator covers, so a typo cannot create a flood. */
const MAX_SPAN_DAYS = 400;

const int = (min: number, max: number) => z.number().int().min(min).max(max);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const range = z
  .tuple([z.number(), z.number()])
  .refine(([low, high]) => low <= high, {
    message: "must be [low, high] with low not above high",
  });
/** A day written as an offset from the dataset anchor or as an ISO date. */
const dayRef = z.union([int(-3650, 3650), isoDate]);

const sportSpec = z.strictObject({
  sport: z.string().regex(/^[a-z_]{2,40}$/, {
    message: "must be a Garmin-style sport key such as hiking",
  }),
  /** Relative chance of this sport; default 1. */
  weight: z.number().positive().max(1000).optional(),
  /** Neutral display name; default is the capitalised sport. */
  name: z.string().min(1).max(80).optional(),
  /** Whole hour of the day the session may start in, [from, to]; default [8, 18]. */
  hours: z.tuple([int(0, 23), int(0, 23)]).optional(),
  durationMin: range,
  distanceKm: range.optional(),
  avgHeartRate: range.optional(),
});

export const activityGeneratorSchema = z
  .strictObject({
    seed: int(0, 1_000_000),
    from: dayRef,
    to: dayRef,
    /** Sessions in each calendar week (on distinct days), picked by the seed. */
    perWeek: int(1, 7).optional(),
    /** Or sessions on these weekdays (0 = Monday … 6 = Sunday). */
    weekdays: z.array(int(0, 6)).min(1).max(7).optional(),
    sports: z.array(sportSpec).min(1).max(8),
  })
  .refine(
    (spec) => (spec.perWeek === undefined) !== (spec.weekdays === undefined),
    {
      path: ["perWeek"],
      message: "give exactly one of perWeek or weekdays",
    },
  );

export const healthGeneratorSchema = z.strictObject({
  seed: int(0, 1_000_000),
  from: dayRef,
  to: dayRef,
  sleepHours: range.optional(),
  restingHeartRate: range.optional(),
  hrvMs: range.optional(),
  stressAvg: range.optional(),
  bodyBatteryMorning: range.optional(),
  steps: range.optional(),
});

/** Committed or overlay generator section: any mix of the generators. */
export const generatorsSchema = z.strictObject({
  activities: z.array(activityGeneratorSchema).max(20).optional(),
  health: z.array(healthGeneratorSchema).max(10).optional(),
});

export type ActivityGenerator = z.infer<typeof activityGeneratorSchema>;
export type HealthGenerator = z.infer<typeof healthGeneratorSchema>;

/** How a generator turns day references into dates, and dates into records. */
export type DateContext =
  { mode: "relative"; anchorDay: string } | { mode: "absolute" };

export class GeneratorError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

/** Deterministic number in [0, 1) from the seed and a key. */
function unit(seed: number, ...key: (string | number)[]) {
  const digest = createHash("sha256")
    .update(`${seed}:${key.join(":")}`)
    .digest();
  return digest.readUInt32BE(0) / 2 ** 32;
}
const pick = ([low, high]: [number, number], value: number) =>
  low + (high - low) * value;
const clock = (seconds: number) =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
const label = (sport: string) =>
  sport.charAt(0).toUpperCase() + sport.slice(1).replaceAll("_", " ");

function isoOf(ref: number | string, context: DateContext, field: string) {
  if (typeof ref === "string") return ref;
  if (context.mode !== "relative")
    throw new GeneratorError(
      field,
      "an absolute dataset needs ISO dates, not an offset",
    );
  return new Date(Date.parse(`${context.anchorDay}T00:00:00Z`) + ref * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** ISO dates from `from` to `to`, inclusive. */
function days(
  spec: { from: number | string; to: number | string },
  context: DateContext,
) {
  const first = isoOf(spec.from, context, "from");
  const last = isoOf(spec.to, context, "to");
  const start = Date.parse(`${first}T00:00:00Z`);
  const end = Date.parse(`${last}T00:00:00Z`);
  if (!Number.isFinite(start))
    throw new GeneratorError("from", "must be a real calendar date");
  if (!Number.isFinite(end))
    throw new GeneratorError("to", "must be a real calendar date");
  if (end < start) throw new GeneratorError("to", "must not be before from");
  const count = Math.round((end - start) / DAY_MS) + 1;
  if (count > MAX_SPAN_DAYS)
    throw new GeneratorError(
      "to",
      `covers ${count} days; at most ${MAX_SPAN_DAYS} per generator`,
    );
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * DAY_MS).toISOString().slice(0, 10),
  );
}

/** The date in the dataset's own form: `{ dayOffset }` (relative) or ISO. */
function dayField(iso: string, context: DateContext) {
  if (context.mode === "absolute") return iso;
  return {
    dayOffset: Math.round(
      (Date.parse(`${iso}T00:00:00Z`) -
        Date.parse(`${context.anchorDay}T00:00:00Z`)) /
        DAY_MS,
    ),
  };
}

function instant(iso: string, seconds: number, context: DateContext) {
  if (context.mode === "absolute") return `${iso}T${clock(seconds)}Z`;
  return { ...(dayField(iso, context) as object), time: clock(seconds) };
}

const weekday = (iso: string) =>
  (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7;
const mondayOf = (iso: string) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) - weekday(iso) * DAY_MS)
    .toISOString()
    .slice(0, 10);

/** Dates that get a session: the weekday pattern, or `perWeek` seeded picks. */
function sessionDays(spec: ActivityGenerator, dates: string[]) {
  if (spec.weekdays) {
    const wanted = new Set(spec.weekdays);
    return dates.filter((iso) => wanted.has(weekday(iso)));
  }
  const weeks = new Map<string, string[]>();
  for (const iso of dates) {
    const monday = mondayOf(iso);
    weeks.set(monday, [...(weeks.get(monday) ?? []), iso]);
  }
  return [...weeks.values()].flatMap((week) =>
    [...week]
      .sort(
        (a, b) =>
          unit(spec.seed, "day", a) - unit(spec.seed, "day", b) ||
          a.localeCompare(b),
      )
      .slice(0, spec.perWeek)
      .sort(),
  );
}

/**
 * Summary-only activities (no route or stream) with neutral names. `index` is
 * the generator's position, giving ids `gen-<index>-<serial>` that never meet
 * an authored fixture id.
 */
export function generateActivities(
  spec: ActivityGenerator,
  index: string,
  context: DateContext,
) {
  const total = spec.sports.reduce(
    (sum, sport) => sum + (sport.weight ?? 1),
    0,
  );
  return sessionDays(spec, days(spec, context)).map((iso, serial) => {
    let ticket = unit(spec.seed, "sport", iso) * total;
    const sport =
      spec.sports.find((candidate) => (ticket -= candidate.weight ?? 1) < 0) ??
      spec.sports[spec.sports.length - 1]!;
    const [fromHour, toHour] = sport.hours ?? [8, 18];
    const second = Math.round(
      pick(
        [Math.min(fromHour, toHour) * 3600, Math.max(fromHour, toHour) * 3600],
        unit(spec.seed, "time", iso),
      ),
    );
    const minutes = Math.round(
      pick(sport.durationMin, unit(spec.seed, "duration", iso)),
    );
    const record: Record<string, unknown> = {
      schemaVersion: 1,
      id: `gen-${index}-${String(serial + 1).padStart(3, "0")}`,
      name: sport.name ?? label(sport.sport),
      sport: sport.sport,
      startedAt: instant(iso, second, context),
      durationSec: minutes * 60,
      calories: Math.round(
        minutes * pick([4, 8], unit(spec.seed, "calories", iso)),
      ),
    };
    if (sport.distanceKm)
      record.distanceMeters = Math.round(
        pick(sport.distanceKm, unit(spec.seed, "distance", iso)) * 1000,
      );
    if (sport.avgHeartRate) {
      const average = Math.round(
        pick(sport.avgHeartRate, unit(spec.seed, "heart", iso)),
      );
      record.avgHeartRate = average;
      record.maxHeartRate =
        average + Math.round(pick([12, 30], unit(spec.seed, "peak", iso)));
    }
    return record;
  });
}

const qualifier = (score: number) =>
  score >= 90
    ? "EXCELLENT"
    : score >= 80
      ? "GOOD"
      : score >= 60
        ? "FAIR"
        : "POOR";

/** One complete health day, with a plausible sleep night, per date in the range. */
export function generateHealth(spec: HealthGenerator, context: DateContext) {
  const hours = spec.sleepHours ?? [6, 8.5];
  const resting = spec.restingHeartRate ?? [52, 62];
  const hrv = spec.hrvMs ?? [35, 65];
  const stress = spec.stressAvg ?? [25, 50];
  const battery = spec.bodyBatteryMorning ?? [40, 90];
  const steps = spec.steps ?? [3000, 12_000];
  return days(spec, context).map((iso) => {
    const draw = (name: string) => unit(spec.seed, name, iso);
    const sleepMinutes = Math.round(pick(hours, draw("sleep")) * 60);
    const deep = Math.round(sleepMinutes * pick([0.15, 0.23], draw("deep")));
    const rem = Math.round(sleepMinutes * pick([0.18, 0.25], draw("rem")));
    const light = sleepMinutes - deep - rem;
    const score = Math.max(
      40,
      Math.min(
        95,
        Math.round(55 + (sleepMinutes / 60 - 5) * 10 + draw("score") * 8),
      ),
    );
    const morning = Math.round(pick(battery, draw("battery")));
    const evening = Math.max(
      5,
      Math.round(morning * pick([0.2, 0.5], draw("evening"))),
    );
    const share = (part: number) => Math.round((part / sleepMinutes) * 100);
    return {
      schemaVersion: 1,
      day: dayField(iso, context),
      availability: "complete",
      sleepMinutes,
      sleepScore: score,
      sleepDeepMinutes: deep,
      sleepLightMinutes: light,
      sleepRemMinutes: rem,
      sleepAwakeMinutes: Math.round(
        sleepMinutes * pick([0.04, 0.1], draw("awake")),
      ),
      sleepNapMinutes: 0,
      restingHeartRate: Math.round(pick(resting, draw("resting"))),
      hrvStatus: "BALANCED",
      hrvMs: Math.round(pick(hrv, draw("hrv"))),
      stressAvg: Math.round(pick(stress, draw("stress"))),
      steps: Math.round(pick(steps, draw("steps"))),
      bodyBatteryMorning: morning,
      bodyBatteryEvening: evening,
      bodyBatteryAvg: Math.round((morning + evening) / 2),
      sleepDetail: {
        overallScore: score,
        overallQualifier: qualifier(score),
        awakeCount: Math.round(pick([0, 3], draw("restless"))),
        components: [
          { component: "overall", value: score, qualifier: qualifier(score) },
          { component: "deep", value: share(deep), qualifier: "GOOD" },
          { component: "light", value: share(light), qualifier: "GOOD" },
          { component: "rem", value: share(rem), qualifier: "GOOD" },
        ],
      },
    };
  });
}
