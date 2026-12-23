export async function skipDiskSync(): Promise<void> {
  const { getDatabase } = await import("../src/lib/db/connection");
  const database = getDatabase();
  database.pragma("synchronous = OFF");
  database.pragma("journal_mode = MEMORY");
}
