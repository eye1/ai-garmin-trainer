import {
  chmodSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { deriveActivitySplitHeartRates } from "../src/lib/db/split-heart-rate-repository";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  anchorTime,
  populate,
  recipe,
  verify,
} from "../scripts/desktop/smoke_recipe";

function scratch() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "smoke-recipe-test-")));
  chmodSync(root, 0o700);
  return root;
}
function logical(db: Database.Database) {
  return [
    "trainer_profile",
    "app_metadata",
    "conversation",
    "message",
    "activity",
    "daily_health",
  ].map((table) => db.prepare(`select * from ${table} order by 1`).all());
}
afterEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
});

describe("finite representative authored smoke recipe", () => {
  it("creates the exclusive snow paging variant without changing the default", () => {
    const root = scratch();
    expect(() =>
      recipe(root, `smoke-input-${randomUUID()}`, "2026-11-01", true, true),
    ).toThrow();
    const result = recipe(
      root,
      `smoke-input-${randomUUID()}`,
      "2026-11-01",
      false,
      true,
    );
    expect(result).toMatchObject({
      syntheticVariant: "snow-navigation",
      activities: 114,
    });
    const db = new Database(result.path, { readonly: true });
    try {
      expect(
        db
          .prepare(
            "select count(*) as n from activity where garmin_id like 'snow-page-%'",
          )
          .get(),
      ).toEqual({ n: 100 });
      expect(
        db
          .prepare(
            "select a.sport, a.distance_meters as session, s.distance_meters as runs from activity a join activity_split_summary s on s.garmin_id = a.garmin_id where a.garmin_id = 'snow-page-099' and s.split_type = 'SKI_RUN_SPLIT'",
          )
          .get(),
      ).toEqual({ sport: "resort_skiing", session: 9000, runs: 1234 });
    } finally {
      db.close();
    }
  });
  it("is logically deterministic across fresh private outputs and timezone/clock boundaries", () => {
    const root = scratch();
    const first = recipe(root, `smoke-input-${randomUUID()}`, "2026-11-01");
    const second = recipe(root, `smoke-input-${randomUUID()}`, "2026-11-01");
    const a = new Database(first.path, { readonly: true });
    const b = new Database(second.path, { readonly: true });
    try {
      expect(logical(a)).toEqual(logical(b));
      expect(first).toMatchObject({
        recipeVersion: 1,
        anchor: "2026-11-01",
        healthDays: 20,
        activities: 14,
        integrity: "ok",
        coverage: "ok",
      });
      expect(
        a
          .prepare(
            "select min(date) as oldest,max(date) as newest from daily_health",
          )
          .get(),
      ).toEqual({ oldest: "2026-10-12", newest: "2026-11-01" });
      expect(
        a
          .prepare(
            "select count(*) as n from daily_health where date='2026-10-22'",
          )
          .get(),
      ).toEqual({ n: 0 });
      expect(
        a
          .prepare(
            "select sleep_minutes,steps from daily_health where date='2026-10-23'",
          )
          .get(),
      ).toEqual({ sleep_minutes: null, steps: 6990 });
      expect(
        a
          .prepare(
            "select steps,intensity_minutes from daily_health where date='2026-10-24'",
          )
          .get(),
      ).toEqual({ steps: 0, intensity_minutes: 0 });
      expect(
        a
          .prepare(
            "select resting_calories, active_calories, total_calories, calories from daily_health where date between '2026-10-19' and '2026-10-25' order by date",
          )
          .all(),
      ).toEqual([
        {
          resting_calories: 1700,
          active_calories: 400,
          total_calories: 2100,
          calories: 2100,
        },
        {
          resting_calories: 1700,
          active_calories: 400,
          total_calories: null,
          calories: null,
        },
        {
          resting_calories: null,
          active_calories: null,
          total_calories: null,
          calories: 1800,
        },
        {
          resting_calories: 1700,
          active_calories: null,
          total_calories: 1900,
          calories: null,
        },
        {
          resting_calories: 0,
          active_calories: 0,
          total_calories: 0,
          calories: 2100,
        },
        {
          resting_calories: 1700,
          active_calories: 400,
          total_calories: 2150,
          calories: 2100,
        },
      ]);
      expect(statSync(first.path).mode & 0o777).toBe(0o600);
      expect(statSync(join(first.path, "..")).mode & 0o777).toBe(0o700);
    } finally {
      a.close();
      b.close();
    }
    for (const anchor of ["2024-02-29", "2026-03-29", "2026-12-31"])
      expect(new Date(anchorTime(anchor)).toISOString().slice(0, 10)).toBe(
        anchor,
      );
    for (const invalid of [
      "2026-02-30",
      "2026-13-01",
      "2026-1-01",
      "not a date",
    ])
      expect(() => anchorTime(invalid)).toThrow();
  });

  it("authors an opt-in empty-chat variant without changing default history or normalized coverage", () => {
    const root = scratch();
    const baseline = recipe(root, `smoke-input-${randomUUID()}`, "2026-11-01");
    const empty = recipe(
      root,
      `smoke-input-${randomUUID()}`,
      "2026-11-01",
      true,
    );
    const original = new Database(baseline.path, { readonly: true });
    const copy = new Database(empty.path, { readonly: true });
    try {
      expect(empty).toMatchObject({
        syntheticVariant: "empty-chat",
        activities: 14,
        healthDays: 20,
      });
      expect(verify(copy, "private").coverage).toBe("ok");
      expect(
        copy.prepare("select count(*) as n from conversation").get(),
      ).toEqual({ n: 0 });
      expect(copy.prepare("select count(*) as n from message").get()).toEqual({
        n: 0,
      });
      for (const table of ["trainer_profile", "activity", "daily_health"])
        expect(copy.prepare(`select * from ${table} order by 1`).all()).toEqual(
          original.prepare(`select * from ${table} order by 1`).all(),
        );
      expect(
        original.prepare("select count(*) as n from conversation").get(),
      ).toEqual({ n: 3 });
      expect(
        original.prepare("select count(*) as n from message").get(),
      ).toEqual({ n: 12 });
      expect(verify(original, "synthetic").coverage).toBe("ok");
      expect(statSync(empty.path).mode & 0o777).toBe(0o600);
    } finally {
      original.close();
      copy.close();
    }
  });

  it("is read by the existing conversation repository with distinct list/history ordering", async () => {
    const output = recipe(
      scratch(),
      `smoke-input-${randomUUID()}`,
      "2026-11-01",
    );
    const db = new Database(output.path, { readonly: true });
    vi.doMock("../src/lib/db/connection", () => ({ getDatabase: () => db }));
    const repository = await import("../src/lib/db/conversation-repository");
    try {
      const chats = repository.listConversations();
      expect(chats.map((chat) => chat.id)).toEqual([
        "default",
        "synthetic-chat-1",
        "synthetic-chat-2",
      ]);
      expect(new Set(chats.map((chat) => chat.title)).size).toBe(3);
      expect(repository.getConversation("synthetic-chat-1")?.createdAt).toEqual(
        new Date(anchorTime("2026-10-31")),
      );
      const turns = repository.listRecentChatMessages("default");
      expect(turns.map((turn) => turn.role)).toEqual([
        "user",
        "assistant",
        "user",
        "assistant",
      ]);
      expect(turns.map((turn) => turn.id)).toEqual(
        [0, 1, 2, 3].map((index) => `synthetic-turn-0-${index}`),
      );
    } finally {
      db.close();
      vi.doUnmock("../src/lib/db/connection");
    }
  });

  it("refuses inadequate, malformed, orphaned, future-schema, foreign-class and trigger inputs", () => {
    const mutations = [
      "update daily_health set steps='not numeric'",
      "update daily_health set hrv_ms=1e999",
      "delete from daily_health",
      "delete from activity",
      "delete from conversation",
      "update message set created_at=1",
      "update trainer_profile set goals_json='{}'",
      "update trainer_profile set preferences_json='[]'",
      "update message set conversation_id='orphan'",
      "update daily_health set date='2026-02-30' where date=(select min(date) from daily_health)",
      "update app_metadata set value='999' where key='schema_version'",
      "insert into app_metadata values ('unexpected','private',0)",
      "create trigger unexpected after insert on activity begin select 1; end",
      "insert into user(id,email,created_at,updated_at) values ('private','forbidden@example.invalid',0,0)",
    ];
    for (const mutation of mutations) {
      const db = new Database(":memory:");
      try {
        populate(db, "2026-11-01");
        db.exec(mutation);
        expect(() => verify(db, "synthetic"), mutation).toThrow();
      } finally {
        db.close();
      }
    }
    const db = new Database(":memory:");
    try {
      populate(db, "2026-11-01");
      expect(() => verify(db, "private")).toThrow();
      db.exec("delete from message;delete from conversation");
      expect(verify(db, "private").coverage).toBe("ok");
    } finally {
      db.close();
    }
  });

  it("preserves legitimate fractional imported duration/average-HR without accepting fractional counters or nonnumeric metrics", () => {
    const db = new Database(":memory:");
    try {
      populate(db, "2026-11-01");
      db.exec(
        "delete from message;delete from conversation;update activity set duration_sec=123.5,avg_heart_rate=130.25",
      );
      expect(verify(db, "private").coverage).toBe("ok");
      expect(
        db
          .prepare("select duration_sec,avg_heart_rate from activity limit 1")
          .get(),
      ).toEqual({ duration_sec: 123.5, avg_heart_rate: 130.25 });
      db.exec("update daily_health set steps=1.25");
      expect(() => verify(db, "private")).toThrow("Nonnumeric/nonfinite");
      db.exec(
        "update daily_health set steps=100;update activity set avg_heart_rate='not numeric'",
      );
      expect(() => verify(db, "private")).toThrow("Nonnumeric/nonfinite");
    } finally {
      db.close();
    }
  });

  it("publishes exclusively and refuses escaping/public/aliased/reused roots", () => {
    const root = scratch(),
      name = `smoke-input-${randomUUID()}`;
    const output = recipe(root, name, "2026-11-01");
    expect(() => recipe(root, name, "2026-11-01")).toThrow();
    const alias = join(root, "alias");
    symlinkSync(root, alias);
    for (const bad of [alias, ".", join(root, "missing")])
      expect(() => recipe(bad, name, "2026-11-01")).toThrow();
    for (const bad of ["../escape", "ordinary", "/absolute"])
      expect(() => recipe(root, bad, "2026-11-01")).toThrow();
    linkSync(output.path, join(root, "hardlink"));
    expect(() => recipe(root, name, "2026-11-01")).toThrow();
    chmodSync(root, 0o755);
    expect(() =>
      recipe(root, `smoke-input-${randomUUID()}`, "2026-11-01"),
    ).toThrow();
  });

  it("authors mixed populated, zero and gap additional-Garmin evidence for Health and Activity", () => {
    const db = new Database(":memory:");
    try {
      populate(db, "2026-11-01");
      expect(verify(db, "synthetic").coverage).toBe("ok");
      const one = (sql: string) => db.prepare(sql).get();
      expect(
        one(
          "select weekly_avg_ms as w, baseline_balanced_low_ms as lo, baseline_balanced_upper_ms as hi from daily_hrv_detail where date='2026-11-01'",
        ),
      ).toEqual({ w: 46, lo: 40, hi: 55 });
      expect(
        one(
          "select baseline_balanced_upper_ms as hi from daily_hrv_detail where date='2026-10-29'",
        ),
      ).toEqual({ hi: null });
      expect(
        one(
          "select count(*) as n from daily_hrv_detail where date='2026-10-28'",
        ),
      ).toEqual({ n: 0 });
      expect(
        one(
          "select medium_seconds as m, high_seconds as h from daily_stress where date='2026-11-01'",
        ),
      ).toEqual({ m: 0, h: 3600 });
      expect(
        one(
          "select high_seconds as h from daily_stress where date='2026-10-31'",
        ),
      ).toEqual({ h: null });
      expect(
        one(
          "select charged, drained from daily_body_battery where date='2026-11-01'",
        ),
      ).toEqual({ charged: 0, drained: null });
      expect(one("select count(*) as n from vo2_max_reading")).toEqual({
        n: 4,
      });
      expect(
        db
          .prepare(
            "select distinct status from garmin_data_coverage order by status",
          )
          .all(),
      ).toEqual([
        { status: "empty" },
        { status: "failed" },
        { status: "populated" },
        { status: "unavailable" },
      ]);
      expect(
        db
          .prepare(
            "select lap_number as lap, sum(seconds) as total from activity_lap_hr_zone_time where garmin_id='synthetic-run' group by lap_number order by lap_number",
          )
          .all(),
      ).toEqual([
        { lap: 1, total: 600 },
        { lap: 2, total: 600 },
        { lap: 4, total: 0 },
      ]);
      expect(
        one(
          "select body_battery_delta as d, fit_avg_cadence_cpm as c from activity_extra_metrics where garmin_id='synthetic-run'",
        ),
      ).toEqual({ d: -9, c: 81.5 });
      expect(
        one(
          "select split_count as n from activity_split_summary where split_type='SKI_RUN_SPLIT'",
        ),
      ).toEqual({ n: 12 });
      expect(
        one(
          "select count(*) as n from activity_snow_split where split_type='run'",
        ),
      ).toEqual({ n: 7 });
      const anchor = db
        .prepare(
          "select a.started_at, p.timestamp from activity a join activity_stream_point p on p.garmin_id=a.garmin_id where a.garmin_id='synthetic-snow' and p.elapsed_sec=0",
        )
        .get() as { started_at: number; timestamp: string };
      expect(anchor.timestamp).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(Date.parse(anchor.timestamp.replace(" ", "T") + "Z")).toBe(
        anchor.started_at,
      );
      expect(
        db
          .prepare(
            "select distinct source from activity_hr_zone_time where garmin_id='synthetic-snow'",
          )
          .all(),
      ).toEqual([{ source: "garmin_mcp" }]);
      expect(
        deriveActivitySplitHeartRates(db, "synthetic-snow-unproven")[0]
          .heartRate.unavailableReason,
      ).toBe("unproven-sample-timezone");
      expect(
        deriveActivitySplitHeartRates(db, "synthetic-snow-preserved").map(
          (s) => [
            s.heartRate.avgHeartRate,
            s.heartRate.unavailableReason,
            s.heartRate.zones.unavailableReason,
          ],
        ),
      ).toEqual([
        [120, null, "missing-zone-boundaries"],
        [null, "no-window-samples", "heart-rate-unavailable"],
        [null, "invalid-window", "heart-rate-unavailable"],
      ]);
      const derived = deriveActivitySplitHeartRates(db, "synthetic-snow")
        .filter((split) => split.splitType === "run")
        .map((split) => [
          split.splitKey,
          split.heartRate.avgHeartRate === null
            ? null
            : Math.round(split.heartRate.avgHeartRate),
          split.heartRate.zones.buckets?.map((bucket) => bucket.seconds) ??
            null,
        ]);
      expect(derived).toEqual([
        ["index:2", 154, [0, 0, 40, 50, 70, 0]],
        ["index:4", null, null],
        ["index:5", 144, [0, 0, 100, 0, 115, 0]],
      ]);
      expect(
        one(
          "select count(*) as n from activity_lap where garmin_id like 'synthetic-snow%'",
        ),
      ).toEqual({ n: 15 });
      expect(
        db
          .prepare(
            "select status from garmin_data_coverage where subject_id = 'synthetic-snow-preserved'",
          )
          .get(),
      ).toEqual({ status: "failed" });
      expect(
        db
          .prepare(
            "select reason from garmin_data_coverage where subject_id = 'synthetic-snow-unsupported'",
          )
          .get(),
      ).toEqual({ reason: "unsupported-sport" });
      expect(
        db
          .prepare(
            "select count(*) as n from garmin_data_coverage where subject_id = 'synthetic-snow-unknown'",
          )
          .get(),
      ).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
});
