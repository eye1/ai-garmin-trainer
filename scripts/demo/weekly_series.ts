// Compact weekly-history generator for relative demo datasets. One reviewed
// `weekly-series.json` expands into ordinary weekly-plan records, which then pass
// the same schema as authored `weekly/*.json` files. Plans, reviews and numbers
// are authored and fictional: nothing here reads or derives real data.
import { createHash } from "node:crypto";
import { z } from "zod";
import { slug } from "./schema";

const DAY_MS = 86_400_000;
const text = (limit: number) => z.string().min(1).max(limit);
const week = z.number().int().min(-520).max(-1);

export const weeklySeriesSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    /** Inclusive weekOffset range, at most 52 weeks. */
    weeks: z.strictObject({ from: week, to: week }),
    /** Seeds the bounded per-KPI variation, so a rebuild is identical. */
    seed: z.number().int().min(0).max(1_000_000),
    /** Fraction of each KPI target reached, oldest week first; cycled. */
    achievement: z.array(z.number().min(0).max(1.5)).min(1).max(52),
    /** Largest relative per-KPI deviation from `achievement` (0 to 0.25). */
    spread: z.number().min(0).max(0.25),
    kpis: z
      .array(
        z.strictObject({
          id: slug,
          conceptId: slug,
          label: text(200),
          definition: text(500).optional(),
          unit: text(60),
          trackKey: text(60),
          meaning: text(300),
          target: z.number().positive(),
          availablePoints: z.number().positive(),
        }),
      )
      .min(1)
      .max(10),
    /** Cycled, oldest week first; the `{theme}` placeholder. */
    themes: z.array(text(120)).min(1).max(12),
    plan: z.strictObject({ title: text(200), body: text(4000) }),
    review: z.strictObject({ title: text(200), body: text(4000) }),
  })
  .refine((value) => value.weeks.from <= value.weeks.to, {
    path: ["weeks"],
    message: "from must not be after to",
  })
  .refine((value) => value.weeks.to - value.weeks.from < 52, {
    path: ["weeks"],
    message: "at most 52 weeks",
  })
  .refine(
    (value) =>
      new Set(value.kpis.map((kpi) => kpi.id)).size === value.kpis.length,
    { path: ["kpis"], message: "duplicate KPI id" },
  );
export type WeeklySeries = z.infer<typeof weeklySeriesSchema>;

const PLACEHOLDERS = new Set(["week", "theme", "percent", "points", "total"]);

/** Placeholders a template uses that the generator does not know, first one only. */
export function unknownPlaceholder(template: string): string | null {
  for (const [, name] of template.matchAll(/\{([^{}]*)\}/g))
    if (!PLACEHOLDERS.has(name!)) return name!;
  return null;
}

const rounded = (value: number) => Math.round(value * 10) / 10;
/** Deterministic number in [-1, 1) from the seed, week and KPI. */
function jitter(seed: number, weekOffset: number, kpi: string) {
  const digest = createHash("sha256")
    .update(`${seed}:${weekOffset}:${kpi}`)
    .digest();
  return digest.readUInt32BE(0) / 2 ** 31 - 1;
}

function fill(template: string, values: Record<string, string>) {
  return template.replace(/\{([^{}]*)\}/g, (_, name: string) => values[name]!);
}

/**
 * Raw weekly-plan records (relative dates) for every week in the series, oldest
 * first. `anchorDay` is the dataset's resolved anchor (YYYY-MM-DD).
 */
export function expandWeeklySeries(series: WeeklySeries, anchorDay: string) {
  const anchorMs = Date.parse(`${anchorDay}T00:00:00Z`);
  const mondayShift = -((new Date(anchorMs).getUTCDay() + 6) % 7);
  const available = series.kpis.reduce(
    (sum, kpi) => sum + kpi.availablePoints,
    0,
  );
  const records: Record<string, unknown>[] = [];
  for (
    let weekOffset = series.weeks.from;
    weekOffset <= series.weeks.to;
    weekOffset++
  ) {
    const index = weekOffset - series.weeks.from;
    const mondayOffset = mondayShift + weekOffset * 7;
    const monday = new Date(anchorMs + mondayOffset * DAY_MS)
      .toISOString()
      .slice(0, 10);
    const planSaved = { dayOffset: mondayOffset - 1, time: "19:30" };
    const reviewSaved = { dayOffset: mondayOffset + 6, time: "19:30" };
    const reviewAsOf = { dayOffset: mondayOffset + 6, time: "20:00" };
    const reached = series.achievement[index % series.achievement.length]!;
    const results = series.kpis.map((kpi) => {
      const factor =
        reached * (1 + series.spread * jitter(series.seed, weekOffset, kpi.id));
      const value = Math.max(0, Math.round(kpi.target * factor));
      return {
        kpi,
        value,
        points: rounded(kpi.availablePoints * Math.min(1, value / kpi.target)),
      };
    });
    const total = rounded(
      results.reduce((sum, result) => sum + result.points, 0),
    );
    const values = {
      week: monday,
      theme: series.themes[index % series.themes.length]!,
      percent: String(Math.round((total / available) * 100)),
      points: String(total),
      total: String(available),
    };
    const document = (kind: "plan" | "review", saved: object) => ({
      title: fill(series[kind].title, values),
      contentMarkdown: fill(series[kind].body, values),
      revision: `${kind}-${weekOffset < 0 ? `m${-weekOffset}` : weekOffset}`,
      savedAt: saved,
    });
    const setId = `set-g${-weekOffset}`;
    records.push({
      schemaVersion: 1,
      week: { weekOffset },
      original: document("plan", planSaved),
      latest: document("plan", planSaved),
      review: {
        ...document("review", reviewSaved),
        asOf: reviewAsOf,
        planRevision: `plan-${weekOffset < 0 ? `m${-weekOffset}` : weekOffset}`,
      },
      kpis: {
        revision: `kpi-g${-weekOffset}`,
        originalId: setId,
        latestId: setId,
        reviewDefinedId: null,
        sets: [
          {
            id: setId,
            origin: "planned",
            savedAt: planSaved,
            provenance: "Agreed with the trainer in chat",
            items: series.kpis.map((kpi) => ({
              id: kpi.id,
              conceptId: kpi.conceptId,
              label: kpi.label,
              ...(kpi.definition ? { definition: kpi.definition } : {}),
              tracks: [
                {
                  key: kpi.trackKey,
                  kind: "numeric",
                  unit: kpi.unit,
                  meaning: kpi.meaning,
                  target: { comparator: "at-least", value: kpi.target },
                  availablePoints: kpi.availablePoints,
                },
              ],
            })),
          },
        ],
        assessments: [
          {
            setId,
            revision: `assess-g${-weekOffset}`,
            savedAt: reviewAsOf,
            asOf: reviewAsOf,
            status: "supported",
            totalPoints: total,
            explanation: "Scored from the synced activities for the week.",
            items: results.map(({ kpi, value, points }) => ({
              itemId: kpi.id,
              actuals: [
                { trackKey: kpi.trackKey, value, awardedPoints: points },
              ],
              status: "supported",
              evidence: {
                origin: "garmin",
                references: ["Activity summaries"],
                qualification: "Measured from imported activities",
              },
            })),
            extras: [],
          },
        ],
      },
    });
  }
  return records;
}
