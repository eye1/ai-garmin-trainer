// Zod schemas for the editable demo fixture files (see docs/demo-fixtures.md).
// One module owns the format: unknown keys refuse, numbers are finite, and every
// date is an ISO string or, in a relative dataset, an offset from its anchor.
import { z } from "zod";
import { validTimeZone } from "../../src/lib/weekly/calendar";

const SCHEMA_VERSION = 1;
/** Per-activity cap for stream (and therefore route) points. */
export const STREAM_POINT_CAP = 1500;
const DAY_MS = 86_400_000;

export type DateMode = "absolute" | "relative";

export const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, {
  message: "must be a lowercase slug (a-z, 0-9, hyphen; at most 64 characters)",
});
const text = (limit = 20_000) => z.string().min(1).max(limit);
const count = z.number().int().min(0);
const measure = z.number().min(0);
// A heart rate of 0 is a missing reading, never a measurement: use null/omit.
const heartRate = z
  .number()
  .int()
  .refine((value) => value > 0, {
    message: "must be above 0 (0 means missing: omit the field or use null)",
  });

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
const json: z.ZodType<Json> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(json),
    z.record(z.string(), json),
  ]),
);

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (value) => new Date(`${value}T12:00:00Z`).toISOString().startsWith(value),
    {
      message: "must be a real calendar date",
    },
  );
const isoInstant = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/)
  .refine((value) => Number.isFinite(Date.parse(value)), {
    message: "must be a real UTC instant such as 2026-11-01T07:30:00Z",
  });
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, {
  message: "time must be HH:MM or HH:MM:SS",
});
const dayOffsetValue = z.number().int().min(-3650).max(3650);

/**
 * Builds the schemas for one dataset. Dates resolve while parsing, so a date
 * written in the wrong mode is refused at the exact field.
 */
