import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import {
  integrationChildTimeoutMs,
  integrationTimeoutMs,
} from "./test-timeouts";
import { LATEST_SCHEMA_VERSION } from "../src/lib/db/migrations";
import { acquireDatabaseWriter } from "../src/lib/db/writer-ownership";
import {
  removeGarminExtraFixtureSchema,
  removeGlobalSummaryFixtureSchema,
} from "./conversation-migration-fixture";

const root = process.cwd();
const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0))
    rmSync(path, { recursive: true, force: true });
});
function directory() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "trainer setup ü ")));
  directories.push(path);
  return path;
}
function command(script: string, cwd: string, databasePath?: string) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [
        join(root, "node_modules/tsx/dist/cli.mjs"),
        join(root, script),
        "--json",
      ],
      {
        cwd,
        encoding: "utf8",
        timeout: integrationChildTimeoutMs,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          NEXT_TELEMETRY_DISABLED: "1",
          NODE_ENV: "production",
          ...(databasePath ? { DATABASE_PATH: databasePath } : {}),
        },
      },
    ),
  ) as Record<string, unknown>;
}
const hash = (path: string) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
function logicalDatabase(path: string) {
  const db = new Database(path, { readonly: true });
  try {
    const schema = db
      .prepare(
        "select name,sql from sqlite_master where type='table' and name not like 'sqlite_%' order by name",
      )
      .all() as { name: string; sql: string }[];
    return {
      schema,
      rows: schema.map(({ name }) =>
        db
          .prepare(
            `select * from "${name.replaceAll('"', '""')}" order by rowid`,
          )
          .all(),
      ),
      integrity: db.pragma("integrity_check", { simple: true }),
    };
  } finally {
    db.close();
  }
}

