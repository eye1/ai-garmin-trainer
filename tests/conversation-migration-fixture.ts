import { migrationSql } from "./migration-sql-fixture";
import type Database from "better-sqlite3";
import { createHash } from "node:crypto";

export function removeGarminExtraFixtureSchema(db: Database.Database): void {
  db.exec("drop table if exists activity_snow_split");
  if (
    db
      .prepare(
        "select 1 from pragma_table_info('activity') where name='local_date'",
      )
      .get()
  )
    db.exec("alter table activity drop column local_date");
  if (
    !db
      .prepare("select 1 from sqlite_master where name='garmin_data_coverage'")
      .get()
  )
    return;
  for (const table of [
    "daily_sleep_detail",
    "daily_sleep_score_component",
    "daily_hrv_detail",
    "vo2_max_reading",
    "daily_body_battery",
    "body_battery_event",
    "daily_stress",
    "activity_extra_metrics",
    "activity_split_summary",
    "activity_lap_hr_zone_time",
    "garmin_data_coverage",
  ])
    db.exec(`drop table ${table}`);
  for (const column of [
    "fit_avg_cadence_cpm",
    "fit_max_cadence_cpm",
    "fit_total_cycles",
    "fit_avg_vertical_oscillation_cm",
    "fit_avg_stance_time_ms",
    "fit_avg_step_length_m",
  ])
    db.exec(`alter table activity_lap drop column ${column}`);
  db.exec("update app_metadata set value='28' where key='schema_version'");
}

function removeMeasurementFixtureSchema(db: Database.Database): void {
  removeGarminExtraFixtureSchema(db);
  if (
    !db
      .prepare("select 1 from sqlite_master where name='weekly_kpi_recipe'")
      .get()
  )
    return;
  db.exec(
    "drop table weekly_kpi_recipe; drop table weekly_kpi_measurement; update app_metadata set value='27' where key='schema_version'",
  );
}

export function removeDeletionContinuityFixtureSchema(
  db: Database.Database,
): void {
  removeMeasurementFixtureSchema(db);
  if (
    !db
      .prepare("select 1 from sqlite_master where name='summary_debug_event'")
      .get()
  )
    return;
  const earlier = (version: number, trigger: string) =>
    migrationSql()
      .find((m) => m.version === version)!
      .statements.find((statement) =>
        statement.startsWith(`create trigger ${trigger} `),
      )!;
  db.transaction(() => {
    for (const name of [
      "conversation_message_delete",
      "conversation_memory_edit",
      "conversation_memory_revocation",
      "summary_privacy",
      "summary_pin_privacy",
      "summary_source_deletion",
    ])
      db.exec(`drop trigger ${name}`);
    db.exec(earlier(18, "conversation_message_delete"));
    db.exec(earlier(18, "conversation_memory_edit"));
    db.exec(earlier(24, "summary_privacy"));
    db.exec(earlier(20, "summary_pin_privacy"));
    db.exec(
      "drop table summary_debug_revision; drop table summary_debug_event",
    );
    for (const column of [
      "memory_generation",
      "deletion_generation",
      "deleting_conversation",
    ])
      db.exec(`alter table conversation_history_control drop column ${column}`);
    db.exec("alter table summary_control drop column coverage_lost");
    db.prepare(
      "update app_metadata set value='26' where key='schema_version'",
    ).run();
  })();
}

