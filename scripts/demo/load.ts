// Reads a demo dataset folder and validates every file. Each refusal names the
// file and the field, so an agent can fix the exact line it edited.
import { lstatSync, readdirSync, readFileSync } from "node:fs";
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
import { garminIds, referencedFixture } from "./ids";
import {
  expandWeeklySeries,
  unknownPlaceholder,
  weeklySeriesSchema,
} from "./weekly_series";

/**
 * Field names that real-data fixtures must never carry (the sanitization
 * denylist in docs/demo-fixtures.md: device or account identifiers, raw
 * payloads, FIT files, tokens). Keys compare lowercased without `-`/`_`.
 */
const DENIED_KEYS = new Set([
  "deviceid",
  "devicename",
  "serialnumber",
  "serial",
  "unitid",
  "macaddress",
  "accountid",
  "userid",
  "ownerid",
  "email",
  "garminid",
  "raw",
  "rawpayload",
  "payload",
  "payloadjson",
  "fit",
  "fitfile",
  "fitpath",
  "password",
  "secret",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "apikey",
  "authorization",
]);
const denied = (key: string) =>
  DENIED_KEYS.has(key.toLowerCase().replace(/[-_]/g, ""));

export class FixtureError extends Error {
  constructor(
    readonly file: string,
    readonly field: string,
    message: string,
  ) {
    super(`${file}${field ? ` → ${field}` : ""}: ${message}`);
  }
}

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
};

function readJson(path: string, shown: string): unknown {
  let info;
  try {
    info = lstatSync(path);
  } catch {
    throw new FixtureError(shown, "", "file does not exist");
  }
  if (!info.isFile() || info.isSymbolicLink())
    throw new FixtureError(shown, "", "must be a regular file, not a link");
  if (info.size > 4 * 1024 * 1024)
    throw new FixtureError(shown, "", "is larger than 4 MiB; thin the data");
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new FixtureError(
      shown,
      "",
      `is not valid JSON (${(error as Error).message})`,
    );
  }
}

function duplicateKey(raw: string): string | null {
  // Token-level scan: report the first key repeated inside the same object.
  const stack: Set<string>[] = [];
  let index = 0;
  const string = () => {
    let end = index + 1;
    while (raw[end] !== '"') end += raw[end] === "\\" ? 2 : 1;
    const value = raw.slice(index + 1, end);
    index = end + 1;
    return value;
  };
  while (index < raw.length) {
    const ch = raw[index]!;
    if (ch === "{") stack.push(new Set());
    else if (ch === "}") stack.pop();
    else if (ch === '"') {
      const value = string();
      let next = index;
      while (/\s/.test(raw[next] ?? "")) next += 1;
      if (raw[next] === ":" && stack.length) {
        const keys = stack[stack.length - 1]!;
        if (keys.has(value)) return value;
        keys.add(value);
      }
      continue;
    }
    index += 1;
  }
  return null;
}

/**
 * First forbidden field path, or null. `garminId` is a tool-argument name in
 * chat scripts: there it is allowed, but only with a synthetic `demo-` value.
 */
function deniedPath(
  value: unknown,
  path: string,
  scriptArguments = false,
): string | null {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const hit = deniedPath(item, `${path}[${index}]`, scriptArguments);
      if (hit) return hit;
    }
  } else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      const here = `${path ? `${path}.` : ""}${key}`;
      const syntheticId =
        scriptArguments &&
        key === "garminId" &&
        typeof item === "string" &&
        item.startsWith("demo-");
      if (denied(key) && !syntheticId) return here;
      const hit = deniedPath(
        item,
        here,
        scriptArguments || key === "arguments",
      );
      if (hit) return hit;
    }
  return null;
}

export function parseFile<T extends z.ZodType>(
  schema: T,
  path: string,
  shown: string,
): z.infer<T> {
  const value = readJson(path, shown);
  const duplicate = duplicateKey(readFileSync(path, "utf8"));
  if (duplicate)
    throw new FixtureError(
      shown,
      duplicate,
      "duplicate key; each key may appear once per object",
    );
  // Denylist runs before the schema so a forbidden name is reported as such.
  const forbidden = deniedPath(value, "");
  if (forbidden)
    throw new FixtureError(
      shown,
      forbidden,
      "field is on the sanitization denylist (device/account identifiers, raw payloads, FIT, tokens); remove it",
    );
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  const field = issue.path
    .map((part) =>
      typeof part === "number" ? `[${part}]` : `.${String(part)}`,
    )
    .join("")
    .replace(/^\./, "");
  const message =
    issue.code === "unrecognized_keys"
      ? `unknown key ${issue.keys.map((key) => `"${key}"`).join(", ")}`
      : issue.message;
  throw new FixtureError(shown, field, message);
}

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

