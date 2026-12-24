import { useEffect, useState } from "react";
import { noteLocalFailure } from "@/lib/diagnostics/local-failure";
import { readJsonResponse } from "./transport";

export type DataUpgradeNotice = { backupPath: string; dismiss: () => void };

const ENDPOINT = "/api/data-upgrade";

export function useDataUpgradeNotice(): DataUpgradeNotice | null {
  const [backupPath, setBackupPath] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      const { notice } = await readJsonResponse<{
        notice: { backupPath: string } | null;
      }>(await fetch(ENDPOINT));
      if (active) setBackupPath(notice?.backupPath ?? null);
    }
    load().catch((error: unknown) =>
      noteLocalFailure("Read data upgrade notice", error),
    );
    return () => {
      active = false;
    };
  }, []);

  if (!backupPath) return null;
  return {
    backupPath,
    dismiss: () => {
      setBackupPath(null);
      fetch(ENDPOINT, { method: "DELETE" }).catch((error: unknown) =>
        noteLocalFailure("Dismiss data upgrade notice", error),
      );
    },
  };
}
