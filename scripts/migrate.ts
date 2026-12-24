import { closeSync, existsSync, openSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import Database from "better-sqlite3";
import {
  currentSchemaVersion,
  databaseHasUserData,
  LATEST_SCHEMA_VERSION,
  migrateDatabase,
  runIntegrityCheck,
  type MigrationResult,
} from "../src/lib/db/migrations";
import { backUpAndMigrate } from "../src/lib/db/schema-upgrade";
import { acquireDatabaseWriter } from "../src/lib/db/writer-ownership";

async function main() {
  const target = process.env.DATABASE_PATH;
  if (
    !target ||
    !isAbsolute(target) ||
    resolve(target) !== target ||
    (existsSync(target)
      ? realpathSync(target) !== target
      : realpathSync(dirname(target)) !== dirname(target))
  )
    throw new Error(
      "Select an explicit canonical DATABASE_PATH after approving the target and recovery plan.",
    );
  const existed = existsSync(target);
  if (
    !existed &&
    ["-wal", "-shm", "-journal"].some((suffix) => existsSync(target + suffix))
  )
    throw new Error(
      "Fresh target has sidecars; preserve and reconcile before initialization.",
    );
  const release = acquireDatabaseWriter(target);
  let db: Database.Database | undefined;
  let backupPath: string | null = null;
  try {
    if (!existed) closeSync(openSync(target, "wx", 0o600));
    db = new Database(target, { fileMustExist: true });
    const before = currentSchemaVersion(db);
    if (runIntegrityCheck(db) !== "ok")
      throw new Error(
        "Pre-upgrade integrity check failed; no migration applied.",
      );
    let result: MigrationResult;
    if (
      existed &&
      (before < LATEST_SCHEMA_VERSION || databaseHasUserData(db))
    ) {
      if (process.platform === "win32")
        throw new Error("Windows source-CLI migration is not supported.");
      const upgraded = await backUpAndMigrate(
        db,
        target,
        `trainer-schema-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`,
      );
      backupPath = upgraded.backupPath;
      result = upgraded;
    } else result = migrateDatabase(db);
    console.log(
      JSON.stringify({
        ok: true,
        schemaVersionBefore: before,
        schemaVersionAfter: result.toVersion,
        latestSchemaVersion: LATEST_SCHEMA_VERSION,
        applied: result.applied,
        backupPath,
        integrity: result.integrity,
        rollback:
          "Backup is pre-upgrade recovery data, not automatic restore authority. Preserve newer writes; use a compatible forward fix or separately reconciled restore.",
      }),
    );
  } finally {
    db?.close();
    release();
  }
}
main().catch(() => {
  console.error(
    "Migration failed. Preserve the target and any backup/partial output; reconcile ownership and failure before retrying.",
  );
  process.exitCode = 1;
});