/** Weekly records expanded from the optional compact `weekly-series.json`. */
function generatedWeeks(
  root: string,
  file: string,
  dataset: Dataset,
  weeklyPlan: z.ZodType<WeeklyPlanFixture>,
  files: string[],
): WeeklyPlanFixture[] {
  const path = join(root, "weekly-series.json");
  try {
    lstatSync(path);
  } catch {
    return [];
  }
  files.push(file);
  const series = parseFile(weeklySeriesSchema, path, file);
  if (dataset.dates !== "relative")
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
  return expandWeeklySeries(series, dataset.anchor!).map((record, index) => {
    const parsed = weeklyPlan.safeParse(record);
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0]!;
    throw new FixtureError(
      file,
      `generated week ${series.weeks.from + index}: ${issue.path.join(".")}`,
      issue.message,
    );
  });
}

export function loadDataset(
  repositoryRoot: string,
  name: string,
  anchorOverride?: string,
): LoadedDataset {
  if (!slug.safeParse(name).success)
    throw new FixtureError("--dataset", "", `"${name}" is not a dataset slug`);
  const root = join(repositoryRoot, "demo-fixtures", "datasets", name);
  const shown = (...parts: string[]) =>
    relative(repositoryRoot, join(root, ...parts));
  try {
    lstatSync(root);
  } catch {
    throw new FixtureError(
      `demo-fixtures/datasets/${name}`,
      "",
      "dataset folder does not exist",
    );
  }
  // The dataset file fixes the date mode and anchor before any date resolves.
  const head = z
    .looseObject({
      dates: z.enum(["absolute", "relative"]),
      anchor: z.string().optional(),
    })
    .safeParse(readJson(join(root, "dataset.json"), shown("dataset.json")));
  if (!head.success)
    throw new FixtureError(
      shown("dataset.json"),
      "dates",
      'must be "absolute" or "relative"',
    );
  if (anchorOverride !== undefined) {
    if (head.data.dates !== "relative")
      throw new FixtureError(
        "--anchor",
        "",
        "only a relative dataset takes an anchor override",
      );
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(anchorOverride) ||
      new Date(`${anchorOverride}T12:00:00Z`).toISOString().slice(0, 10) !==
        anchorOverride
    )
      throw new FixtureError(
        "--anchor",
        "",
        "must be a real ISO date (YYYY-MM-DD)",
      );
    head.data.anchor = anchorOverride;
  }
  // A relative dataset follows the build day unless it or --anchor pins one,
  // so "this week" always looks current; the resolved anchor is in provenance.
  if (head.data.dates === "relative" && !head.data.anchor)
    head.data.anchor = new Date().toISOString().slice(0, 10);
  if (head.data.dates === "absolute" && head.data.anchor)
    throw new FixtureError(
      shown("dataset.json"),
      "anchor",
      "an absolute dataset takes no anchor",
    );
  const schemas = createSchemas(
    head.data.dates,
    head.data.anchor ?? "1970-01-01",
  );
  const files: string[] = [];
  const read = <T extends z.ZodType>(schema: T, ...parts: string[]) => {
    files.push(shown(...parts));
    return parseFile(schema, join(root, ...parts), shown(...parts));
  };
  const each = <T extends z.ZodType>(dir: string, schema: T) =>
    folder(root, dir).map((file) => {
      checkSlugName(file, shown(dir, file));
      return { file, value: read(schema, dir, file) as z.infer<T> };
    });

  const dataset = read(schemas.dataset, "dataset.json");
  dataset.anchor = head.data.anchor;
  if (dataset.name !== name)
    throw new FixtureError(
      shown("dataset.json"),
      "name",
      `must equal the folder name "${name}"`,
    );
  const profile = read(schemas.profile, "profile.json");

  const streams = new Map<string, StreamFixture>();
  for (const { file, value } of each("streams", schemas.stream)) {
    const at = shown("streams", file);
    if (value.activity !== file.replace(/\.json$/, ""))
      throw new FixtureError(
        at,
        "activity",
        "must equal the file name (one stream file per activity)",
      );
    if (value.rows.length > STREAM_POINT_CAP)
      throw new FixtureError(
        at,
        "rows",
        `${value.rows.length} points exceed the cap of ${STREAM_POINT_CAP}; thin the stream`,
      );
    value.rows.forEach((row, index) => {
      if (row.length !== value.columns.length)
        throw new FixtureError(
          at,
          `rows[${index}]`,
          `has ${row.length} values for ${value.columns.length} columns`,
        );
    });
    if (new Set(value.columns).size !== value.columns.length)
      throw new FixtureError(at, "columns", "duplicate column");
    if (!value.columns.includes("elapsedSec"))
      throw new FixtureError(at, "columns", "must include elapsedSec");
    streams.set(value.activity, value);
  }
  const activities = each("activities", schemas.activity).map(
    ({ file, value }) => {
      if (value.id !== file.replace(/\.json$/, ""))
        throw new FixtureError(
          shown("activities", file),
          "id",
          "must equal the file name",
        );
      return { ...value, stream: streams.get(value.id) ?? null };
    },
  );
  for (const id of streams.keys())
    if (!activities.some((activity) => activity.id === id))
      throw new FixtureError(
        shown("streams", `${id}.json`),
        "activity",
        `dangling reference: no activities/${id}.json`,
      );

  const healthDays = each("health", schemas.healthDay).map(
    ({ file, value }) => {
      if (
        value.day !== file.replace(/\.json$/, "") &&
        dataset.dates === "absolute"
      )
        throw new FixtureError(
          shown("health", file),
          "day",
          "must equal the file name date",
        );
      return value;
    },
  );
  const seenDays = new Set<string>();
  for (const day of healthDays) {
    if (seenDays.has(day.day))
      throw new FixtureError(
        shown("health"),
        "day",
        `two files resolve to ${day.day}`,
      );
    seenDays.add(day.day);
  }
  const conversations = each("conversations", schemas.conversation).map(
    ({ file, value }) => {
      if (value.id !== file.replace(/\.json$/, ""))
        throw new FixtureError(
          shown("conversations", file),
          "id",
          "must equal the file name",
        );
      return value;
    },
  );
  const memories = each("memory", schemas.memory).map(({ file, value }) => {
    if (value.id !== file.replace(/\.json$/, ""))
      throw new FixtureError(
        shown("memory", file),
        "id",
        "must equal the file name",
      );
    if (
      value.sourceConversation &&
      !conversations.some((c) => c.id === value.sourceConversation)
    )
      throw new FixtureError(
        shown("memory", file),
        "sourceConversation",
        `dangling reference: no conversations/${value.sourceConversation}.json`,
      );
    return value;
  });
  const weeklyPlans = each("weekly", schemas.weeklyPlan).map(
    ({ value }) => value,
  );
  const weeks = new Set<string>();
  for (const plan of weeklyPlans) {
    if (weeks.has(plan.week))
      throw new FixtureError(
        shown("weekly"),
        "week",
        `two files resolve to week ${plan.week}`,
      );
    weeks.add(plan.week);
  }
  const generated = generatedWeeks(
    root,
    shown("weekly-series.json"),
    dataset,
    schemas.weeklyPlan,
    files,
  ).filter((plan) => !weeks.has(plan.week)); // An authored week wins.
  const optional = <T extends z.ZodType>(
    schema: T,
    file: string,
  ): z.infer<T> | null => {
    try {
      lstatSync(join(root, file));
    } catch {
      return null;
    }
    return read(schema, file);
  };
  return {
    root,
    folder: relative(repositoryRoot, root),
    dataset,
    profile,
    activities,
    healthDays,
    generalPlan: optional(schemas.generalPlan, "general-plan.json"),
    weeklyPlans: [...weeklyPlans, ...generated].sort((a, b) =>
      a.week.localeCompare(b.week),
    ),
    conversations,
    memories,
    summary: optional(schemas.summary, "summary.json"),
    files,
  };
}

/**
 * A copy of the script whose symbolic `garminId` arguments (`demo-<fixture id>`)
 * are replaced by the dataset's numeric ids. Scripts never hold numeric ids: a
 * hard-coded or unknown reference refuses, naming the script field.
 */
export function resolveScriptReferences(
  script: ChatScript,
  shown: string,
  fixtureIds: readonly string[],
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
            const at = `turns[${turnIndex}].steps[${stepIndex}].toolCalls[${callIndex}].arguments.garminId`;
            const fixture =
              typeof reference === "string"
                ? referencedFixture(reference)
                : null;
            const id = fixture === null ? undefined : ids.get(fixture);
            if (id === undefined)
              throw new FixtureError(
                shown,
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
  const ids = new Set<string>();
  script.turns.forEach((turn, index) => {
    if (ids.has(turn.id))
      throw new FixtureError(shown, `turns[${index}].id`, "duplicate turn id");
    ids.add(turn.id);
    if (turn.match.regex !== undefined)
      try {
        new RegExp(turn.match.regex, "i");
      } catch {
        throw new FixtureError(
          shown,
          `turns[${index}].match.regex`,
          "is not a valid regular expression",
        );
      }
  });
  return script;
}
