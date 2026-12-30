import Database from "better-sqlite3";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertAdoptableDatabase,
  assertDesktopDatabase,
} from "@/lib/db/desktop-preflight";
import { LATEST_SCHEMA_VERSION } from "@/lib/db/migrations";
import {
  upgradeDesktopDatabase,
  type DatabaseRefusalCode,
  type UpgradeObserver,
} from "@/lib/db/schema-upgrade";
import { releaseDatabaseWritersForProcessExit } from "@/lib/db/writer-ownership";
import {
  comparable,
  createOlderDatabase,
  readRows,
} from "./older-database-fixture";

const posix = process.platform !== "win32";
const timezone = process.env.TZ;
const roots: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  if (timezone === undefined) delete process.env.TZ;
  else process.env.TZ = timezone;
  releaseDatabaseWritersForProcessExit();
  for (const child of children.splice(0)) await kill(child);
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function fixture(version = 30) {
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "outbeat-upgrade-")),
  );
  roots.push(root);
  const path = join(root, "trainer.sqlite");
  createOlderDatabase(path, version);
  const backups = join(root, "backups");
  const backup = join(
    backups,
    `trainer.sqlite.schema-${version}-to-${LATEST_SCHEMA_VERSION}.backup.sqlite`,
  );
  return { root, path, backups, backup };
}

const digest = (path: string) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

function version(path: string): string {
  const db = new Database(path, { readonly: true });
  try {
    return (
      db
        .prepare("select value from app_metadata where key='schema_version'")
        .get() as { value: string }
    ).value;
  } finally {
    db.close();
  }
}

function edit(path: string, sql: string): void {
  const db = new Database(path);
  db.exec(sql);
  db.close();
}

async function upgrade(path: string, observe?: UpgradeObserver) {
  const events: string[] = [];
  try {
    await upgradeDesktopDatabase(path, {
      upgrading: () => events.push("upgrading"),
      upgraded: () => events.push("upgraded"),
      observe,
    });
  } finally {
    releaseDatabaseWritersForProcessExit();
  }
  return events;
}

async function refuses(
  path: string,
  refusal: DatabaseRefusalCode,
  observe?: UpgradeObserver,
) {
  await expect(upgrade(path, observe)).rejects.toMatchObject({ refusal });
}

type UpgradeStep = Parameters<UpgradeObserver>[0];

async function child(path: string, stop: UpgradeStep | "lock") {
  const spawned = spawn(
    process.execPath,
    ["--import", "tsx", "tests/schema-upgrade-child.ts", path, stop],
    { cwd: process.cwd(), stdio: ["ignore", "pipe", "inherit"] },
  );
  children.push(spawned);
  await new Promise<void>((resolve, reject) => {
    spawned.stdout!.once("data", () => resolve());
    spawned.once("exit", () => reject(new Error("child exited early")));
  });
  return spawned;
}

async function kill(spawned: ChildProcess) {
  if (spawned.exitCode !== null || spawned.signalCode !== null) return;
  const exit = new Promise((resolve) => spawned.once("exit", resolve));
  spawned.kill("SIGKILL");
  await exit;
}

