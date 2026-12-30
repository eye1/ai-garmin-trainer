import Database from "better-sqlite3";
import { lstatSync } from "node:fs";
import { isAbsolute } from "node:path";
import { isCanonicalLocalPath } from "./local-path";
import {
  currentSchemaVersion,
  LATEST_SCHEMA_VERSION,
  runIntegrityCheck,
} from "./migrations";

const OLDEST_UPGRADABLE_SCHEMA_VERSION = 26;

export const DATABASE_MESSAGES = {
  file: "Select an existing regular database, not an empty file or alias.",
  notCurrent: "Database schema is not supported until it is upgraded.",
  newer: "Database schema is not supported: a newer Outbeat upgraded it.",
  unsupported:
    "Database schema is not supported: it is older than Outbeat can upgrade, or is not Outbeat data.",
  integrity: "Database integrity check failed.",
  structure:
    "Database compatibility structure is incomplete; repair a backed-up copy before adoption.",
  control:
    "Database conversation control is inconsistent; preserve data and use compatible recovery.",
} as const;

export type SchemaState =
  | { state: "current" | "upgradable"; version: number }
  | { state: "newer" }
  | { state: "unsupported" };

export function classifySchema(db: Database.Database): SchemaState {
  const recorded = db
    .prepare(
      "select 1 from sqlite_master where type='table' and name='app_metadata'",
    )
    .get()
    ? (
        db
          .prepare("select value from app_metadata where key='schema_version'")
          .get() as { value?: string } | undefined
      )?.value
    : undefined;
  if (!recorded || !/^[1-9][0-9]{0,8}$/.test(String(recorded)))
    return { state: "unsupported" };
  const version = currentSchemaVersion(db);
  if (version > LATEST_SCHEMA_VERSION) return { state: "newer" };
  if (version < OLDEST_UPGRADABLE_SCHEMA_VERSION)
    return { state: "unsupported" };
  return {
    state: version === LATEST_SCHEMA_VERSION ? "current" : "upgradable",
    version,
  };
}

export function assertDatabaseFile(path: string): void {
  if (!isAbsolute(path))
    throw new Error("Desktop adoption requires an explicit absolute database.");
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.size === 0 ||
    stat.nlink !== 1 ||
    !isCanonicalLocalPath(path)
  )
    throw new Error(DATABASE_MESSAGES.file);
}

