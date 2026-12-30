import Database from "better-sqlite3";
import { currentSchemaVersion, migrateDatabase } from "@/lib/db/migrations";

type MigrationSql = { version: number; statements: readonly string[] };

let recorded: readonly MigrationSql[] | undefined;

export function migrationSql(): readonly MigrationSql[] {
  if (recorded) return recorded;
  const db = new Database(":memory:");
  const migrations: MigrationSql[] = [];
  const exec = db.exec.bind(db);
  let statements: string[] = [];
  db.exec = (sql) => {
    statements.push(sql);
    return exec(sql);
  };
  try {
    migrateDatabase(db, {
      onMigration: () => {
        migrations.push({ version: currentSchemaVersion(db), statements });
        statements = [];
      },
    });
    recorded = migrations;
    return recorded;
  } finally {
    db.close();
  }
}
