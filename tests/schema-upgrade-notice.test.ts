import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { upgradeDesktopDatabase } from "@/lib/db/schema-upgrade";
import { releaseDatabaseWritersForProcessExit } from "@/lib/db/writer-ownership";
import { createOlderDatabase } from "./older-database-fixture";

const root = realpathSync.native(
  mkdtempSync(join(tmpdir(), "outbeat-upgrade-notice-")),
);
afterEach(() => {
  vi.unstubAllEnvs();
  releaseDatabaseWritersForProcessExit();
  rmSync(root, { recursive: true, force: true });
});

it("reports the upgrade's backup path until the dismissal is saved", async () => {
  const path = join(root, "trainer.sqlite");
  createOlderDatabase(path, 30);
  await upgradeDesktopDatabase(path);
  vi.stubEnv("DATABASE_PATH", path);
  const open = async () => {
    vi.resetModules();
    return import("@/lib/db/schema-upgrade-notice-repository");
  };
  const first = await open();
  expect(first.dataUpgradeNotice()).toEqual({
    backupPath: join(
      root,
      "backups",
      "trainer.sqlite.schema-30-to-31.backup.sqlite",
    ),
  });
  first.dismissDataUpgradeNotice();
  expect((await open()).dataUpgradeNotice()).toBeNull();
});
