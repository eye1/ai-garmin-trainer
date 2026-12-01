// Reads a demo dataset folder and validates every file. Each refusal names the
// file and the field, so an agent can fix the exact line it edited.
import { lstatSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { z } from "zod";
import {
  chatScriptSchema,
  createSchemas,
  slug,
  STREAM_POINT_CAP,
  type ActivityFixture,
  type ChatScript,
  type ConversationFixture,
  type Dataset,
  type GeneralPlanFixture,
  type HealthDayFixture,
  type MemoryFixture,
  type Profile,
  type StreamFixture,
  type SummaryFixture,
  type WeeklyPlanFixture,
} from "./schema";
import { FixtureError } from "./fixture_error";
import { parseFile, parseValue, readJson, readValidJson } from "./fixture_file";
import { garminIds, referencedFixture } from "./ids";
import {
  expandWeeklySeries,
  unknownPlaceholder,
  weeklySeriesSchema,
} from "./weekly_series";
import {
  generateActivities,
  generateHealth,
  GeneratorError,
  generatorsSchema,
  type DateContext,
} from "./generate";
import {
  applyOverlays,
  EMPTY_DATASET,
  fieldPath,
  overlayHeader,
  overlayRecords,
  recordKey,
  type Entry,
  type LoadedOverlay,
  type OverlayRecord,
  type RawDataset,
} from "./overlay";

export { FixtureError, parseFile };

export type LoadedDataset = {
  root: string;
  /** Repository-relative dataset folder, the prefix of every refusal's file. */
  folder: string;
  dataset: Dataset;
  profile: Profile;
  activities: (ActivityFixture & { stream: StreamFixture | null })[];
  healthDays: HealthDayFixture[];
  generalPlan: GeneralPlanFixture | null;
  weeklyPlans: WeeklyPlanFixture[];
  conversations: ConversationFixture[];
  memories: MemoryFixture[];
  summary: SummaryFixture | null;
  /** Fixture files read, as repository-relative paths, in a stable order. */
  files: string[];
  /** Overlays applied, in order (empty without `--overlay` or a scene overlay). */
  overlays: OverlayRecord[];
  /** True when an overlay started from no dataset (`base: null`). */
  emptyBase: boolean;
  /** Where `requires` is declared, for a refusal about missing coverage. */
  requiresAt: { file: string; field: string };
  /** Throws a refusal naming the file (fixture or overlay) and field of one item. */
  refuse: Refuse;
};

/** Refuses about one item (`collection`/`id`), naming where it was written. */
export type Refuse = (
  collection: string,
  id: string,
  field: string,
  message: string,
) => never;

function folder(root: string, name: string): string[] {
  try {
    return readdirSync(join(root, name))
      .filter((entry) => entry.endsWith(".json"))
      .sort();
  } catch {
    return [];
  }
}

function checkSlugName(file: string, shown: string) {
  const base = file.replace(/\.json$/, "");
  if (!slug.safeParse(base).success && !/^\d{4}-\d{2}-\d{2}$/.test(base))
    throw new FixtureError(
      shown,
      "",
      "file name must be a lowercase slug or an ISO date",
    );
}

const fixtureGeneratorsSchema = generatorsSchema.extend({
  schemaVersion: z.literal(1),
});
const headerShape = z.looseObject({
  dates: z.enum(["absolute", "relative"]),
  anchor: z.string().optional(),
});
const rawRecord = z.record(z.string(), z.unknown());

function resolveAnchor(
  head: z.infer<typeof headerShape>,
  override: string | undefined,
  shownHeader: string,
) {
  if (override !== undefined) {
    if (head.dates !== "relative")
      throw new FixtureError(
        "--anchor",
        "",
        "only a relative dataset takes an anchor override",
      );
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(override) ||
      new Date(`${override}T12:00:00Z`).toISOString().slice(0, 10) !== override
    )
      throw new FixtureError(
        "--anchor",
        "",
        "must be a real ISO date (YYYY-MM-DD)",
      );
    head.anchor = override;
  }
  // A relative dataset follows the build day unless it or --anchor pins one,
  // so "this week" always looks current; the resolved anchor is in provenance.
  if (head.dates === "relative" && !head.anchor)
    head.anchor = new Date().toISOString().slice(0, 10);
  if (head.dates === "absolute" && head.anchor)
    throw new FixtureError(
      shownHeader,
      "anchor",
      "an absolute dataset takes no anchor",
    );
}

