import { getDatabase } from "./connection";

export type SyncRunOptions = {
  coverageStart?: string | null;
  coverageEnd?: string | null;
  lastError?: string | null;
};

export function saveCheckpoints(entries: [key: string, value: string][]): void {
  const db = getDatabase();
  const upsert = db.prepare(
    `insert into sync_checkpoint (key, value, updated_at) values (?, ?, ?)
     on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`,
  );
  const now = Date.now();
  db.transaction(() => {
    for (const [key, value] of entries) upsert.run(key, value, now);
  })();
}

export function getCheckpoint(key: string): string | null {
  const row = getDatabase()
    .prepare("select value from sync_checkpoint where key = ?")
    .get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function recordSyncRun(
  status: string,
  optionsOrLastError?: SyncRunOptions | string,
): string {
  const options: SyncRunOptions =
    typeof optionsOrLastError === "string"
      ? { lastError: optionsOrLastError }
      : (optionsOrLastError ?? {});
  const id = crypto.randomUUID();
  getDatabase()
    .prepare(
      `insert into sync_run (id, status, started_at, finished_at, coverage_start, coverage_end, last_error)
       values (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      status,
      Date.now(),
      status === "running" ? null : Date.now(),
      options.coverageStart ?? null,
      options.coverageEnd ?? null,
      options.lastError ?? null,
    );
  return id;
}

export function finishSyncRun(
  id: string,
  status: string,
  lastError?: string,
): void {
  getDatabase()
    .prepare(
      "update sync_run set status = ?, finished_at = ?, last_error = ? where id = ?",
    )
    .run(status, Date.now(), lastError ?? null, id);
}
