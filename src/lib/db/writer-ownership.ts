import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { realLocalPath } from "./local-path";
import {
  LocalFailure,
  localException,
  noteLocalFailure,
} from "../diagnostics/local-failure";

// A cooperative admission lease, not a SQLite transaction or a multi-user lock.
// Never steal a stale lease: PID reuse and delayed writers make that unsafe.
const registryKey = Symbol.for("ai-garmin-trainer.database-writers.v1");

function processLeases(): Map<string, string> {
  // Next chunks, development reloads and isolated module reloads share one
  // process owner, not one listener/lease per module evaluation.
  const shared = globalThis as typeof globalThis & {
    [registryKey]?: Map<string, string>;
  };
  if (!shared[registryKey]) {
    const registry = new Map<string, string>();
    shared[registryKey] = registry;
    process.once("exit", releaseDatabaseWritersForProcessExit);
  }
  return shared[registryKey];
}

function removeOwnedLease(path: string, identity: string): void {
  if (existsSync(path) && readFileSync(path, "utf8") === identity)
    unlinkSync(path);
}

/** Only at process exit or synchronously immediately before killing our own group.
 * Never use this to switch a live database or to recover another/stale owner.
 * Exact identities stay authoritative; replacement/foreign leases are preserved.
 */
export function releaseDatabaseWritersForProcessExit(): void {
  const leases = processLeases();
  for (const [path, identity] of leases) removeOwnedLease(path, identity);
  leases.clear();
}

function exclusiveProbe(database: string): void {
  // libuv UV_FS_O_EXLOCK (include/uv/win.h) opens with a zero Windows share
  // mode. Reading only; never truncates, creates or locks beyond this instant.
  const EXCLUSIVE = 0x10000000;
  let fd: number;
  try {
    fd = openSync(database, constants.O_RDONLY | EXCLUSIVE);
  } catch (error) {
    const failure = new LocalFailure(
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
  const requested = resolve(databasePath);
  const exists = existsSync(requested);
  if (exists) {
    const stat = lstatSync(requested);
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error("Database must be a regular, unaliased local file.");
  }
  // Source mode retains conventional /var -> /private/var parent semantics;
  // canonicalizing the lease prevents alias-based concurrent writer admission
  // (Windows: case, 8.3, junction and subst spellings share one lease).
  // Desktop's stricter explicit-reference preflight remains independent.
  const database = exists
    ? realLocalPath(requested)
    : join(realLocalPath(dirname(requested)), basename(requested));
  const path = `${database}.trainer-writer`;
  const leases = processLeases();
  const prior = leases.get(path);
  if (prior && existsSync(path) && readFileSync(path, "utf8") === prior)
    return () => {};
  leases.delete(path);
  const identity = JSON.stringify({
    version: 1,
    pid: process.pid,
    id: randomUUID(),
  });
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (error) {
    const code = localException(error).code;
    const failure = new LocalFailure(
      "database_writer_lease_failed",
      code === "EEXIST"
        ? "Database writer lease already exists. Quit the other app; never remove a live lease."
        : `Could not create the database writer lease (${code ?? "unknown OS code"}).`,
      error,
    );
    noteLocalFailure("Acquire database writer lease", failure);
    throw failure;
  }
  try {
    writeFileSync(fd, identity);
  } finally {
    closeSync(fd);
  }
  const release = () => {
    removeOwnedLease(path, identity);
    if (leases.get(path) === identity) leases.delete(path);
  };
  try {
    // Windows has no lsof: an exclusive no-sharing probe open fails while any
    // other process holds the database open (SQLite always shares handles),
    // and never modifies or locks the file beyond this instant.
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
        const failure = new LocalFailure(
          "database_writer_probe_failed",
          rule,
          result.error,
        );
        noteLocalFailure("Verify database writer ownership", failure);
        throw failure;
      }
    }
    leases.set(path, identity);
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