export function createSchemas(mode: DateMode, anchorDay: string) {
  const anchorMs = Date.parse(`${anchorDay}T00:00:00Z`);
  const wrongMode = (ctx: z.RefinementCtx, written: string) => {
    ctx.addIssue({
      code: "custom",
      message: `a ${mode} dataset needs ${
        mode === "relative"
          ? "{ dayOffset, time? } offsets from the anchor"
          : "ISO dates"
      }, not ${written}`,
    });
    return z.NEVER;
  };
  /** Epoch milliseconds. */
  const when = z
    .union([
      isoInstant,
      z.strictObject({ dayOffset: dayOffsetValue, time: clock.optional() }),
    ])
    .transform((value, ctx) => {
      if (typeof value === "string")
        return mode === "absolute"
          ? Date.parse(value)
          : wrongMode(ctx, "an ISO instant");
      if (mode === "absolute") return wrongMode(ctx, "an offset");
      const [h = "12", m = "00", s = "00"] = (value.time ?? "12:00").split(":");
      return (
        anchorMs +
        value.dayOffset * DAY_MS +
        ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000
      );
    });
  /** Civil date, YYYY-MM-DD. */
  const day = z
    .union([isoDate, z.strictObject({ dayOffset: dayOffsetValue })])
    .transform((value, ctx) => {
      if (typeof value === "string")
        return mode === "absolute" ? value : wrongMode(ctx, "an ISO date");
      if (mode === "absolute") return wrongMode(ctx, "an offset");
      return new Date(anchorMs + value.dayOffset * DAY_MS)
        .toISOString()
        .slice(0, 10);
    });
  /** Monday of a week, by ISO date or, in a relative dataset, weeks from the anchor week. */
  const week = z
    .union([
      isoDate,
      z.strictObject({ weekOffset: z.number().int().min(-520).max(520) }),
    ])
    .transform((value, ctx) => {
      if (typeof value === "string") {
        if (mode !== "absolute") return wrongMode(ctx, "an ISO date");
        if (new Date(`${value}T12:00:00Z`).getUTCDay() !== 1) {
          ctx.addIssue({
            code: "custom",
            message: "a week starts on a Monday",
          });
          return z.NEVER;
        }
        return value;
      }
      if (mode !== "relative") return wrongMode(ctx, "a weekOffset");
      const anchor = new Date(anchorMs);
      const monday = anchorMs - ((anchor.getUTCDay() + 6) % 7) * DAY_MS;
      return new Date(monday + value.weekOffset * 7 * DAY_MS)
        .toISOString()
        .slice(0, 10);
    });
  const instantIso = when.transform((ms) => new Date(ms).toISOString());

  const file = <T extends z.ZodRawShape>(shape: T) =>
    z.strictObject({ schemaVersion: z.literal(SCHEMA_VERSION), ...shape });

  const dataset = z.strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    name: slug,
    description: text(500),
    dates: z.enum(["absolute", "relative"]),
    anchor: isoDate.optional(),
    timeZone: z
      .string()
      .refine(validTimeZone, { message: "must be an IANA time zone" }),
    model: z.strictObject({
      modelId: text(256),
      /** Demo-renderer label for the model picker (default "Outbeat coach"). */
      label: z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/)
        .optional(),
    }),
    chatScript: slug,
    requires: z
      .array(
        z.enum([
          "activities",
          "routes",
          "laps",
          "heartRateZones",
          "terrain",
          "snowRuns",
          "health",
          "sleep",
          "weeklyPlans",
          "kpis",
          "generalPlan",
          "conversations",
          "memory",
          "summary",
          "profile",
        ]),
      )
      .max(32),
  });

  const profile = file({
    goals: z.array(text(500)).max(20),
    sports: z.array(text(100)).max(20),
    constraints: z.array(text(500)).max(20),
    preferences: z.record(z.string(), json),
    updatedAt: when,
  });

  const lap = z.strictObject({
    lapNumber: z.number().int().min(1),
    startTime: when.optional(),
    durationSec: measure,
    distanceMeters: measure,
    avgSpeedMps: measure.optional(),
    avgHeartRate: heartRate.optional(),
    maxHeartRate: heartRate.optional(),
    elevationGainMeters: measure.optional(),
    elevationLossMeters: measure.optional(),
  });
  const snowSplit = z.strictObject({
    key: slug,
    messageIndex: count,
    type: z.enum(["run", "lift"]),
    startTime: when,
    endTime: when.optional(),
    timerSeconds: measure,
    distanceMeters: measure,
    descentMeters: measure.optional(),
    ascentMeters: measure.optional(),
    maxSpeedMps: measure.optional(),
    avgSpeedMps: measure.optional(),
  });
  const snowSummary = z.strictObject({
    splitType: z.enum(["SKI_RUN_SPLIT", "SKI_LIFT_SPLIT"]),
    splitCount: count,
    durationSec: measure,
    distanceMeters: measure,
    maxSpeedMps: measure.optional(),
    maxDistanceMeters: measure.optional(),
  });
  const activity = file({
    id: slug,
    name: text(200),
    sport: z.string().regex(/^[a-z_]{2,40}$/, {
      message: "must be a Garmin-style sport key such as hiking",
    }),
    startedAt: when,
    durationSec: measure.optional(),
    distanceMeters: measure.optional(),
    calories: count.optional(),
    avgHeartRate: heartRate.optional(),
    maxHeartRate: heartRate.optional(),
    steps: count.optional(),
    elevationGainMeters: measure.optional(),
    elevationLossMeters: measure.optional(),
    trainingEffect: measure.optional(),
    anaerobicTrainingEffect: measure.optional(),
    trainingEffectLabel: text(80).optional(),
    trainingLoad: measure.optional(),
    moderateIntensityMinutes: measure.optional(),
    vigorousIntensityMinutes: measure.optional(),
    totalIntensityMinutes: measure.optional(),
    laps: z.array(lap).max(200).optional(),
    heartRateZones: z
      .array(
        z.strictObject({
          zone: z.number().int().min(1).max(5),
          seconds: count,
          lowerBpm: heartRate.optional(),
        }),
      )
      .max(5)
      .optional(),
    snow: z
      .strictObject({
        summaries: z.array(snowSummary).max(2),
        splits: z.array(snowSplit).max(400),
      })
      .optional(),
  });

  const streamColumn = z.enum([
    "elapsedSec",
    "distanceMeters",
    "heartRate",
    "speedMps",
    "altitudeMeters",
    "gradePct",
    "lat",
    "lon",
    "cadence",
    "powerWatts",
    "temperatureC",
  ]);
  const cell = z.number().nullable();
  const stream = file({
    activity: slug,
    columns: z.array(streamColumn).min(1).max(11),
    rows: z.array(z.array(cell)).min(1),
  });

  const healthDay = file({
    day,
    availability: z.enum(["complete", "partial", "unavailable"]),
    sleepMinutes: count.optional(),
    sleepScore: count.optional(),
    sleepDeepMinutes: count.optional(),
    sleepLightMinutes: count.optional(),
    sleepRemMinutes: count.optional(),
    sleepAwakeMinutes: count.optional(),
    sleepNapMinutes: count.optional(),
    restingHeartRate: heartRate.optional(),
    hrvStatus: text(40).optional(),
    hrvMs: measure.optional(),
    stressAvg: count.optional(),
    steps: count.optional(),
    calories: count.optional(),
    activeCalories: count.optional(),
    restingCalories: count.optional(),
    totalCalories: count.optional(),
    intensityMinutes: count.optional(),
    bodyBatteryAvg: count.optional(),
    bodyBatteryMorning: count.optional(),
    bodyBatteryEvening: count.optional(),
    sleepDetail: z
      .strictObject({
        overallScore: count.optional(),
        overallQualifier: text(40).optional(),
        awakeCount: count.optional(),
        components: z
          .array(
            z.strictObject({
              component: z.enum([
                "overall",
                "deep",
                "light",
                "rem",
                "total_duration",
                "stress",
                "awake_count",
                "restlessness",
              ]),
              value: count.optional(),
              qualifier: text(40).optional(),
            }),
          )
          .max(8)
          .optional(),
      })
      .optional(),
    hrvDetail: z
      .strictObject({
        weeklyAvgMs: measure,
        baselineBalancedLowMs: measure.optional(),
        baselineBalancedUpperMs: measure.optional(),
        feedbackCode: text(40).optional(),
      })
      .optional(),
    stress: z
      .strictObject({
        totalSeconds: measure,
        restSeconds: measure.optional(),
        lowSeconds: measure.optional(),
        mediumSeconds: measure.optional(),
        highSeconds: measure.optional(),
        activitySeconds: measure.optional(),
        uncategorizedSeconds: measure.optional(),
      })
      .optional(),
    bodyBattery: z
      .strictObject({
        charged: count.optional(),
        drained: count.optional(),
        latestLevel: count.optional(),
        endOfDayLevel: count.optional(),
      })
      .optional(),
    vo2Max: z
      .array(
        z.strictObject({
          branch: z.enum(["generic", "cycling", "rowing"]),
          vo2Max: measure,
          sport: text(40).optional(),
          subSport: text(40).optional(),
        }),
      )
      .max(3)
      .optional(),
  });

  const generalPlan = file({
    title: text(200),
    contentMarkdown: text(60_000),
    revisedAt: when,
  });

  const planDocument = z.strictObject({
    title: text(200),
    contentMarkdown: text(60_000),
    revision: text(100),
    savedAt: instantIso,
  });
  const kpiEvidence = z.strictObject({
    origin: z.enum([
      "garmin",
      "user-report",
      "model-interpretation",
      "recorded-source",
    ]),
    references: z.array(text(300)).max(20),
    qualification: text(500).optional(),
    limitations: text(500).optional(),
  });
  const kpiTrack = z.strictObject({
    key: text(60),
    kind: z.enum(["numeric", "qualifying"]),
    unit: text(60),
    meaning: text(300),
    target: z
      .strictObject({
        comparator: z.enum(["at-least", "at-most", "equal", "range"]),
        value: z.union([z.number(), z.boolean()]),
        upper: z.number().optional(),
      })
      .nullable(),
    availablePoints: z.number().min(0).nullable().optional(),
  });
  const kpiSet = z.strictObject({
    id: text(100),
    origin: z.enum(["planned", "adaptation", "review-defined"]),
    savedAt: instantIso,
    provenance: text(300).optional(),
    items: z
      .array(
        z.strictObject({
          id: text(100),
          conceptId: text(100),
          label: text(200),
          definition: text(500).optional(),
          selection: text(500).optional(),
          evidenceRequired: text(500).optional(),
          scoring: text(500).optional(),
          tracks: z.array(kpiTrack).min(1).max(10),
        }),
      )
      .min(1)
      .max(20),
  });
  const kpiAssessment = z.strictObject({
    setId: text(100),
    revision: text(100),
    savedAt: instantIso,
    asOf: instantIso,
    status: z.enum(["supported", "provisional", "unavailable"]),
    totalPoints: z.number().nullable(),
    explanation: text(1000).optional(),
    items: z
      .array(
        z.strictObject({
          itemId: text(100),
          actuals: z
            .array(
              z.strictObject({
                trackKey: text(60),
                value: z.union([z.number(), z.boolean()]).nullable(),
                awardedPoints: z.number().nullable().optional(),
              }),
            )
            .max(10),
          explanation: text(1000).optional(),
          status: z.enum(["supported", "provisional", "unavailable"]),
          evidence: kpiEvidence,
        }),
      )
      .max(20),
    extras: z
      .array(
        z.strictObject({
          label: text(200),
          points: z.number(),
          explanation: text(1000),
          evidence: kpiEvidence,
        }),
      )
      .max(10),
  });
  const weeklyPlan = file({
    week,
    original: planDocument.optional(),
    latest: planDocument.optional(),
    review: planDocument
      .extend({ asOf: instantIso, planRevision: text(100).nullable() })
      .optional(),
    kpis: z
      .strictObject({
        revision: text(100),
        originalId: text(100).nullable(),
        latestId: text(100).nullable(),
        reviewDefinedId: text(100).nullable(),
        sets: z.array(kpiSet).max(128),
        assessments: z.array(kpiAssessment).max(128),
      })
      .optional(),
  });

  const conversation = file({
    id: slug,
    title: text(200),
    manualTitle: z.boolean().optional(),
    createdAt: when,
    messages: z
      .array(
        z.strictObject({
          id: slug,
          role: z.enum(["user", "assistant"]),
          content: text(30_000),
          at: when,
        }),
      )
      .min(1)
      .max(500),
  });

  const memory = file({
    id: slug,
    kind: z.enum([
      "conversation",
      "saved_preference",
      "correction",
      "temporary",
    ]),
    text: text(700),
    source: text(80),
    sourceConversation: slug.optional(),
    createdAt: when,
    expiresAt: when.optional(),
  });

  const summary = file({
    text: text(6000),
    publishedAt: when,
    // The user's own saved preferences, shown beside the generated summary.
    preferences: z.array(text(300)).max(10).optional(),
  });

  return {
    dataset,
    profile,
    activity,
    stream,
    healthDay,
    generalPlan,
    weeklyPlan,
    conversation,
    memory,
    summary,
  };
}

