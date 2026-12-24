import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { noteLocalFailure } from "../diagnostics/local-failure";
import {
  assertAdoptableDatabase,
  assertDatabaseFile,
  assertDesktopStructure,
  classifySchema,
} from "./desktop-preflight";
import { isCanonicalLocalPath } from "./local-path";
import {
  currentSchemaVersion,
  LATEST_SCHEMA_VERSION,
  migrateDatabase,
  runIntegrityCheck,
  type MigrationResult,
} from "./migrations";
import {
  acquireDatabaseWriter,
  DatabaseInUseFailure,
} from "./writer-ownership";

export const SCHEMA_UPGRADE_METADATA_KEY = "schema_upgrade";

export type DatabaseRefusalCode =
  | "upgrade-in-use"
  | "upgrade-backup"
  | "upgrade-backup-folder"
  | "upgrade-failed"
  | "database-newer"
  | "database-damaged"
  | "database-unsupported";

export class DatabaseRefusal extends Error {
  constructor(
    readonly refusal: DatabaseRefusalCode,
    cause?: unknown,
  ) {
    super(refusal, { cause });
  }
}

type UpgradeStep =
  "backup-progress" | "backup-copied" | "migration" | "before-commit";
export type UpgradeObserver = (
  step: UpgradeStep,
  at: { db: Database.Database; backup: string },
) => void;

export function backupDirectory(databasePath: string): string {
  return join(dirname(databasePath), "backups");
}

