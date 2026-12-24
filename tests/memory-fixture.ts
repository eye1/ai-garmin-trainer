import { getDatabase } from "../src/lib/db/connection";

export function seedLegacyMemory(
  id: string,
  status: "confirmed" | "rejected",
  value: string,
) {
  getDatabase()
    .prepare(
      `insert into trainer_memory (id,category,value,status,source_type,provenance_text,created_at,updated_at)
     values (?,'learned_preference',?,?,'authored-test','Authored preserved legacy input',1000,1000)`,
    )
    .run(id, value, status);
  return id;
}