describe("startup schema upgrade", () => {
  it.each([26, 27, 28, 29, 30, 31])(
    "upgrades schema %i, keeping its rows and a verified backup",
    async (from) => {
      const { path, backups, backup } = fixture(from);
      const before = readRows(path);
      expect(assertAdoptableDatabase(path)).toEqual({ upgrade: true });

      expect(await upgrade(path)).toEqual(["upgrading", "upgraded"]);

      assertDesktopDatabase(path);
      const after = readRows(path);
      expect(comparable(before, after)).toEqual(before);
      expect(readRows(backup)).toEqual(before);
      expect(readdirSync(backups)).toHaveLength(1);
      expect(
        JSON.parse(
          after.app_metadata!.find((row) => row.key === "schema_upgrade")!
            .value as string,
        ),
      ).toMatchObject({
        from,
        to: LATEST_SCHEMA_VERSION,
        backup: backup.slice(backups.length + 1),
      });
      if (posix) {
        expect(statSync(backups).mode & 0o777).toBe(0o700);
        expect(statSync(backup).mode & 0o777).toBe(0o600);
      }
    },
  );

  it.each(
    ["Europe/Zagreb", "America/New_York", "Asia/Tokyo"].flatMap((zone) =>
      [30, 31].map((from) => ({ zone, from })),
    ),
  )(
    "dates each schema $from activity as the $zone import read it",
    async ({ zone, from }) => {
      process.env.TZ = zone;
      const { path } = fixture(from);
      const starts = [
        "2026-03-07T23:30:00",
        "2026-03-08T00:30:00",
        "2026-03-28T23:30:00",
        "2026-03-29T00:30:00",
        "2026-10-24T23:30:00",
        "2026-10-25T00:30:00",
        "2026-10-31T23:30:00",
        "2026-11-01T00:30:00",
      ];
      const db = new Database(path);
      const insert = db.prepare(
        "insert into activity(id,garmin_id,sport,started_at) values(?,?,'running',?)",
      );
      for (const [index, start] of starts.entries())
        insert.run(
          `night-${index}`,
          `night-${index}`,
          new Date(start).getTime(),
        );
      db.close();
      const before = readRows(path);

      await upgrade(path);

      const after = readRows(path);
      expect(comparable(before, after)).toEqual(before);
      const days = Object.fromEntries(
        after.activity!.map((row) => [row.id, row.local_date]),
      );
      expect(starts.map((_, index) => days[`night-${index}`])).toEqual(
        starts.map((start) => start.slice(0, 10)),
      );
      expect(days["garmin-1"]).toMatch(/^1970-01-\d{2}$/);
    },
  );

  it("leaves a current database as it was, with no backup", async () => {
    const { path, backups } = fixture();
    await upgrade(path);
    rmSync(backups, { recursive: true });
    const before = digest(path);
    expect(assertAdoptableDatabase(path)).toEqual({ upgrade: false });
    expect(await upgrade(path)).toEqual([]);
    expect(digest(path)).toBe(before);
    expect(existsSync(backups)).toBe(false);
  });

  it.each<[string, DatabaseRefusalCode, (path: string) => void]>([
    [
      "newer",
      "database-newer",
      (path) =>
        edit(
          path,
          `update app_metadata set value='${LATEST_SCHEMA_VERSION + 1}' where key='schema_version'`,
        ),
    ],
    [
      "older than the first release",
      "database-unsupported",
      (path) =>
        edit(
          path,
          "update app_metadata set value='25' where key='schema_version'",
        ),
    ],
    [
      "without an Outbeat version",
      "database-unsupported",
      (path) => edit(path, "drop table app_metadata"),
    ],
    [
      "not a database",
      "database-damaged",
      (path) => writeFileSync(path, "not a database".repeat(1000)),
    ],
    [
      "truncated",
      "database-damaged",
      (path) => truncateSync(path, Math.floor(statSync(path).size / 2)),
    ],
  ])(
    "refuses a database %s without changing it",
    async (_, refusal, damage) => {
      const { path, backups } = fixture();
      damage(path);
      const before = digest(path);
      expect(() => assertAdoptableDatabase(path)).toThrow();
      await refuses(path, refusal);
      expect(digest(path)).toBe(before);
      expect(existsSync(backups)).toBe(false);
    },
  );

  it("refuses while another process owns the database", async () => {
    const { path, backups } = fixture();
    const before = digest(path);
    const owner = await child(path, "lock");
    await refuses(path, "upgrade-in-use");
    expect(digest(path)).toBe(before);
    expect(existsSync(backups)).toBe(false);
    await kill(owner);
    expect(await upgrade(path)).toEqual(["upgrading", "upgraded"]);
  });

  it("upgrades under a shared folder into an ordinary backups folder", async () => {
    const { root, path, backups, backup } = fixture();
    mkdirSync(backups);
    chmodSync(backups, 0o755);
    chmodSync(root, 0o777);
    expect(await upgrade(path)).toEqual(["upgrading", "upgraded"]);
    if (posix) {
      expect(statSync(backups).mode & 0o777).toBe(0o755);
      expect(statSync(backup).mode & 0o777).toBe(0o600);
    }
  });

  it.each<[string, (backups: string) => void]>([
    ["is a file", (backups) => writeFileSync(backups, "")],
    [
      "is a link",
      (backups) => {
        mkdirSync(`${backups}-elsewhere`, { mode: 0o700 });
        symlinkSync(`${backups}-elsewhere`, backups, "junction");
      },
    ],
    ...(posix
      ? ([0o720, 0o702].map((mode) => [
          `has mode ${mode.toString(8)}`,
          (backups: string) => {
            mkdirSync(backups);
            chmodSync(backups, mode);
          },
        ]) as [string, (backups: string) => void][])
      : []),
  ])("names the folder when the backup folder %s", async (_, arrange) => {
    const { path, backups } = fixture();
    arrange(backups);
    const before = digest(path);
    await refuses(path, "upgrade-backup-folder");
    expect(digest(path)).toBe(before);
  });

  it.runIf(posix)("refuses a backup folder another account owns", async () => {
    const { path, backups } = fixture();
    mkdirSync(backups, { mode: 0o700 });
    const other = vi
      .spyOn(process, "getuid")
      .mockReturnValue(statSync(backups).uid + 1);
    try {
      await refuses(path, "upgrade-backup-folder");
    } finally {
      other.mockRestore();
    }
  });

  it.runIf(posix)(
    "changes nothing when the backup folder cannot be written",
    async () => {
      const { path, backups } = fixture();
      mkdirSync(backups, { mode: 0o500 });
      const before = digest(path);
      await refuses(path, "upgrade-backup");
      expect(digest(path)).toBe(before);
    },
  );

  it("reports a backup problem when not even the writer lock can be made", async () => {
    const { path } = fixture();
    mkdirSync(`${path}.trainer-lock`);
    const before = digest(path);
    await refuses(path, "upgrade-backup");
    expect(digest(path)).toBe(before);
  });

  it.each<[string, UpgradeObserver]>([
    [
      "the disk fills during the copy",
      (step) => {
        if (step === "backup-progress")
          throw Object.assign(new Error("full"), { code: "ENOSPC" });
      },
    ],
    [
      "the finished copy fails its check",
      (step, { backup }) => {
        if (step === "backup-copied")
          truncateSync(backup, Math.floor(statSync(backup).size / 2));
      },
    ],
    [
      "the finished copy holds another version",
      (step, { backup }) => {
        if (step === "backup-copied")
          edit(
            backup,
            "update app_metadata set value='29' where key='schema_version'",
          );
      },
    ],
  ])("changes nothing when %s", async (_, observe) => {
    const { path, backups } = fixture();
    const before = digest(path);
    await refuses(path, "upgrade-backup", observe);
    expect(digest(path)).toBe(before);
    expect(readdirSync(backups)).toEqual([]);
  });

  it("rolls back when a check fails before commit", async () => {
    const { path, backup } = fixture();
    edit(path, "alter table activity drop column steps");
    const before = readRows(path);
    await refuses(path, "upgrade-failed");
    expect(version(path)).toBe("30");
    expect(readRows(path)).toEqual(before);
    expect(readRows(backup)).toEqual(before);
  });

  it("replaces its earlier backup only after the new one is verified", async () => {
    const { path, backups, backup } = fixture();
    const fail: UpgradeObserver = (step) => {
      if (step === "before-commit") throw new Error("stop");
    };
    await refuses(path, "upgrade-failed", fail);
    const first = digest(backup);
    edit(path, "update conversation set title='Renamed'");
    await refuses(path, "upgrade-backup", (step, at) => {
      if (step === "backup-copied") truncateSync(at.backup, 100);
    });
    expect(digest(backup)).toBe(first);
    await upgrade(path);
    expect(readRows(backup).conversation![0]!.title).toBe("Renamed");
    expect(readdirSync(backups)).toHaveLength(1);
  });

  it("removes only its own abandoned partial backups", async () => {
    const { path, backups } = fixture();
    mkdirSync(backups, { mode: 0o700 });
    const stale = `.trainer.sqlite.upgrade-${randomUUID()}.partial`;
    const kept = [
      `.other.sqlite.upgrade-${randomUUID()}.partial`,
      ".trainer.sqlite.upgrade-notes.partial",
      "trainer-schema-backup-2026.sqlite",
    ];
    for (const name of [stale, `${stale}-journal`, ...kept])
      writeFileSync(join(backups, name), "x");
    await upgrade(path);
    expect(readdirSync(backups).sort()).toEqual(
      [
        ...kept,
        `trainer.sqlite.schema-30-to-${LATEST_SCHEMA_VERSION}.backup.sqlite`,
      ].sort(),
    );
  });

  it.each<[UpgradeStep, boolean]>([
    ["backup-progress", false],
    ["migration", true],
    ["before-commit", true],
  ])(
    "recovers at the next start after a kill at %s",
    async (step, hotJournal) => {
      const { path, backups, backup } = fixture();
      const before = readRows(path);
      await kill(await child(path, step));

      if (hotJournal)
        expect(() => version(path)).toThrowError(
          expect.objectContaining({ code: "SQLITE_READONLY_ROLLBACK" }),
        );
      expect(assertAdoptableDatabase(path)).toEqual({ upgrade: true });

      expect(await upgrade(path)).toEqual(["upgrading", "upgraded"]);
      assertDesktopDatabase(path);
      const after = readRows(path);
      expect(after.spill).toBeUndefined();
      expect(comparable(before, after)).toEqual(before);
      expect(readRows(backup)).toEqual(before);
      expect(readdirSync(backups)).toHaveLength(1);
    },
    30_000,
  );
});