export function assertDesktopStructure(db: Database.Database): void {
  for (const [table, columns] of [
    [
      "activity",
      [
        "name",
        "max_heart_rate",
        "steps",
        "elevation_gain_meters",
        "elevation_loss_meters",
        "local_date",
      ],
    ],
    ["activity_detail_attempt", ["garmin_id", "status"]],
    ["weekly_kpi_recipe", ["concept_id", "version", "recipe_json"]],
    ["weekly_kpi_measurement", ["week_start", "state_json"]],
    [
      "conversation_history_control",
      [
        "id",
        "privacy_generation",
        "memory_generation",
        "deletion_generation",
        "deleting_conversation",
      ],
    ],
    [
      "conversation_turn",
      [
        "admission_seq",
        "turn_id",
        "conversation_id",
        "user_id",
        "assistant_id",
        "source_version",
        "summary_eligible",
        "status",
        "boot_id",
        "privacy_generation",
      ],
    ],
    ["conversation_completion", ["event_seq", "turn_id"]],
    [
      "conversation_segment",
      [
        "format_version",
        "revision",
        "privacy_generation",
        "covered_through",
        "compact",
        "compact_sha256",
        "compact_characters",
        "policy_identity",
      ],
    ],
    ["conversation_compaction_spend", ["day", "attempts", "reserved_usd"]],
    [
      "conversation_summary_pin",
      ["conversation_id", "format_version", "payload", "seal", "reason"],
    ],
    [
      "summary_state",
      [
        "format_version",
        "revision",
        "frontier",
        "payload",
        "checksum",
        "privacy_generation",
        "published_at",
      ],
    ],
    [
      "summary_control",
      [
        "enabled",
        "configured_enabled",
        "generation",
        "manual_revision",
        "cutoff",
        "job_id",
        "lease_until",
        "model",
        "cap",
        "retry_at",
        "coverage_lost",
      ],
    ],
    [
      "summary_debug_revision",
      [
        "revision",
        "parent_revision",
        "recorded_at",
        "kind",
        "model",
        "source_domain",
        "source_count",
        "payload",
        "purged_at",
      ],
    ],
    ["summary_debug_event", ["id", "recorded_at", "kind", "revision"]],
    ["summary_disposition", ["event_seq", "source_id", "reason", "revision"]],
    ["summary_item_disposition", ["item_id", "revision", "reason"]],
    [
      "summary_attempt",
      ["job_id", "started_at", "outcome", "reserved", "usage_json"],
    ],
    ["summary_spend", ["day", "attempts", "reserved_usd"]],
    ["summary_suppression", ["source_id"]],
    [
      "summary_import",
      [
        "id",
        "format_version",
        "selection_json",
        "position",
        "state",
        "privacy_generation",
        "control_generation",
        "manual_revision",
        "cutoff",
      ],
    ],
    ["summary_import_disposition", ["source_id", "manifest_id", "reason"]],
    ["summary_attempt", ["import_id"]],
    ["summary_manual", ["item_id", "payload"]],
    ["summary_original_boundary", ["id", "floor", "clear_floor"]],
    [
      "summary_rebuild",
      [
        "id",
        "format_version",
        "boot",
        "snapshot",
        "selection_json",
        "authority_json",
        "candidate_json",
        "candidate_checksum",
        "dispositions_json",
        "position",
        "state",
        "reason",
        "created_at",
        "deadline",
        "checksum",
      ],
    ],
    ["conversation_title_spend", ["id", "day", "reserved_usd", "usage_json"]],
  ] as const) {
    const actual = db.prepare(`pragma table_info(${table})`).all() as {
      name: string;
    }[];
    if (columns.some((name) => !actual.some((column) => column.name === name)))
      throw new Error(DATABASE_MESSAGES.structure);
  }
  const controls = db
    .prepare(
      "select id,privacy_generation as generation from conversation_history_control",
    )
    .all() as { id: number; generation: number }[];
  if (
    controls.length !== 1 ||
    controls[0]!.id !== 1 ||
    !Number.isSafeInteger(controls[0]!.generation) ||
    controls[0]!.generation < 0
  )
    throw new Error(DATABASE_MESSAGES.control);
}

function assertCurrent(db: Database.Database): void {
  if (runIntegrityCheck(db) !== "ok")
    throw new Error(DATABASE_MESSAGES.integrity);
  assertDesktopStructure(db);
}

function withReadOnly<T>(path: string, run: (db: Database.Database) => T): T {
  assertDatabaseFile(path);
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    return run(db);
  } finally {
    db.close();
  }
}

function refuseState(state: SchemaState["state"]): void {
  if (state === "newer") throw new Error(DATABASE_MESSAGES.newer);
  if (state === "unsupported") throw new Error(DATABASE_MESSAGES.unsupported);
}

export function assertDesktopDatabase(path: string): void {
  withReadOnly(path, (db) => {
    const { state } = classifySchema(db);
    refuseState(state);
    if (state !== "current") throw new Error(DATABASE_MESSAGES.notCurrent);
    assertCurrent(db);
  });
}

export function assertAdoptableDatabase(path: string): { upgrade: boolean } {
  try {
    return withReadOnly(path, (db) => {
      const { state } = classifySchema(db);
      refuseState(state);
      if (state === "current") assertCurrent(db);
      else if (runIntegrityCheck(db) !== "ok")
        throw new Error(DATABASE_MESSAGES.integrity);
      return { upgrade: state === "upgradable" };
    });
  } catch (error) {
    if ((error as { code?: string }).code === "SQLITE_READONLY_ROLLBACK")
      return { upgrade: true };
    throw error;
  }
}
