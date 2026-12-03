import { getDatabase } from "./connection";

export function getAppMetadata(key: string): string | null {
  const row = getDatabase()
    .prepare("select value from app_metadata where key = ?")
    .get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function initializeAppMetadata(key: string, value: string): void {
  getDatabase()
    .prepare(
      "insert into app_metadata (key, value, updated_at) values (?, ?, ?) on conflict(key) do nothing",
    )
    .run(key, value, Date.now());
}

export function setAppMetadata(key: string, value: string): void {
  getDatabase()
    .prepare(
      `insert into app_metadata (key, value, updated_at) values (?, ?, ?)
       on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, value, Date.now());
}
