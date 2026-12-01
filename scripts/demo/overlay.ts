// Run-time mock overlays: one small local JSON file (or an inline scene
// `overlay`) that patches a demo dataset or starts from an empty one, so a tester
// can prepare any situation with no repository change. An overlay is data only:
// items to add, change or remove, seeded generators, and scripted chat turns.
// It is read with the same rules as a fixture (regular file, no link, size cap,
// duplicate keys, the sanitization denylist) and merged on the raw records
// before the ordinary schemas run, so every refusal names the overlay file and
// the field inside it.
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
/** An item to add or merge, or null to remove it. */
const items = z.record(z.string(), raw.nullable());

const overlaySchema = z.strictObject({
  schemaVersion: z.literal(1),
  description: z.string().max(500).optional(),
  /** A dataset name, or null to start from an empty dataset. Default: the scene or CLI dataset. */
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
      /** A chat script name, or null for only the overlay turns. Default: the dataset's script. */
      base: slug.nullable().optional(),
      turns: z.array(chatTurnSchema).max(200).optional(),
    })
    .optional(),
});
type Overlay = z.infer<typeof overlaySchema>;

export type LoadedOverlay = {
  /** `scene-inline`, or the absolute path of the overlay file. */
  source: string;
  /** What a refusal names: the overlay path as given, or the scene file. */
  shown: string;
  /** Field path of the overlay inside `shown` (`overlay` for a scene's inline one). */
  prefix: string;
  sha256: string;
  value: Overlay;
};
export type OverlayRecord = Pick<LoadedOverlay, "source" | "sha256">;

/** Where an overlay comes from, before it is read. */
export type OverlayInput =
  { file: string } | { inline: unknown; shown: string; prefix: string };

/** JSON with every object's keys sorted, so equal overlays hash equally. */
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

/**
 * The overlay a scene file carries, if any: `overlay` is an inline object or
 * `{ "file": "<path relative to the scene>" }`.
 */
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

/** Overlay inputs of one scene file, read loosely (the scene itself is validated elsewhere). */
export function sceneFileOverlays(sceneFile: string): OverlayInput[] {
  const scene = readValidJson(sceneFile, sceneFile);
  return sceneOverlayInput(
    sceneFile,
    scene && typeof scene === "object" ? (scene as Raw).overlay : undefined,
  );
}

// ---- Merge ----

/** One raw fixture record and where a refusal about it points. */
export type Entry = {
  raw: Raw;
  /** The file a refusal names (the fixture file, or the overlay). */
  shown: string;
  /** Field path of the record inside `shown`; empty for a fixture file. */
  prefix: string;
  /** File-name stem of a committed fixture; absent for overlay records. */
  stem?: string;
};

/** Raw records of a dataset by collection, before the schemas run. */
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

/** ISO date of a civil day or Monday reference as written in a fixture. */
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

/** The ISO key of a fixture's own `day` or `week`, or null when unreadable. */
export const recordKey = (
  record: Raw,
  field: "day" | "week",
  context: DateContext,
) =>
  isoOf(record[field], field === "day" ? "dayOffset" : "weekOffset", context);

/**
 * An overlay key (`-3` or `2026-11-27` for a day, `-1` or a Monday for a week)
 * as an ISO date plus the form the dataset's date mode writes.
 */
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
  /** Overlay section name, also the field path prefix. */
  name:
    "activities" | "streams" | "health" | "weekly" | "conversations" | "memory";
  /** The map key and default fields for an item key. */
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
  // Authored and earlier items win over a generated one with the same id or day.
  if (!map.has(key))
    map.set(key, {
      raw: record,
      shown: overlay.shown,
      prefix: join(overlay.prefix, prefix),
    });
}

/** A dotted field path from non-empty parts. */
export const fieldPath = (...parts: string[]) =>
  parts.filter(Boolean).join(".");
const join = fieldPath;

/** Index suffix for a generator list: `generate.activities[2]`. */
const at = (name: string, index: number) => `${name}[${index}]`;

/** Adds the overlay's generated records (never over an existing item). */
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

/** Adds, merges or removes the overlay's explicit items. */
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
        // An activity's stream goes with it.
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

/** A dataset patch may fill in fields, but never rename it or change its date mode. */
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

/** Where `requires` was last set, for refusals about missing coverage. */
export type RequiresSource = { file: string; field: string };

/** The date mode and anchor a dataset resolves with, after the overlay headers. */
export function overlayHeader(
  base: Raw,
  overlays: LoadedOverlay[],
  hasBase: boolean,
): Raw {
  let header = base;
  for (const overlay of overlays) {
    const patchValue = overlay.value.dataset;
    if (!patchValue) continue;
    if (hasBase && ("dates" in patchValue || "name" in patchValue)) continue; // patchHeader refuses these with the field named.
    header = { ...header, ...patchValue };
  }
  return header;
}

/**
 * Applies every overlay, in order, to the raw dataset: generated items first
 * (never over an existing item), then the overlay's own items.
 */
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
