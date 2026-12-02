import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { FixtureError } from "./fixture_error";
import { parseFile, parseValue, readValidJson } from "./fixture_file";
import {
  activityGeneratorSchema,
  GeneratorError,
  generateActivities,
  generateHealth,
  healthGeneratorSchema,
  type DateContext,
} from "./generate";
import { chatTurnSchema, slug } from "./schema";
import { expandWeeklySeries, weeklySeriesSchema } from "./weekly_series";

const DAY_MS = 86_400_000;

type Raw = Record<string, unknown>;
const raw = z.record(z.string(), z.unknown());
const items = z.record(z.string(), raw.nullable());

const overlaySchema = z.strictObject({
  schemaVersion: z.literal(1),
  description: z.string().max(500).optional(),
  base: slug.nullable().optional(),
  dataset: raw.optional(),
  profile: raw.optional(),
  generalPlan: raw.nullable().optional(),
  summary: raw.nullable().optional(),
  activities: items.optional(),
  streams: items.optional(),
  health: items.optional(),
  weekly: items.optional(),
  conversations: items.optional(),
  memory: items.optional(),
  generate: z
    .strictObject({
      activities: z.array(activityGeneratorSchema).max(20).optional(),
      health: z.array(healthGeneratorSchema).max(10).optional(),
      weekly: weeklySeriesSchema.optional(),
    })
    .optional(),
  chat: z
    .strictObject({
      base: slug.nullable().optional(),
      turns: z.array(chatTurnSchema).max(200).optional(),
    })
    .optional(),
});
type Overlay = z.infer<typeof overlaySchema>;

export type LoadedOverlay = {
  source: string;
  shown: string;
  prefix: string;
  sha256: string;
  value: Overlay;
};
export type OverlayRecord = Pick<LoadedOverlay, "source" | "sha256">;

export type OverlayInput =
  { file: string } | { inline: unknown; shown: string; prefix: string };

function canonicalJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

export function readOverlays(inputs: OverlayInput[]): LoadedOverlay[] {
  return inputs.map((input) => {
    const loaded =
      "file" in input
        ? {
            source: resolve(input.file),
            shown: input.file,
            prefix: "",
            value: parseFile(overlaySchema, input.file, input.file),
          }
        : {
            source: "scene-inline",
            shown: input.shown,
            prefix: input.prefix,
            value: parseValue(
              overlaySchema,
              input.inline,
              input.shown,
              input.prefix,
            ),
          };
    return {
      ...loaded,
      sha256: createHash("sha256")
        .update(canonicalJson(loaded.value))
        .digest("hex"),
    };
  });
}

export const overlayRecords = (overlays: LoadedOverlay[]): OverlayRecord[] =>
  overlays.map(({ source, sha256 }) => ({ source, sha256 }));

export function sceneOverlayInput(
  sceneFile: string,
  value: unknown,
): OverlayInput[] {
  if (value === undefined) return [];
  const object = raw.safeParse(value);
  if (!object.success)
    throw new FixtureError(sceneFile, "overlay", "must be an object");
  const keys = Object.keys(object.data);
  if (keys.length === 1 && keys[0] === "file") {
    const file = object.data.file;
    if (typeof file !== "string" || !file)
      throw new FixtureError(sceneFile, "overlay.file", "must be a path");
    return [{ file: resolve(dirname(resolve(sceneFile)), file) }];
  }
  return [{ inline: value, shown: sceneFile, prefix: "overlay" }];
}

export function sceneFileOverlays(sceneFile: string): OverlayInput[] {
  const scene = readValidJson(sceneFile, sceneFile);
  return sceneOverlayInput(
    sceneFile,
    scene && typeof scene === "object" ? (scene as Raw).overlay : undefined,
  );
}

export type Entry = {
  raw: Raw;
  shown: string;
  prefix: string;
  stem?: string;
};

export type RawDataset = {
  dataset: Entry;
  profile: Entry | null;
  generalPlan: Entry | null;
  summary: Entry | null;
  activities: Map<string, Entry>;
  streams: Map<string, Entry>;
  health: Map<string, Entry>;
  weekly: Map<string, Entry>;
  conversations: Map<string, Entry>;
  memory: Map<string, Entry>;
};

export const EMPTY_DATASET: Raw = {
  schemaVersion: 1,
  name: "overlay",
  description: "A synthetic dataset built from a mock overlay.",
  dates: "relative",
  timeZone: "UTC",
  model: { modelId: "outbeat-demo-script" },
  chatScript: "overlay",
  requires: [],
};
const EMPTY_PROFILE: Raw = {
  schemaVersion: 1,
  goals: [],
  sports: [],
  constraints: [],
  preferences: {},
  updatedAt: { dayOffset: 0 },
};