function prepareBackupDirectory(databasePath: string): string {
  const folder = backupDirectory(databasePath);
  try {
    mkdirSync(folder, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = lstatSync(folder);
  if (
    !stat.isDirectory() ||
    !isCanonicalLocalPath(folder) ||
    (process.platform !== "win32" &&
      (stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0))
  )
    throw new DatabaseRefusal("upgrade-backup-folder");
  return folder;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

function partialName(databasePath: string): string {
  return `.${basename(databasePath)}.upgrade-${randomUUID()}.partial`;
}

function removeAbandonedPartials(folder: string, databasePath: string): void {
  const prefix = `.${basename(databasePath)}.upgrade-`;
  const rest = new RegExp(`^${UUID}\\.partial(-journal|-wal|-shm)?$`);
  for (const name of readdirSync(folder)) {
    if (!name.startsWith(prefix) || !rest.test(name.slice(prefix.length)))
      continue;
    const path = join(folder, name);
    if (lstatSync(path).isFile()) rmSync(path);
  }
}

function sync(path: string, flags: string): void {
  const fd = openSync(path, flags);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

async function writeVerifiedBackup(
  db: Database.Database,
  databasePath: string,
  name: string,
  observe: UpgradeObserver,
): Promise<string> {
  const folder = prepareBackupDirectory(databasePath);
  removeAbandonedPartials(folder, databasePath);
  const target = join(folder, name);
  if (lstatSync(target, { throwIfNoEntry: false })?.isFile() === false)
    throw new Error("Backup name is taken by something that is not a file.");
  const version = currentSchemaVersion(db);
  const partial = join(folder, partialName(databasePath));
  try {
    closeSync(openSync(partial, "wx", 0o600));
    await db.backup(partial, {
      progress: () => {
        observe("backup-progress", { db, backup: partial });
        return 100;
      },
    });
    observe("backup-copied", { db, backup: partial });
    const copy = new Database(partial, { fileMustExist: true });
    try {
      copy.pragma("journal_mode = DELETE");
      if (
        runIntegrityCheck(copy) !== "ok" ||
        currentSchemaVersion(copy) !== version ||
        copy.prepare("pragma foreign_key_check").all().length
      )
        throw new Error(
          "Recovery backup verification failed; no migration applied.",
        );
    } finally {
      copy.close();
    }
    sync(partial, "r+");
    renameSync(partial, target);
    if (process.platform !== "win32") sync(folder, "r");
    return target;
  } finally {
    for (const suffix of ["", "-journal", "-wal", "-shm"])
      rmSync(partial + suffix, { force: true });
  }
}

export async function backUpAndMigrate(
  db: Database.Database,
  databasePath: string,
  backupName: string,
  observe: UpgradeObserver = () => {},
): Promise<MigrationResult & { backupPath: string }> {
  const from = currentSchemaVersion(db);
  let backupPath: string;
  try {
    backupPath = await writeVerifiedBackup(
      db,
      databasePath,
      backupName,
      observe,
    );
  } catch (error) {
    if (error instanceof DatabaseRefusal) throw error;
    throw new DatabaseRefusal("upgrade-backup", error);
  }
  const at = { db, backup: backupPath };
  try {
    const result = migrateDatabase(db, {
      onMigration: () => observe("migration", at),
      beforeCommit: () => {
        if (db.prepare("pragma foreign_key_check").all().length)
          throw new Error("SQLite foreign key check failed.");
        assertDesktopStructure(db);
        if (from < LATEST_SCHEMA_VERSION) recordUpgrade(db, from, backupPath);
        observe("before-commit", at);
      },
    });
    return { ...result, backupPath };
  } catch (error) {
    throw new DatabaseRefusal("upgrade-failed", error);
  }
}

function recordUpgrade(
  db: Database.Database,
  from: number,
  backupPath: string,
): void {
  const now = Date.now();
  db.prepare(
    `insert into app_metadata (key, value, updated_at) values (?, ?, ?)
     on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`,
  ).run(
    SCHEMA_UPGRADE_METADATA_KEY,
    JSON.stringify({
      from,
      to: LATEST_SCHEMA_VERSION,
      at: new Date(now).toISOString(),
      backup: basename(backupPath),
    }),
    now,
  );
}

function awaitsUpgrade(databasePath: string): boolean {
  try {
    return assertAdoptableDatabase(databasePath).upgrade;
  } catch (error) {
    noteLocalFailure("Check the schema behind a writer lock failure", error);
    return false;
  }
}

function refusalFor(error: unknown): unknown {
  const code = (error as { code?: unknown })?.code;
  if (typeof code !== "string") return error;
  if (code === "SQLITE_NOTADB" || code.startsWith("SQLITE_CORRUPT"))
    return new DatabaseRefusal("database-damaged", error);
  if (code.startsWith("SQLITE_BUSY") || code.startsWith("SQLITE_LOCKED"))
    return new DatabaseRefusal("upgrade-in-use", error);
  return error;
}

export async function upgradeDesktopDatabase(
  databasePath: string,
  hooks: {
    upgrading?: () => void;
    upgraded?: () => void;
    observe?: UpgradeObserver;
  } = {},
): Promise<void> {
  assertDatabaseFile(databasePath);
  try {
    acquireDatabaseWriter(databasePath);
  } catch (error) {
    if (error instanceof DatabaseInUseFailure)
      throw new DatabaseRefusal("upgrade-in-use", error);
    if (awaitsUpgrade(databasePath))
      throw new DatabaseRefusal("upgrade-backup", error);
    throw error;
  }
  let db: Database.Database | undefined;
  try {
    db = new Database(databasePath, { fileMustExist: true });
    const schema = classifySchema(db);
    if (schema.state === "newer") throw new DatabaseRefusal("database-newer");
    if (schema.state === "unsupported")
      throw new DatabaseRefusal("database-unsupported");
    if (schema.state === "current") return;
    hooks.upgrading?.();
    if (
      runIntegrityCheck(db) !== "ok" ||
      db.prepare("pragma foreign_key_check").all().length
    )
      throw new DatabaseRefusal("database-damaged");
    await backUpAndMigrate(
      db,
      databasePath,
      `${basename(databasePath)}.schema-${schema.version}-to-${LATEST_SCHEMA_VERSION}.backup.sqlite`,
      hooks.observe,
    );
    hooks.upgraded?.();
  } catch (error) {
    throw refusalFor(error);
  } finally {
    db?.close();
  }
}
