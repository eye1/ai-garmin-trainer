import Database from "better-sqlite3";
import { spawnSync } from "node:child_process";
import { closeSync, constants, existsSync, lstatSync, openSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { realLocalPath } from "./local-path";
import {
  LocalFailure,
  localException,
  noteLocalFailure,
} from "../diagnostics/local-failure";

const registryKey = Symbol.for("ai-garmin-trainer.database-writers.v2");
const LOCK_SUFFIX = ".trainer-lock";
const LOCK_WAIT_MS = 1000;

function processLocks(): Map<string, Database.Database> {
  const shared = globalThis as typeof globalThis & {
    [registryKey]?: Map<string, Database.Database>;
  };
  if (!shared[registryKey]) {
    const registry = new Map<string, Database.Database>();
    shared[registryKey] = registry;
    process.once("exit", releaseDatabaseWritersForProcessExit);
  }
  return shared[registryKey];
}

function canonicalDatabase(databasePath: string): string {
  const requested = resolve(databasePath);
  if (!existsSync(requested))
    return join(realLocalPath(dirname(requested)), basename(requested));
  const stat = lstatSync(requested);
  if (!stat.isFile() || stat.nlink !== 1)
    throw new Error("Database must be a regular, unaliased local file.");
  return realLocalPath(requested);
}

export class DatabaseInUseFailure extends LocalFailure {}

function writerFailure(
  rule: string,
  error?: unknown,
  Failure = LocalFailure,
): LocalFailure {
  const failure = new Failure("database_writer_lock_failed", rule, error);
  noteLocalFailure("Acquire database writer lock", failure);
  return failure;
}

function holdLock(path: string): Database.Database {
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if (localException(error).code !== "EEXIST")
      throw writerFailure(
        `Could not create the database writer lock file (${localException(error).code ?? "unknown OS code"}).`,
        error,
      );
  }
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1)
    throw writerFailure(
      "The database writer lock file must be a regular, unaliased local file.",
    );
  let lock: Database.Database | undefined;
  try {
    lock = new Database(path, { fileMustExist: true, timeout: LOCK_WAIT_MS });
    lock.pragma("journal_mode = OFF");
    lock.pragma("locking_mode = EXCLUSIVE");
    lock.exec("begin exclusive");
    return lock;
  } catch (error) {
    lock?.close();
    const busy = ["SQLITE_BUSY", "SQLITE_LOCKED"].includes(
      localException(error).code ?? "",
    );
    throw writerFailure(
      busy
        ? "Another Outbeat window or database tool is using this database. Quit it, then reopen."
        : `Could not take the database writer lock (${localException(error).code ?? "unknown error"}).`,
      error,
      busy ? DatabaseInUseFailure : LocalFailure,
    );
  }
}

export function releaseDatabaseWritersForProcessExit(): void {
  const locks = processLocks();
  for (const lock of locks.values()) lock.close();
  locks.clear();
}

export function ownsDatabaseWriter(databasePath: string): boolean {
  return processLocks().has(canonicalDatabase(databasePath) + LOCK_SUFFIX);
}

function exclusiveProbe(database: string): void {
  const EXCLUSIVE = 0x10000000;
  let fd: number;
  try {
    fd = openSync(database, constants.O_RDONLY | EXCLUSIVE);
  } catch (error) {
    const Failure =
      localException(error).code === "EBUSY"
        ? DatabaseInUseFailure
        : LocalFailure;
    const failure = new Failure(
      "database_writer_probe_failed",
      `Exclusive database open failed (${localException(error).code ?? "unknown OS code"}). Quit its owner before retrying.`,
      error,
    );
    noteLocalFailure("Verify exclusive database access", failure);
    throw failure;
  }
  closeSync(fd);
}

export function acquireDatabaseWriter(databasePath: string): () => void {
  const database = canonicalDatabase(databasePath);
  const path = database + LOCK_SUFFIX;
  const locks = processLocks();
  if (locks.has(path)) return () => {};
  const lock = holdLock(path);
  locks.set(path, lock);
  const release = () => {
    if (locks.get(path) !== lock) return;
    locks.delete(path);
    lock.close();
  };
  try {
    if (process.platform === "win32" && existsSync(database))
      exclusiveProbe(database);
    if (process.platform === "darwin" && existsSync(database)) {
      const result = spawnSync("/usr/sbin/lsof", ["-t", "--", database], {
        encoding: "utf8",
        timeout: 5000,
      });
      const rule = result.error
        ? "The local ownership check could not run."
        : ![0, 1].includes(result.status ?? -1)
          ? `The local ownership check did not succeed${result.status === null ? " (no exit status)" : ` (exit ${result.status})`}.`
          : result.stdout
                .trim()
                .split(/\s+/)
                .some((pid) => pid && pid !== String(process.pid))
            ? "Database is open elsewhere. Quit its owner first."
            : undefined;
      if (rule) {
        const Failure = rule.startsWith("Database is open elsewhere")
          ? DatabaseInUseFailure
          : LocalFailure;
        const failure = new Failure(
          "database_writer_probe_failed",
          rule,
          result.error,
        );
        noteLocalFailure("Verify database writer ownership", failure);
        throw failure;
      }
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
