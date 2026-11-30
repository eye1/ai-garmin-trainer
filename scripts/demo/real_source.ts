// Read-only access to the operator's real Outbeat database for the demo import.
// The original is only ever opened read-only. A WAL-consistent online backup
// goes into owner-private scratch, and the original's files and logical counts
// are compared before and after: any difference fails the import.
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, createReadStream, existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  currentSchemaVersion,
  LATEST_SCHEMA_VERSION,
} from "../../src/lib/db/migrations";
import { requirePrivateScratch } from "../desktop/smoke_database";

type FileFingerprint =
  | { present: false }
  | {
      present: true;
      size: number;
      mtimeMs: number;
      inode: number;
      sha256: string;
    };

export type SourceFingerprint = {
  database: FileFingerprint;
  wal: FileFingerprint;
  /** Row counts read through a read-only connection. */
  counts: Record<string, number>;
};

const COUNTED_TABLES = [
  "activity",
  "activity_stream_point",
  "activity_lap",
  "daily_health",
] as const;

function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

async function fingerprintFile(path: string): Promise<FileFingerprint> {
  if (!existsSync(path)) return { present: false };
  const info = lstatSync(path);
  return {
    present: true,
    size: info.size,
    mtimeMs: info.mtimeMs,
    inode: info.ino,
    sha256: await hashFile(path),
  };
}

function requireRegularFile(path: string) {
  let info;
  try {
    info = lstatSync(path);
  } catch {
    throw new Error("The source database does not exist at the given path.");
  }
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error("The source must be a regular database file, not a link.");
}

/** Identity, bytes (hash) and logical row counts of the original, read-only. */
async function fingerprintSource(path: string): Promise<SourceFingerprint> {
  requireRegularFile(path);
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const counts: Record<string, number> = {};
    for (const table of COUNTED_TABLES)
      counts[table] = (
        db.prepare(`select count(*) as n from ${table}`).get() as { n: number }
      ).n;
    return {
      database: await fingerprintFile(path),
      wal: await fingerprintFile(`${path}-wal`),
      counts,
    };
  } finally {
    db.close();
  }
}

/** Throws when the original differs from an earlier fingerprint. */
export async function assertSourceUnchanged(
  path: string,
  before: SourceFingerprint,
) {
  const after = await fingerprintSource(path);
  if (JSON.stringify(before) !== JSON.stringify(after))
    throw new Error(
      "The original database changed during the import (is the app writing?). Close Outbeat and run the import again.",
    );
}

/** What a recorded "original unchanged" statement may say: no path, no hash. */
export function unchangedSummary(print: SourceFingerprint): string {
  const bytes = print.database.present ? print.database.size : 0;
  const counts = Object.entries(print.counts)
    .map(([table, n]) => `${table}=${n}`)
    .join(", ");
  return `identity, bytes (main ${bytes} B${print.wal.present ? " + WAL" : ""}) and logical counts (${counts}) identical before and after`;
}

export type RealBackup = {
  /** The private backup copy, opened read-only. Close it when done. */
  db: Database.Database;
  path: string;
  original: SourceFingerprint;
};

/**
 * Takes a verified online backup of `sourcePath` into `scratch`, proves the
 * original did not change while it was copied, and returns the copy read-only.
 */
export async function backupSource(
  sourcePath: string,
  scratch: string,
): Promise<RealBackup> {
  requirePrivateScratch(
    scratch,
    "Canonical owner-private scratch (absolute, real path, mode 0700) required.",
  );
  const before = await fingerprintSource(sourcePath);
  const path = join(scratch, `real-backup-${randomUUID()}.sqlite`);
  const original = new Database(sourcePath, {
    readonly: true,
    fileMustExist: true,
  });
  try {
    await original.backup(path);
  } finally {
    original.close();
  }
  chmodSync(path, 0o600);
  await assertSourceUnchanged(sourcePath, before);

  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const version = currentSchemaVersion(db);
    if (version !== LATEST_SCHEMA_VERSION)
      throw new Error(
        `The source schema version ${version} is not the current ${LATEST_SCHEMA_VERSION}; the importer maps the current schema only. Open the app once to migrate, then retry.`,
      );
    if (db.pragma("integrity_check", { simple: true }) !== "ok")
      throw new Error("The backup copy failed its integrity check.");
  } catch (error) {
    db.close();
    throw error;
  }
  return { db, path, original: before };
}
