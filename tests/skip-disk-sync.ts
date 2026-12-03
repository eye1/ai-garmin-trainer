export async function skipDiskSync(): Promise<void> {
  const { getDatabase } = await import("../src/lib/db/connection");
  getDatabase().pragma("synchronous = OFF");
}