function isoOf(
  value: unknown,
  field: "dayOffset" | "weekOffset",
  context: DateContext,
): string | null {
  if (typeof value === "string") return value;
  if (
    context.mode !== "relative" ||
    !value ||
    typeof value !== "object" ||
    typeof (value as Raw)[field] !== "number"
  )
    return null;
  const offset = (value as Record<string, number>)[field]!;
  const anchorMs = Date.parse(`${context.anchorDay}T00:00:00Z`);
  if (field === "dayOffset")
    return new Date(anchorMs + offset * DAY_MS).toISOString().slice(0, 10);
  const monday = anchorMs - ((new Date(anchorMs).getUTCDay() + 6) % 7) * DAY_MS;
  return new Date(monday + offset * 7 * DAY_MS).toISOString().slice(0, 10);
}

export const recordKey = (
  record: Raw,
  field: "day" | "week",
  context: DateContext,
) =>
  isoOf(record[field], field === "day" ? "dayOffset" : "weekOffset", context);

function dateKey(
  key: string,
  field: "day" | "week",
  context: DateContext,
  fail: (message: string) => never,
): { iso: string; written: unknown } {
  const offset = /^-?\d+$/.test(key) ? Number(key) : null;
  const unit = field === "day" ? "dayOffset" : "weekOffset";
  if (offset !== null) {
    if (context.mode !== "relative")
      return fail(`an absolute dataset needs an ISO date, not an offset`);
    return {
      iso: isoOf({ [unit]: offset }, unit, context)!,
      written: { [unit]: offset },
    };
  }
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(key) ||
    !Number.isFinite(Date.parse(`${key}T00:00:00Z`))
  )
    return fail("must be an offset such as -3 or an ISO date");
  if (context.mode === "absolute") return { iso: key, written: key };
  const anchorMs = Date.parse(`${context.anchorDay}T00:00:00Z`);
  const days = Math.round((Date.parse(`${key}T00:00:00Z`) - anchorMs) / DAY_MS);
  if (field === "day") return { iso: key, written: { dayOffset: days } };
  const monday = anchorMs - ((new Date(anchorMs).getUTCDay() + 6) % 7) * DAY_MS;
  const weeks = Math.round(
    (Date.parse(`${key}T00:00:00Z`) - monday) / (7 * DAY_MS),
  );
  return { iso: key, written: { weekOffset: weeks } };
}

type Section = {
  name:
    "activities" | "streams" | "health" | "weekly" | "conversations" | "memory";
  resolve: (
    key: string,
    fail: (message: string) => never,
  ) => { key: string; defaults: Raw };
};

const idSection = (
  name: Section["name"],
  field: "id" | "activity",
): Section => ({
  name,
  resolve: (key, fail) => {
    if (!slug.safeParse(key).success)
      fail("key must be a lowercase slug (a-z, 0-9, hyphen)");
    return { key, defaults: { schemaVersion: 1, [field]: key } };
  },
});

function sections(context: DateContext): Section[] {
  const dated = (
    name: "health" | "weekly",
    field: "day" | "week",
  ): Section => ({
    name,
    resolve: (key, fail) => {
      const { iso, written } = dateKey(key, field, context, fail);
      return { key: iso, defaults: { schemaVersion: 1, [field]: written } };
    },
  });
  return [
    idSection("activities", "id"),
    idSection("streams", "activity"),
    dated("health", "day"),
    dated("weekly", "week"),
    idSection("conversations", "id"),
    idSection("memory", "id"),
  ];
}

function addGenerated(
  map: Map<string, Entry>,
  key: string,
  record: Raw,
  overlay: LoadedOverlay,
  prefix: string,
) {
  if (!map.has(key))
    map.set(key, {
      raw: record,
      shown: overlay.shown,
      prefix: join(overlay.prefix, prefix),
    });
}

export const fieldPath = (...parts: string[]) =>
  parts.filter(Boolean).join(".");
const join = fieldPath;

const at = (name: string, index: number) => `${name}[${index}]`;