const LISTED_LAST = new Set(["general-plan.json", "summary.json"]);

/** Raw committed records of one dataset folder, by collection. */
function readRaw(
  root: string,
  shown: (...parts: string[]) => string,
  context: DateContext,
  files: string[],
): RawDataset {
  const entry = (...parts: string[]): Entry => {
    // The plan and summary are listed last, after any generated records.
    if (parts.length > 1 || !LISTED_LAST.has(parts[0]!))
      files.push(shown(...parts));
    const path = shown(...parts);
    const value = readValidJson(join(root, ...parts), path);
    return {
      raw: parseValue(rawRecord, value, path),
      shown: path,
      prefix: "",
      stem: parts[parts.length - 1]!.replace(/\.json$/, ""),
    };
  };
  const optional = (file: string) => {
    try {
      lstatSync(join(root, file));
    } catch {
      return null;
    }
    return entry(file);
  };
  const each = (dir: string, keyOf: (item: Entry) => string | null) => {
    const map = new Map<string, Entry>();
    for (const file of folder(root, dir)) {
      checkSlugName(file, shown(dir, file));
      const item = entry(dir, file);
      const key = keyOf(item) ?? item.stem!;
      if (map.has(key))
        throw new FixtureError(
          shown(dir),
          dir === "weekly" ? "week" : "day",
          `two files resolve to ${dir === "weekly" ? "week " : ""}${key}`,
        );
      map.set(key, item);
    }
    return map;
  };
  const byStem = (item: Entry) => item.stem!;
  const data: RawDataset = {
    dataset: entry("dataset.json"),
    profile: entry("profile.json"),
    generalPlan: optional("general-plan.json"),
    summary: optional("summary.json"),
    streams: each("streams", byStem),
    activities: each("activities", byStem),
    health: each("health", (item) => recordKey(item.raw, "day", context)),
    conversations: each("conversations", byStem),
    memory: each("memory", byStem),
    weekly: each("weekly", (item) => recordKey(item.raw, "week", context)),
  };
  return data;
}

/** Weekly records from `weekly-series.json` and activity/health from `generated.json`, never over an authored item. */
function addCommittedGenerators(
  root: string,
  shown: (...parts: string[]) => string,
  data: RawDataset,
  context: DateContext,
  files: string[],
) {
  const exists = (file: string) => {
    try {
      lstatSync(join(root, file));
      return true;
    } catch {
      return false;
    }
  };
  if (exists("weekly-series.json")) {
    const file = shown("weekly-series.json");
    files.push(file);
    const series = parseFile(
      weeklySeriesSchema,
      join(root, "weekly-series.json"),
      file,
    );
    if (context.mode !== "relative")
      throw new FixtureError(file, "", "needs a relative dataset");
    for (const part of ["plan", "review"] as const)
      for (const field of ["title", "body"] as const) {
        const unknown = unknownPlaceholder(series[part][field]);
        if (unknown)
          throw new FixtureError(
            file,
            `${part}.${field}`,
            `unknown placeholder {${unknown}}; use {week}, {theme}, {percent}, {points} or {total}`,
          );
      }
    for (const [index, record] of expandWeeklySeries(
      series,
      context.anchorDay,
    ).entries()) {
      const key = recordKey(
        record as Record<string, unknown>,
        "week",
        context,
      )!;
      // An authored week wins.
      if (!data.weekly.has(key))
        data.weekly.set(key, {
          raw: record as Record<string, unknown>,
          shown: file,
          prefix: `generated week ${series.weeks.from + index}`,
        });
    }
  }
  if (exists("generated.json")) {
    const file = shown("generated.json");
    files.push(file);
    const spec = parseFile(
      fixtureGeneratorsSchema,
      join(root, "generated.json"),
      file,
    );
    const refuse = (path: string, error: unknown): never => {
      if (error instanceof GeneratorError)
        throw new FixtureError(file, `${path}.${error.field}`, error.message);
      throw error;
    };
    for (const [position, generator] of (spec.activities ?? []).entries())
      try {
        for (const record of generateActivities(
          generator,
          `c${position}`,
          context,
        ))
          if (!data.activities.has(record.id as string))
            data.activities.set(record.id as string, {
              raw: record,
              shown: file,
              prefix: `activities[${position}]`,
            });
      } catch (error) {
        refuse(`activities[${position}]`, error);
      }
    for (const [position, generator] of (spec.health ?? []).entries())
      try {
        for (const record of generateHealth(generator, context)) {
          const key = recordKey(record, "day", context)!;
          if (!data.health.has(key))
            data.health.set(key, {
              raw: record,
              shown: file,
              prefix: `health[${position}]`,
            });
        }
      } catch (error) {
        refuse(`health[${position}]`, error);
      }
  }
}

