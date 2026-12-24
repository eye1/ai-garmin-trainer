import { join } from "node:path";
import { getOptionalEnv } from "../env";
import { getAppMetadata, setAppMetadata } from "./app-metadata-repository";
import { backupDirectory, SCHEMA_UPGRADE_METADATA_KEY } from "./schema-upgrade";

type UpgradeRecord = { backup: string; dismissed?: boolean };

function record(): UpgradeRecord | null {
  const value = getAppMetadata(SCHEMA_UPGRADE_METADATA_KEY);
  return value ? (JSON.parse(value) as UpgradeRecord) : null;
}

export function dataUpgradeNotice(): { backupPath: string } | null {
  const upgrade = record();
  if (!upgrade || upgrade.dismissed) return null;
  return {
    backupPath: join(
      backupDirectory(getOptionalEnv().DATABASE_PATH),
      upgrade.backup,
    ),
  };
}

export function dismissDataUpgradeNotice(): void {
  const upgrade = record();
  if (upgrade)
    setAppMetadata(
      SCHEMA_UPGRADE_METADATA_KEY,
      JSON.stringify({ ...upgrade, dismissed: true }),
    );
}