type Schemas = ReturnType<typeof createSchemas>;
export type Dataset = z.infer<Schemas["dataset"]>;
export type Profile = z.infer<Schemas["profile"]>;
export type ActivityFixture = z.infer<Schemas["activity"]>;
export type StreamFixture = z.infer<Schemas["stream"]>;
export type HealthDayFixture = z.infer<Schemas["healthDay"]>;
export type GeneralPlanFixture = z.infer<Schemas["generalPlan"]>;
export type WeeklyPlanFixture = z.infer<Schemas["weeklyPlan"]>;
export type ConversationFixture = z.infer<Schemas["conversation"]>;
export type MemoryFixture = z.infer<Schemas["memory"]>;
export type SummaryFixture = z.infer<Schemas["summary"]>;

// ---- Chat scripts (replay + recorder) ----

const delay = z.number().int().min(0).max(30_000);
export const chatScriptSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  name: slug,
  turns: z
    .array(
      z.strictObject({
        id: slug,
        match: z
          .strictObject({
            equals: text(2000).optional(),
            contains: text(2000).optional(),
            regex: text(500).optional(),
          })
          .refine(
            (value) =>
              Object.values(value).filter((entry) => entry !== undefined)
                .length === 1,
            { message: "give exactly one of equals, contains or regex" },
          ),
        steps: z
          .array(
            z.union([
              z.strictObject({
                toolCalls: z
                  .array(
                    z.strictObject({
                      name: text(100),
                      arguments: z.record(z.string(), json),
                    }),
                  )
                  .min(1)
                  .max(8),
                delayMs: delay.optional(),
              }),
              z.strictObject({ text: text(30_000), delayMs: delay.optional() }),
            ]),
          )
          .min(1)
          .max(30),
      }),
    )
    .min(1)
    .max(200),
});
export type ChatScript = z.infer<typeof chatScriptSchema>;