export function loadDataset(
  repositoryRoot: string,
  name: string,
  anchorOverride?: string,
  overlays: LoadedOverlay[] = [],
): LoadedDataset {
  if (!slug.safeParse(name).success)
    throw new FixtureError("--dataset", "", `"${name}" is not a dataset slug`);
  // Only the first overlay names a base; the rest patch what it produced.
  overlays.slice(1).forEach((overlay, index) => {
    if (overlay.value.base !== undefined)
      throw new FixtureError(
        overlay.shown,
        fieldPath(overlay.prefix, "base"),
        `only the first overlay sets the base (overlay ${index + 2} of ${overlays.length})`,
      );
  });
  const baseName =
    overlays[0]?.value.base === undefined ? name : overlays[0].value.base;
  const emptyBase = baseName === null;
  const root = join(
    repositoryRoot,
    "demo-fixtures",
    "datasets",
    baseName ?? "-",
  );
  const shown = (...parts: string[]) =>
    relative(repositoryRoot, join(root, ...parts));
  if (!emptyBase)
    try {
      lstatSync(root);
    } catch {
      throw new FixtureError(
        `demo-fixtures/datasets/${baseName}`,
        "",
        "dataset folder does not exist",
      );
    }
  // The dataset file fixes the date mode and anchor before any date resolves.
  const baseHeader: Record<string, unknown> = emptyBase
    ? { ...EMPTY_DATASET, name }
    : (() => {
        const value = readJson(
          join(root, "dataset.json"),
          shown("dataset.json"),
        );
        return rawRecord.safeParse(value).success
          ? (value as Record<string, unknown>)
          : {};
      })();
  const headerFile = emptyBase
    ? (overlays[0]?.shown ?? "overlay")
    : shown("dataset.json");
  const head = headerShape.safeParse(
    overlayHeader(baseHeader, overlays, !emptyBase),
  );
  if (!head.success)
    throw new FixtureError(
      headerFile,
      "dates",
      'must be "absolute" or "relative"',
    );
  resolveAnchor(head.data, anchorOverride, headerFile);
  const context: DateContext =
    head.data.dates === "relative"
      ? { mode: "relative", anchorDay: head.data.anchor! }
      : { mode: "absolute" };
  const schemas = createSchemas(
    head.data.dates,
    head.data.anchor ?? "1970-01-01",
  );
  const files: string[] = [];

  const data: RawDataset = emptyBase
    ? {
        dataset: {
          raw: { ...EMPTY_DATASET, name },
          shown: headerFile,
          prefix: "",
        },
        profile: null,
        generalPlan: null,
        summary: null,
        activities: new Map(),
        streams: new Map(),
        health: new Map(),
        weekly: new Map(),
        conversations: new Map(),
        memory: new Map(),
      }
    : readRaw(root, shown, context, files);
  if (!emptyBase) {
    addCommittedGenerators(root, shown, data, context, files);
    if (data.generalPlan) files.push(shown("general-plan.json"));
    if (data.summary) files.push(shown("summary.json"));
  }
  const requiresSource = applyOverlays(data, overlays, context, !emptyBase);

  // ---- Validate the merged records with the ordinary schemas ----
  const origins = new Map<string, { file: string; prefix: string }>();
  const validate = <T extends z.ZodType>(
    schema: T,
    item: Entry,
    collection?: string,
    id?: string,
  ): z.infer<T> => {
    if (collection && id)
      origins.set(`${collection}/${id}`, {
        file: item.shown,
        prefix: item.prefix,
      });
    return parseValue(schema, item.raw, item.shown, item.prefix);
  };
  const fieldOf = (
    item: Entry | { shown: string; prefix: string },
    field: string,
  ) =>
    [item.prefix, field].filter(Boolean).join(field.startsWith("[") ? "" : ".");
  const fail = (item: Entry, field: string, message: string): never => {
    throw new FixtureError(item.shown, fieldOf(item, field), message);
  };
  const stemMatches = (item: Entry, id: string) =>
    item.stem === undefined || item.stem === id;

  const dataset = validate(schemas.dataset, data.dataset);
  dataset.anchor = head.data.anchor;
  if (!emptyBase && dataset.name !== baseName)
    fail(data.dataset, "name", `must equal the folder name "${baseName}"`);
  if (emptyBase && !dataset.requires.length)
    throw new FixtureError(
      requiresSource?.file ?? headerFile,
      requiresSource?.field ?? "dataset.requires",
      "an empty-base overlay must declare the screens it covers in dataset.requires",
    );
  if (!data.profile)
    throw new FixtureError(headerFile, "profile", "a profile is required");
  const profile = validate(schemas.profile, data.profile);

  const streams = new Map<string, StreamFixture>();
  for (const [key, item] of data.streams) {
    const value = validate(schemas.stream, item, "streams", key);
    if (!stemMatches(item, value.activity) || value.activity !== key)
      fail(
        item,
        "activity",
        "must equal the file name (one stream file per activity)",
      );
    if (value.rows.length > STREAM_POINT_CAP)
      fail(
        item,
        "rows",
        `${value.rows.length} points exceed the cap of ${STREAM_POINT_CAP}; thin the stream`,
      );
    value.rows.forEach((row, index) => {
      if (row.length !== value.columns.length)
        fail(
          item,
          `rows[${index}]`,
          `has ${row.length} values for ${value.columns.length} columns`,
        );
    });
    if (new Set(value.columns).size !== value.columns.length)
      fail(item, "columns", "duplicate column");
    if (!value.columns.includes("elapsedSec"))
      fail(item, "columns", "must include elapsedSec");
    streams.set(value.activity, value);
  }
  const activities = [...data.activities].map(([key, item]) => {
    const value = validate(schemas.activity, item, "activities", key);
    if (value.id !== key || !stemMatches(item, value.id))
      fail(item, "id", "must equal the file name");
    return { ...value, stream: streams.get(value.id) ?? null };
  });
  for (const id of streams.keys())
    if (!data.activities.has(id)) {
      const item = data.streams.get(id)!;
      fail(
        item,
        "activity",
        item.stem === undefined
          ? `dangling reference: no activity "${id}"`
          : `dangling reference: no activities/${id}.json`,
      );
    }

  const healthDays = [...data.health.values()].map((item) => {
    const value = validate(schemas.healthDay, item);
    if (
      item.stem !== undefined &&
      value.day !== item.stem &&
      dataset.dates === "absolute"
    )
      fail(item, "day", "must equal the file name date");
    return value;
  });
  const conversations = [...data.conversations].map(([key, item]) => {
    const value = validate(schemas.conversation, item, "conversations", key);
    if (value.id !== key || !stemMatches(item, value.id))
      fail(item, "id", "must equal the file name");
    return value;
  });
  const memories = [...data.memory].map(([key, item]) => {
    const value = validate(schemas.memory, item);
    if (value.id !== key || !stemMatches(item, value.id))
      fail(item, "id", "must equal the file name");
    if (
      value.sourceConversation &&
      !conversations.some((c) => c.id === value.sourceConversation)
    )
      fail(
        item,
        "sourceConversation",
        item.stem === undefined
          ? `dangling reference: no conversation "${value.sourceConversation}"`
          : `dangling reference: no conversations/${value.sourceConversation}.json`,
      );
    return value;
  });
  const weeklyPlans = [...data.weekly.values()].map((item) =>
    validate(schemas.weeklyPlan, item),
  );
  const weeks = new Set<string>();
  for (const plan of weeklyPlans) {
    if (weeks.has(plan.week))
      throw new FixtureError(
        headerFile,
        "weekly",
        `two items resolve to week ${plan.week}`,
      );
    weeks.add(plan.week);
  }
  const optional = <T extends z.ZodType>(
    schema: T,
    item: Entry | null,
  ): z.infer<T> | null => (item ? validate(schema, item) : null);

  return {
    root,
    folder: emptyBase ? "overlay" : relative(repositoryRoot, root),
    dataset,
    profile,
    activities,
    healthDays,
    generalPlan: optional(schemas.generalPlan, data.generalPlan),
    weeklyPlans: weeklyPlans.sort((a, b) => a.week.localeCompare(b.week)),
    conversations,
    memories,
    summary: optional(schemas.summary, data.summary),
    files,
    overlays: overlayRecords(overlays),
    emptyBase,
    requiresAt: requiresSource ?? {
      file: shown("dataset.json"),
      field: "requires",
    },
    refuse: (collection, id, field, message) => {
      const origin = origins.get(`${collection}/${id}`) ?? {
        file: shown(collection, `${id}.json`),
        prefix: "",
      };
      throw new FixtureError(
        origin.file,
        fieldOf({ shown: origin.file, prefix: origin.prefix }, field),
        message,
      );
    },
  };
}