function generate(
  data: RawDataset,
  overlay: LoadedOverlay,
  index: number,
  context: DateContext,
) {
  const generator = overlay.value.generate;
  if (!generator) return;
  const refuse = (path: string, error: GeneratorError): never => {
    throw new FixtureError(
      overlay.shown,
      join(overlay.prefix, path, error.field),
      error.message,
    );
  };
  for (const [position, spec] of (generator.activities ?? []).entries())
    try {
      for (const record of generateActivities(
        spec,
        `o${index}-${position}`,
        context,
      ))
        addGenerated(
          data.activities,
          record.id as string,
          record,
          overlay,
          at("generate.activities", position),
        );
    } catch (error) {
      if (error instanceof GeneratorError)
        refuse(at("generate.activities", position), error);
      throw error;
    }
  for (const [position, spec] of (generator.health ?? []).entries())
    try {
      for (const record of generateHealth(spec, context)) {
        const key = recordKey(record, "day", context)!;
        addGenerated(
          data.health,
          key,
          record,
          overlay,
          at("generate.health", position),
        );
      }
    } catch (error) {
      if (error instanceof GeneratorError)
        refuse(at("generate.health", position), error);
      throw error;
    }
  if (generator.weekly) {
    if (context.mode !== "relative")
      throw new FixtureError(
        overlay.shown,
        join(overlay.prefix, "generate.weekly"),
        "needs a relative dataset",
      );
    for (const record of expandWeeklySeries(
      generator.weekly,
      context.anchorDay,
    ))
      addGenerated(
        data.weekly,
        recordKey(record as Raw, "week", context)!,
        record as Raw,
        overlay,
        "generate.weekly",
      );
  }
}

function patch(data: RawDataset, overlay: LoadedOverlay, context: DateContext) {
  const { value } = overlay;
  for (const section of sections(context)) {
    const patches = value[section.name];
    if (!patches) continue;
    const map = data[section.name];
    for (const [rawKey, item] of Object.entries(patches)) {
      const here = join(overlay.prefix, section.name, rawKey);
      const fail = (message: string): never => {
        throw new FixtureError(overlay.shown, here, message);
      };
      const { key, defaults } = section.resolve(rawKey, fail);
      const existing = map.get(key);
      if (item === null) {
        if (!existing) fail("cannot remove: no item with this key");
        map.delete(key);
        if (section.name === "activities") data.streams.delete(key);
        continue;
      }
      map.set(key, {
        raw: { ...defaults, ...existing?.raw, ...item },
        shown: overlay.shown,
        prefix: here,
      });
    }
  }
  const single = (
    name: "profile" | "generalPlan" | "summary",
    entry: Entry | null,
    base: Raw,
  ): Entry | null => {
    const patchValue = value[name];
    if (patchValue === undefined) return entry;
    if (patchValue === null) {
      if (name === "profile")
        throw new FixtureError(
          overlay.shown,
          join(overlay.prefix, name),
          "cannot be removed: a profile is required",
        );
      return null;
    }
    return {
      raw: { ...base, ...entry?.raw, ...patchValue },
      shown: overlay.shown,
      prefix: join(overlay.prefix, name),
    };
  };
  data.profile = single("profile", data.profile, { schemaVersion: 1 });
  data.generalPlan = single("generalPlan", data.generalPlan, {
    schemaVersion: 1,
  });
  data.summary = single("summary", data.summary, { schemaVersion: 1 });
}

function patchHeader(
  data: RawDataset,
  overlay: LoadedOverlay,
  hasBase: boolean,
) {
  const header = overlay.value.dataset;
  if (!header) return;
  const refuse = (field: string, message: string): never => {
    throw new FixtureError(
      overlay.shown,
      join(overlay.prefix, "dataset", field),
      message,
    );
  };
  if ("anchor" in header) refuse("anchor", "use --anchor or the scene anchor");
  if (hasBase)
    for (const field of ["name", "dates"])
      if (field in header)
        refuse(field, "only an empty-base overlay (base: null) sets this");
  data.dataset = {
    raw: { ...data.dataset.raw, ...header },
    shown: overlay.shown,
    prefix: join(overlay.prefix, "dataset"),
  };
}

export type RequiresSource = { file: string; field: string };

export function overlayHeader(
  base: Raw,
  overlays: LoadedOverlay[],
  hasBase: boolean,
): Raw {
  let header = base;
  for (const overlay of overlays) {
    const patchValue = overlay.value.dataset;
    if (!patchValue) continue;
    if (hasBase && ("dates" in patchValue || "name" in patchValue)) continue;
    header = { ...header, ...patchValue };
  }
  return header;
}

export function applyOverlays(
  data: RawDataset,
  overlays: LoadedOverlay[],
  context: DateContext,
  hasBase: boolean,
): RequiresSource | null {
  let requires: RequiresSource | null = null;
  for (const [index, overlay] of overlays.entries()) {
    patchHeader(data, overlay, hasBase);
    if (overlay.value.dataset && "requires" in overlay.value.dataset)
      requires = {
        file: overlay.shown,
        field: join(overlay.prefix, "dataset.requires"),
      };
    if (!hasBase && !data.profile)
      data.profile = {
        raw:
          context.mode === "relative"
            ? { ...EMPTY_PROFILE }
            : { schemaVersion: 1 },
        shown: overlay.shown,
        prefix: join(overlay.prefix, "profile"),
      };
    generate(data, overlay, index, context);
    patch(data, overlay, context);
  }
  return requires;
}