describe("Tauri-only product launch contract", () => {
  it("supplies native launchers, not standalone web launch commands or runnable wrappers", () => {
    const { scripts } = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    for (const name of [
      "dev",
      "start",
      "start:local",
      "restart:local",
      "bootstrap:local",
    ])
      expect(scripts).not.toHaveProperty(name);
    expect(Object.values(scripts).join("\n")).not.toMatch(
      /next\s+(dev|start)\b/,
    );
    expect(scripts["desktop:dev"]).toBe(
      "npm run desktop:resources && tauri dev",
    );
    expect(scripts["desktop:build"]).toBe(
      "node scripts/desktop/python.mjs scripts/desktop/ordinary_identity.py",
    );
    const ordinaryBuild = readFileSync(
      join(root, "scripts/desktop/ordinary_identity.py"),
      "utf8",
    );
    expect(ordinaryBuild).toContain(
      "run_build(['npm', 'run', 'desktop:resources']",
    );
    expect(ordinaryBuild).toContain("'node_modules/.bin/tauri'");
    expect(ordinaryBuild).toMatch(
      /'--bundles',\s*'app',\s*'--no-sign',\s*'--no-binary-patching',\s*'--ci'/,
    );
    expect(ordinaryBuild).toContain("'node_modules/.bin/tauri.cmd'");
    expect(ordinaryBuild).toMatch(
      /'--bundles',\s*'nsis',\s*'--no-sign',\s*'--no-binary-patching',\s*'--ci'/,
    );
    expect(ordinaryBuild).not.toMatch(/next\s+(dev|start)\b/);
    for (const name of [
      "bootstrap-local.mjs",
      "restart-local.sh",
      "restart-readiness.mjs",
    ])
      expect(existsSync(join(root, "scripts", name))).toBe(false);
    for (const name of ["db:status", "db:migrate"])
      expect(scripts[name]).toMatch(/^tsx scripts\//);
    expect(scripts["garmin:auth"]).toBeUndefined();
    expect(existsSync(join(root, "scripts/garmin-auth.ts"))).toBe(false);
  });

  it("keeps documented setup commands non-serving and external services operator-owned", () => {
    for (const name of ["db-status.ts", "migrate.ts"]) {
      const source = readFileSync(join(root, "scripts", name), "utf8");
      expect(source).not.toMatch(
        /next\s+(start|dev)|\.listen\(|ollama.*(?:serve|pull)/,
      );
    }
    const config = JSON.parse(
      readFileSync(join(root, "knip.json"), "utf8"),
    ) as {
      ignoreBinaries?: string[];
    };
    expect(config.ignoreBinaries ?? []).not.toContain("ollama");
    const setup = readFileSync(
      join(root, "src-tauri/ui/index.html"),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(setup).not.toContain("source/browser");
    expect(setup).not.toContain("Close other apps using it first.");
    expect(setup).not.toContain(
      "Existing databases won’t be upgraded automatically.",
    );
    expect(setup).toContain("Use existing data — older data is upgraded");
    const desktop = readFileSync(join(root, "docs/desktop.md"), "utf8");
    expect(desktop).toContain("first quit other owners");
    expect(desktop).toContain("evaluate on a disposable populated backup");
  });
});

describe("explicit non-serving source setup", () => {
  it(
    "reports missing/current schema read-only, creates only the explicit target, and preserves private config",
    () => {
      const cwd = directory();
      const config = join(cwd, ".env.local");
      const target = join(cwd, "selected ü.sqlite");
      writeFileSync(config, "DATABASE_PATH=./selected ü.sqlite\n", {
        mode: 0o600,
      });
      const original = hash(config);
      expect(command("scripts/db-status.ts", cwd)).toMatchObject({
        ok: true,
        exists: false,
        needsMigration: true,
      });
      expect(existsSync(target)).toBe(false);
      expect(command("scripts/migrate.ts", cwd, target)).toMatchObject({
        ok: true,
        schemaVersionAfter: LATEST_SCHEMA_VERSION,
        backupPath: null,
      });
      const before = hash(target);
      expect(command("scripts/db-status.ts", cwd)).toMatchObject({
        ok: true,
        current: true,
        needsMigration: false,
        integrity: "ok",
      });
      expect(hash(target)).toBe(before);
      expect(hash(config)).toBe(original);
      expect(existsSync(join(cwd, "data/trainer.sqlite"))).toBe(false);
      acquireDatabaseWriter(target)();
    },
    integrationTimeoutMs,
  );

  it(
    "rehearses populated schema28 to current with online copies, preserved content and exclusive compatible restore",
    async () => {
      const cwd = directory();
      const original = join(cwd, "authored-original.sqlite");
      const target = join(cwd, "rehearsal.sqlite");
      const restore = join(cwd, "compatible-restore.sqlite");
      command("scripts/migrate.ts", cwd, original);
      const source = new Database(original);
      source.pragma("journal_mode=WAL");
      removeGarminExtraFixtureSchema(source);
      source.exec(
        "insert into activity(id,garmin_id,sport,started_at,steps) values('garmin-9001','9001','running',1,4321)",
      );
      source.exec(
        "insert into activity_lap(garmin_id,lap_number,start_time,avg_heart_rate) values('9001',1,'2026-11-09T07:00:00.000Z',141)",
      );
      source.exec(
        "insert into daily_health(date,sleep_minutes,hrv_ms,stress_avg) values('2026-11-09',433,52,28)",
      );
      source.exec(
        "insert into conversation(id,title,created_at,updated_at) values('release-chat','Authored continuity',1,1)",
      );
      source.exec(
        "insert into message(id,conversation_id,role,content,created_at) values('release-message','release-chat','user','Authored release rehearsal',1)",
      );
      source.exec(
        "insert into trainer_profile(id,goals_json,updated_at) values('default','[\"Authored goal\"]',1)",
      );
      source.exec(
        "insert into training_plan(title,content_markdown,revised_at,updated_at) values('Authored plan','Preserve commitment',1,1)",
      );
      source
        .prepare("insert into weekly_artifact values(?,?)")
        .run("2026-11-09", JSON.stringify({ authored: "weekly document" }));
      source
        .prepare("insert into weekly_kpi values(?,?)")
        .run("2026-11-09", JSON.stringify({ authored: "KPI commitments" }));
      await source.backup(target);
      source.close();
      const before = logicalDatabase(original);
      expect(logicalDatabase(target)).toEqual(before);
      const result = command("scripts/migrate.ts", cwd, target);
      expect(result).toMatchObject({
        ok: true,
        schemaVersionBefore: 28,
        schemaVersionAfter: LATEST_SCHEMA_VERSION,
        integrity: "ok",
      });
      const upgraded = new Database(target, { readonly: true });
      const saved = new Database(original, { readonly: true });
      for (const table of [
        "conversation",
        "message",
        "trainer_profile",
        "training_plan",
        "weekly_artifact",
        "weekly_kpi",
        "activity",
        "daily_health",
      ]) {
        const added = table === "activity" ? { local_date: "1970-01-01" } : {};
        expect(upgraded.prepare(`select * from ${table}`).all()).toEqual(
          saved
            .prepare(`select * from ${table}`)
            .all()
            .map((row) => ({ ...(row as object), ...added })),
        );
      }
      expect(
        upgraded
          .prepare(
            "select lap_number, start_time, avg_heart_rate, fit_avg_cadence_cpm from activity_lap",
          )
          .all(),
      ).toEqual([
        {
          lap_number: 1,
          start_time: "2026-11-09T07:00:00.000Z",
          avg_heart_rate: 141,
          fit_avg_cadence_cpm: null,
        },
      ]);
      expect(upgraded.pragma("foreign_key_check")).toEqual([]);
      expect(
        upgraded
          .prepare("select count(*) as n from garmin_data_coverage")
          .get(),
      ).toEqual({ n: 0 });
      upgraded.close();
      saved.close();
      const backup = new Database(String(result.backupPath), {
        readonly: true,
      });
      expect(existsSync(restore)).toBe(false);
      await backup.backup(restore);
      backup.close();
      expect(logicalDatabase(restore)).toEqual(before);
      expect(logicalDatabase(original)).toEqual(before);
      expect(command("scripts/db-status.ts", cwd, restore)).toMatchObject({
        schemaVersion: 28,
        needsMigration: true,
      });
      acquireDatabaseWriter(target)();
    },
    integrationTimeoutMs,
  );

  it(
    "backs up selected stopped populated state before explicit upgrade without following a different dotenv target",
    () => {
      const cwd = directory();
      const target = join(cwd, "approved.sqlite");
      writeFileSync(
        join(cwd, ".env.local"),
        "DATABASE_PATH=./not-approved.sqlite\n",
        { mode: 0o600 },
      );
      command("scripts/migrate.ts", cwd, target);
      const db = new Database(target);
      db.prepare(
        "insert into conversation(id,title,created_at,updated_at) values (?,?,?,?)",
      ).run("preserved", "Setup continuity", 1, 1);
      removeGlobalSummaryFixtureSchema(db);
      db.prepare(
        "update app_metadata set value=? where key='schema_version'",
      ).run("18");
      db.close();
      const before = logicalDatabase(target);
      const output = command("scripts/migrate.ts", cwd, target);
      expect(output).toMatchObject({
        ok: true,
        schemaVersionBefore: 18,
        schemaVersionAfter: LATEST_SCHEMA_VERSION,
        integrity: "ok",
      });
      const backup = String(output.backupPath);
      expect(resolve(backup).startsWith(`${cwd}/backups/`)).toBe(true);
      expect(logicalDatabase(backup)).toEqual(before);
      expect(readdirSync(join(cwd, "backups"))).toHaveLength(1);
      const upgraded = new Database(target, { readonly: true });
      expect(
        upgraded
          .prepare("select title from conversation where id=?")
          .get("preserved"),
      ).toEqual({ title: "Setup continuity" });
      upgraded.close();
      expect(existsSync(join(cwd, "not-approved.sqlite"))).toBe(false);
    },
    integrationTimeoutMs,
  );
});