/** Where one script turn was written, when it did not come from the committed script. */
export type TurnOrigin = { file: string; prefix: string } | null;

/**
 * A copy of the script whose symbolic `garminId` arguments (`demo-<fixture id>`)
 * are replaced by the dataset's numeric ids. Scripts never hold numeric ids: a
 * hard-coded or unknown reference refuses, naming the script field (or, for an
 * overlay turn, the overlay file and field).
 */
export function resolveScriptReferences(
  script: ChatScript,
  shown: string,
  fixtureIds: readonly string[],
  origins: readonly TurnOrigin[] = [],
): ChatScript {
  const { ids, collision } = garminIds(fixtureIds);
  if (collision)
    throw new FixtureError(
      "activities",
      "id",
      `activities ${collision[0]} and ${collision[1]} derive the same numeric id`,
    );
  return {
    ...script,
    turns: script.turns.map((turn, turnIndex) => ({
      ...turn,
      steps: turn.steps.map((step, stepIndex) => {
        if (!("toolCalls" in step)) return step;
        return {
          ...step,
          toolCalls: step.toolCalls.map((call, callIndex) => {
            const reference = call.arguments.garminId;
            if (reference === undefined) return call;
            const origin = origins[turnIndex] ?? null;
            const rest = `steps[${stepIndex}].toolCalls[${callIndex}].arguments.garminId`;
            const at = origin
              ? `${origin.prefix}.${rest}`
              : `turns[${turnIndex}].${rest}`;
            const fixture =
              typeof reference === "string"
                ? referencedFixture(reference)
                : null;
            const id = fixture === null ? undefined : ids.get(fixture);
            if (id === undefined)
              throw new FixtureError(
                origin?.file ?? shown,
                at,
                "must be demo-<activity id> naming an activity in the dataset",
              );
            return { ...call, arguments: { ...call.arguments, garminId: id } };
          }),
        };
      }),
    })),
  };
}

export function checkTurns(
  turns: ChatScript["turns"],
  shown: string,
  prefix: string,
  seen = new Set<string>(),
) {
  turns.forEach((turn, index) => {
    const at = fieldPath(prefix, `turns[${index}]`).replace(
      /^\.|\.(?=\[)/g,
      "",
    );
    if (seen.has(turn.id))
      throw new FixtureError(shown, `${at}.id`, "duplicate turn id");
    seen.add(turn.id);
    if (turn.match.regex !== undefined)
      try {
        new RegExp(turn.match.regex, "i");
      } catch {
        throw new FixtureError(
          shown,
          `${at}.match.regex`,
          "is not a valid regular expression",
        );
      }
  });
}

export function loadChatScript(
  repositoryRoot: string,
  name: string,
): ChatScript {
  if (!slug.safeParse(name).success)
    throw new FixtureError("--script", "", `"${name}" is not a script slug`);
  const shown = `demo-fixtures/chat/${name}.json`;
  const script = parseFile(
    chatScriptSchema,
    join(repositoryRoot, shown),
    shown,
  );
  if (script.name !== name)
    throw new FixtureError(shown, "name", `must equal the file name "${name}"`);
  checkTurns(script.turns, shown, "");
  return script;
}
