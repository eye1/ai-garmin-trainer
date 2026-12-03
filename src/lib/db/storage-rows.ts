import type { GroundingCoverage } from "../local-data/grounding-contracts";
import { getDatabase } from "./connection";

export function groundingCode(value: string | null): string | null {
  return value !== null && /^[A-Za-z0-9_.-]{1,64}$/.test(value) ? value : null;
}

export function groundingCoverage(
  subjectType: "date" | "activity",
  subjectId: string,
  group: string,
): GroundingCoverage {
  const row = getDatabase()
    .prepare(
      `select status, reason from garmin_data_coverage
     where subject_type = ? and subject_id = ? and data_group = ?`,
    )
    .get(subjectType, subjectId, group) as
    { status: GroundingCoverage["status"]; reason: string | null } | undefined;
  return row
    ? { status: row.status, reason: groundingCode(row.reason) }
    : { status: "not_imported_or_backfilled", reason: null };
}

export function bool(value: boolean): number {
  return value ? 1 : 0;
}