function removeWholeSummaryFixtureSchema(db: Database.Database): void {
  removeDeletionContinuityFixtureSchema(db);
  db.exec(
    "drop table if exists weekly_kpi; drop table if exists weekly_kpi_track",
  );
  if (
    !db
      .prepare("select 1 from sqlite_master where name='summary_preference'")
      .get()
  )
    return;
  db.transaction(() => {
    for (const statement of migrationSql().find((m) => m.version === 18)!
      .statements)
      if (statement.startsWith("create trigger conversation_profile_"))
        db.exec(statement);
    for (const name of [
      "summary_privacy",
      "summary_explicit_correction",
      "summary_rebuild_invalidation",
    ])
      db.exec(`drop trigger if exists ${name}`);
    const row = db.prepare("select * from summary_state").get() as {
      revision: number;
      frontier: number;
      privacy_generation: number;
      payload: string;
    };
    const value = JSON.parse(row.payload) as { text: string };
    const generated = value.text
      ? [
          {
            id: "fixture_generated",
            text: value.text,
            category: "discussion",
            stance: "user-stated",
            sourceIds: ["fixture:1"],
            priority: 4,
            expiresAt: null,
            reviewAt: 1,
          },
        ]
      : [];
    const preferences = db
      .prepare("select * from summary_preference")
      .all() as { id: string; text: string }[];
    const manual = preferences.map((preference) => ({
      id: preference.id,
      text: preference.text,
      category: "constraint",
      stance: "user-stated",
      sourceIds: [`manual:${preference.id}:1`],
      priority: 5,
      expiresAt: null,
      reviewAt: 1,
    }));
    for (const item of manual)
      db.prepare(
        "insert into summary_manual(item_id,payload) values(?,?) on conflict(item_id) do update set payload=excluded.payload",
      ).run(item.id, JSON.stringify(item));
    const items = [...generated, ...manual];
    const payload = JSON.stringify({
      version: 1,
      items,
      text: items
        .map((item) => `[${item.stance}; ${item.category}] ${item.text}`)
        .join("\n"),
    });
    const checksum = createHash("sha256")
      .update(
        JSON.stringify([
          row.revision,
          row.frontier,
          row.privacy_generation,
          payload,
        ]),
      )
      .digest("hex");
    db.prepare(
      "update summary_state set format_version=1,payload=?,checksum=?",
    ).run(payload, checksum);
    db.prepare(
      "update conversation_summary_pin set format_version=1,payload='null',seal='',reason='authored-fixture'",
    ).run();
    db.exec("drop table summary_preference");
    for (const migration of migrationSql().filter((m) => m.version < 24))
      for (const statement of migration.statements)
        if (
          [
            "summary_privacy",
            "summary_explicit_correction",
            "summary_rebuild_invalidation",
            "summary_manual_privacy",
          ].some((name) => statement.startsWith(`create trigger ${name} `))
        )
          db.exec(statement);
  })();
}

export function removeConversationHistoryFixtureSchema(
  db: Database.Database,
): void {
  removeGlobalSummaryFixtureSchema(db);
  const triggers = [
    "conversation_history_invalidation",
    "conversation_message_delete",
    "conversation_message_update",
    "conversation_profile_insert",
    "conversation_profile_update",
    "conversation_profile_delete",
    "conversation_memory_edit",
    "conversation_memory_disable",
    "conversation_memory_control_create",
    "conversation_activity_delete",
    "conversation_daily_health_delete",
    "conversation_semantic_memory_delete",
  ];
  db.transaction(() => {
    for (const name of triggers) db.exec(`drop trigger ${name}`);
    for (const name of [
      "conversation_completion",
      "conversation_turn",
      "conversation_segment",
      "conversation_compaction_spend",
      "conversation_history_control",
    ])
      db.exec(`drop table ${name}`);
  })();
}

export function removeRebuildFixtureSchema(db: Database.Database): void {
  removeWholeSummaryFixtureSchema(db);
  db.transaction(() => {
    db.exec("drop trigger summary_rebuild_invalidation");
    db.exec("drop table summary_rebuild");
    db.exec("drop table summary_original_boundary");
  })();
}

export function removeSizeAwareSummaryFixtureSchema(
  db: Database.Database,
): void {
  removeRebuildFixtureSchema(db);
  db.transaction(() => {
    for (const column of ["reserved_usd", "spend_day", "price_basis"])
      db.exec(`alter table summary_attempt drop column ${column}`);
  })();
}

export function removeIntegratedSummaryFixtureSchema(
  db: Database.Database,
): void {
  removeSizeAwareSummaryFixtureSchema(db);
  db.transaction(() => {
    for (const name of [
      "summary_import_invalidation",
      "summary_manual_privacy",
      "summary_pin_privacy",
      "summary_pin_control",
    ])
      db.exec(`drop trigger ${name}`);
    for (const name of [
      "conversation_summary_pin",
      "summary_manual",
      "conversation_title_spend",
      "summary_import",
      "summary_import_disposition",
    ])
      db.exec(`drop table ${name}`);
    db.exec("alter table summary_attempt drop column import_id");
  })();
}

export function removeGlobalSummaryFixtureSchema(db: Database.Database): void {
  removeIntegratedSummaryFixtureSchema(db);
  db.transaction(() => {
    for (const name of [
      "summary_completion",
      "summary_privacy",
      "summary_explicit_correction",
    ])
      db.exec(`drop trigger ${name}`);
    for (const name of [
      "summary_state",
      "summary_control",
      "summary_disposition",
      "summary_item_disposition",
      "summary_attempt",
      "summary_spend",
      "summary_suppression",
    ])
      db.exec(`drop table ${name}`);
  })();
}
