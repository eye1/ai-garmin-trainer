import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import Database from "better-sqlite3";
import {
  currentSchemaVersion,
  LATEST_SCHEMA_VERSION,
  migrateDatabase,
  runIntegrityCheck,
} from "../../src/lib/db/migrations";

export const DAY = 86_400_000;

export function migrateAtTime(db: Database.Database, time: number) {
  migrateDatabase(db);
  db.prepare(
    "update app_metadata set updated_at=? where key='schema_version'",
  ).run(time);
}

function inventory(db: Database.Database) {
  return db
    .prepare(
      "select type,name,tbl_name,sql from sqlite_master where name not like 'sqlite_%' order by type,name",
    )
    .all();
}

export function verifySchemaState(db: Database.Database, refusal: string) {
  const reference = new Database(":memory:");
  try {
    migrateDatabase(reference);
    if (
      currentSchemaVersion(db) !== LATEST_SCHEMA_VERSION ||
      runIntegrityCheck(db) !== "ok" ||
      (db.pragma("foreign_key_check") as unknown[]).length ||
      JSON.stringify(inventory(db)) !== JSON.stringify(inventory(reference))
    )
      throw new Error(refusal);
  } finally {
    reference.close();
  }
}

export function requirePrivateScratch(scratch: string, refusal: string) {
  const info = lstatSync(scratch);
  if (
    !isAbsolute(scratch) ||
    realpathSync(scratch) !== scratch ||
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o777) !== 0o700
  )
    throw new Error(refusal);
}

export function createPrivateDirectory(scratch: string, name: string) {
  const root = join(scratch, name);
  mkdirSync(root, { mode: 0o700 });
  return root;
}

export function publishPrivateFile(path: string, bytes: Uint8Array | string) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
}
