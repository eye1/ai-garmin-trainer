// Reads one fixture or overlay JSON file with the shared safety rules: regular
// file, no link, size cap, duplicate-key scan, the sanitization denylist, then
// the zod schema. Each refusal names the file and the field.
import { lstatSync, readFileSync } from "node:fs";
import { z } from "zod";
import { FixtureError } from "./fixture_error";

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

export function readJson(path: string, shown: string): unknown {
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

/** The first schema issue as a `FixtureError` naming `shown` and the field path. */
function schemaRefusal(error: z.ZodError, shown: string, prefix: string) {
  const issue = error.issues[0]!;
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
  return new FixtureError(
    shown,
    [prefix, field].filter(Boolean).join(field.startsWith("[") ? "" : "."),
    message,
  );
}

/**
 * Checks an already parsed value: the denylist first, so a forbidden name is
 * reported as such, then the schema. `prefix` is the value's field path inside
 * `shown` (an overlay section, say), so the refusal names the exact field.
 */
export function parseValue<T extends z.ZodType>(
  schema: T,
  value: unknown,
  shown: string,
  prefix = "",
): z.infer<T> {
  const forbidden = deniedPath(value, "");
  if (forbidden)
    throw new FixtureError(
      shown,
      [prefix, forbidden]
        .filter(Boolean)
        .join(forbidden.startsWith("[") ? "" : "."),
      "field is on the sanitization denylist (device/account identifiers, raw payloads, FIT, tokens); remove it",
    );
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw schemaRefusal(parsed.error, shown, prefix);
}

/** Parsed JSON of one regular, size-capped file with no repeated key. */
export function readValidJson(path: string, shown: string): unknown {
  const value = readJson(path, shown);
  const duplicate = duplicateKey(readFileSync(path, "utf8"));
  if (duplicate)
    throw new FixtureError(
      shown,
      duplicate,
      "duplicate key; each key may appear once per object",
    );
  return value;
}

export function parseFile<T extends z.ZodType>(
  schema: T,
  path: string,
  shown: string,
): z.infer<T> {
  return parseValue(schema, readValidJson(path, shown), shown);
}
