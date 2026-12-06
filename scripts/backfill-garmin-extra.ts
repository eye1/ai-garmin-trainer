import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { acquireDatabaseWriter } from "../src/lib/db/writer-ownership";
import {
  currentSchemaVersion,
  LATEST_SCHEMA_VERSION,
  runIntegrityCheck,
} from "../src/lib/db/migrations";
import { createExtraBackfillStore } from "../src/lib/db/extra-data-repository";
import {
  createBackfillControl,
  createExtraBackfill,
} from "../src/lib/garmin/extra-backfill";
import { createOfficialReader } from "../src/lib/garmin/official-reader";
import { runSnowBackfill } from "../src/lib/garmin/snow-backfill";

const LIMITS = {
  maxRequests: { default: 150, max: 1000 },
  maxSeconds: { default: 600, max: 3600 },
  intervalMs: 1000,
};

function argument(args: string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}
function bounded(name: keyof typeof LIMITS, raw: string | undefined) {
  const limit = LIMITS[name] as { default: number; max: number };
  if (raw === undefined) return limit.default;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > limit.max)
    throw new Error(`--${name} must be an integer from 1 to ${limit.max}.`);
  return value;
}

async function readKey(): Promise<string> {
  if (process.stdin.isTTY)
    throw new Error(
      "Pipe the Personal API key on stdin; it is never accepted from argv or the environment.",
    );
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 4096) throw new Error("Key input is too large.");
  }
  return input;
}

async function executeBackfill(
  args: string[],
  target: string | undefined,
  keyInput: () => Promise<string>,
) {
  const snowOnly = args.includes("--snow-only");
  if (
    !target ||
    !isAbsolute(target) ||
    !existsSync(target) ||
    realpathSync(target) !== target
  )
    throw new Error(
      "Select an explicit canonical existing DATABASE_PATH after approving the target and recovery plan.",
    );
  const stat = lstatSync(target);
  if (!stat.isFile() || stat.nlink !== 1)
    throw new Error("Database must be a regular, unaliased local file.");
  const startDate = argument(args, "from");
  const endDate = argument(args, "to");
  if (!startDate || !endDate)
    throw new Error("Explicit --from YYYY-MM-DD and --to YYYY-MM-DD required.");
  const maxRequests = bounded("maxRequests", argument(args, "max-requests"));
  const maxMs = bounded("maxSeconds", argument(args, "max-seconds")) * 1000;
  const input = await keyInput();
  if (input.length > 4096) throw new Error("Key input is too large.");
  const key = input.trim();
  if (!key || /\s/.test(key)) throw new Error("Key input is empty or invalid.");
  const release = acquireDatabaseWriter(target);
  let db: Database.Database | undefined;
  let cancelled = false;
  const onSignal = () => {
    cancelled = true;
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    db = new Database(target, { fileMustExist: true });
    const schemaVersion = currentSchemaVersion(db);
    if (
      schemaVersion !== LATEST_SCHEMA_VERSION ||
      runIntegrityCheck(db) !== "ok"
    )
      throw new Error(
        "Explicit schema migration and integrity verification required before semantic backfill.",
      );
    const store = createExtraBackfillStore(
      db,
      snowOnly ? "garmin_snow_split_backfill" : "garmin_extra_backfill",
    );
    const control = createBackfillControl({
      maxRequests,
      maxMs,
      intervalMs: LIMITS.intervalMs,
      clock: () => Date.now(),
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      cancelled: () => cancelled,
    });
    const reader = createOfficialReader({
      control,
      apiKey: () => key,
      fetch,
      archive: () => undefined,
    });
    const operationInput = {
      startDate,
      endDate,
      target: createHash("sha256")
        .update(snowOnly ? `${target}|${stat.dev}|${stat.ino}` : target)
        .digest("hex")
        .slice(0, 32),
      schemaVersion,
      cancelled: () => cancelled,
    };
    const result = snowOnly
      ? await runSnowBackfill({ ...operationInput, store, reader })
      : await createExtraBackfill({ store, reader }).run(operationInput);
    const integrity = runIntegrityCheck(db);
    const foreignKeys = db.prepare("pragma foreign_key_check").all().length;
    return {
      status: result.status === "completed" ? 0 : 1,
      output: {
        ok: result.status === "completed" && integrity === "ok" && !foreignKeys,
        ...result,
        requests: {
          total: control.requests(),
          byEndpoint: reader.requestStats().byEndpoint,
        },
        coverage: store.coverageCounts(startDate, endDate),
        integrity,
        foreignKeys: foreignKeys ? "violations" : "ok",
        redaction:
          "Counts and closed reasons only: no key, IDs, measurements, payloads or paths.",
      },
    };
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    db?.close();
    release();
  }
}

export async function runBackfill(
  args: string[],
  target: string | undefined,
  keyInput: () => Promise<string>,
) {
  try {
    return await executeBackfill(args, target, keyInput);
  } catch (error) {
    return {
      status: 1,
      output: {
        ok: false,
        error: error instanceof Error ? error.message.slice(0, 300) : "failed",
        next: "Preserve the target and any backup; inspect before any separately authorized retry.",
      },
    };
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log(
      "Explicit stopped-target maintenance: DATABASE_PATH=<canonical existing file> npm run backfill:garmin-extra -- --from YYYY-MM-DD --to YYYY-MM-DD [--snow-only] [--max-requests 150] [--max-seconds 600]. Key via private stdin only. --snow-only writes individual splits/coverage and a separate selection-bound checkpoint; never other extra groups or normal Sync state. Every invocation needs scoped authority, verified backup and full-selection rehearsal before primary writes.",
    );
    return;
  }
  const result = await runBackfill(args, process.env.DATABASE_PATH, readKey);
  const output = JSON.stringify(result.output);
  if ("error" in result.output) console.error(output);
  else console.log(output);
  process.exitCode = result.status;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(
      JSON.stringify({
        ok: false,
        error: error instanceof Error ? error.message.slice(0, 300) : "failed",
        next: "Preserve the target and any backup; inspect before any separately authorized retry.",
      }),
    );
    process.exitCode = 1;
  });
}
