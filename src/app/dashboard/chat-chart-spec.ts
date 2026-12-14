const CHART_LIMITS = {
  sourceCharacters: 8_000,
  categories: 60,
  rows: 60,
  slices: 60,
  series: 6,
  textCharacters: 200,
} as const;

export type ChartValue = number | null;

type ChartSeries = {
  name: string;
  unit?: string;
  values: ChartValue[];
};

export type CartesianChartSpec = {
  type: "bar" | "line" | "area";
  title: string;
  unit?: string;
  yLabel?: string;
  note?: string;
  stacked: boolean;
  categories: string[];
  series: ChartSeries[];
};

export type ProgressRow = {
  label: string;
  actual: ChartValue;
  target: ChartValue;
  unit?: string;
  note?: string;
};

export type ProgressChartSpec = {
  type: "progress";
  title: string;
  unit?: string;
  note?: string;
  rows: ProgressRow[];
};

export type DonutChartSpec = {
  type: "donut";
  title: string;
  unit?: string;
  note?: string;
  centerLabel: string;
  slices: { label: string; value: ChartValue }[];
  total: number;
};

export type ChartSpec = CartesianChartSpec | ProgressChartSpec | DonutChartSpec;

export type ChartSpecResult =
  { ok: true; spec: ChartSpec } | { ok: false; reason: string };

class InvalidChartSpec extends Error {}

function fail(reason: string): never {
  throw new InvalidChartSpec(reason);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredText(value: unknown, field: string): string {
  const text = optionalText(value, field);
  if (text === undefined) fail(`${field} is required`);
  return text;
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") fail(`${field} must be text`);
  const text = value.trim();
  if (text.length > CHART_LIMITS.textCharacters) fail(`${field} is too long`);
  return text || undefined;
}

function chartValue(
  value: unknown,
  field: string,
  allowNegative: boolean,
): ChartValue {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(`${field} must be a finite number or null`);
  }
  if (!allowNegative && value < 0) fail(`${field} must not be negative`);
  return value;
}

function list(value: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(value) || !value.length) fail(`${field} must be a list`);
  if (value.length > max) fail(`${field} has more than ${max} entries`);
  return value;
}

function parseCartesian(
  source: Record<string, unknown>,
  type: CartesianChartSpec["type"],
  base: { title: string; unit?: string; note?: string },
): CartesianChartSpec {
  if (source.stacked !== undefined && typeof source.stacked !== "boolean") {
    fail("stacked must be true or false");
  }
  const stacked = source.stacked === true;
  if (stacked && type === "line") fail("line charts cannot be stacked");
  const categories = list(
    source.categories,
    "categories",
    CHART_LIMITS.categories,
  ).map((category, index) => requiredText(category, `categories[${index}]`));
  const series = list(source.series, "series", CHART_LIMITS.series).map(
    (entry, seriesIndex): ChartSeries => {
      const field = `series[${seriesIndex}]`;
      if (!isRecord(entry)) fail(`${field} must be an object`);
      const values = list(
        entry.values,
        `${field}.values`,
        CHART_LIMITS.categories,
      );
      if (values.length !== categories.length) {
        fail(`${field}.values must have one value per category`);
      }
      return {
        name: requiredText(entry.name, `${field}.name`),
        unit: optionalText(entry.unit, `${field}.unit`),
        values: values.map((value, index) =>
          chartValue(value, `${field}.values[${index}]`, !stacked),
        ),
      };
    },
  );
  return {
    type,
    ...base,
    yLabel: optionalText(source.yLabel, "yLabel"),
    stacked,
    categories,
    series,
  };
}

function parseProgress(
  source: Record<string, unknown>,
  base: { title: string; unit?: string; note?: string },
): ProgressChartSpec {
  const rows = list(source.rows, "rows", CHART_LIMITS.rows).map(
    (entry, index): ProgressRow => {
      const field = `rows[${index}]`;
      if (!isRecord(entry)) fail(`${field} must be an object`);
      return {
        label: requiredText(entry.label, `${field}.label`),
        actual: chartValue(entry.actual ?? null, `${field}.actual`, false),
        target: chartValue(entry.target ?? null, `${field}.target`, false),
        unit: optionalText(entry.unit, `${field}.unit`),
        note: optionalText(entry.note, `${field}.note`),
      };
    },
  );
  return { type: "progress", ...base, rows };
}

function parseDonut(
  source: Record<string, unknown>,
  base: { title: string; unit?: string; note?: string },
): DonutChartSpec {
  const slices = list(source.slices, "slices", CHART_LIMITS.slices).map(
    (entry, index) => {
      const field = `slices[${index}]`;
      if (!isRecord(entry)) fail(`${field} must be an object`);
      return {
        label: requiredText(entry.label, `${field}.label`),
        value: chartValue(entry.value, `${field}.value`, false),
      };
    },
  );
  const total = slices.reduce((sum, slice) => sum + (slice.value ?? 0), 0);
  if (!Number.isFinite(total) || total <= 0) {
    fail("donut requires a finite positive total");
  }
  return {
    type: "donut",
    ...base,
    centerLabel: optionalText(source.centerLabel, "centerLabel") ?? "total",
    slices,
    total,
  };
}

function parseSpec(source: string): ChartSpec {
  if (source.length > CHART_LIMITS.sourceCharacters) fail("chart is too large");
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    fail("chart is not valid JSON");
  }
  if (!isRecord(parsed)) fail("chart must be a JSON object");
  if (parsed.version !== undefined && parsed.version !== 1) {
    fail("unsupported chart version");
  }
  const base = {
    title: requiredText(parsed.title, "title"),
    unit: optionalText(parsed.unit, "unit"),
    note: optionalText(parsed.note, "note"),
  };
  switch (parsed.type) {
    case "bar":
    case "line":
    case "area":
      return parseCartesian(parsed, parsed.type, base);
    case "progress":
      return parseProgress(parsed, base);
    case "donut":
      return parseDonut(parsed, base);
    default:
      return fail("unknown chart type");
  }
}

export function parseChartSpec(source: string): ChartSpecResult {
  try {
    return { ok: true, spec: parseSpec(source) };
  } catch (error) {
    if (error instanceof InvalidChartSpec) {
      return { ok: false, reason: error.message };
    }
    throw error;
  }
}
