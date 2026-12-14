import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Account,
  accountApi,
  activityRow,
  addDays,
  fitFor,
  newAccount,
} from "./official-api-fixture";
import { skipDiskSync } from "./skip-disk-sync";

const NOW = new Date("2026-09-21T12:00:00Z");
let directory: string;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "official-composed-"));
  vi.stubEnv("DATABASE_PATH", join(directory, "test.sqlite"));
  vi.stubEnv("TZ", "UTC");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.resetModules();
  await skipDiskSync();
});
afterEach(async () => {
  const { getDatabase } = await import("../src/lib/db/connection");
  getDatabase().close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

async function harness(
  account: Account,
  options: { limit?: string; beforeCreateReader?: () => void } = {},
) {
  const activityDetails =
    await import("../src/lib/db/activity-detail-repository");
  const activities = await import("../src/lib/db/activity-repository");
  const athleteBaseline =
    await import("../src/lib/db/athlete-baseline-repository");
  const bodyMetrics = await import("../src/lib/db/body-metrics-repository");
  const dailyHealth = await import("../src/lib/db/daily-health-repository");
  const rawPayloads = await import("../src/lib/db/raw-payload-repository");
  const syncState = await import("../src/lib/db/sync-state-repository");
  const extraRepo = await import("../src/lib/db/extra-data-repository");
  const local = await import("../src/lib/local-data/composition");
  const { createGarminImports } = await import("../src/lib/garmin/sync-import");
  const { createOfficialReader } =
    await import("../src/lib/garmin/official-reader");
  const api = accountApi(account);
  const readers: Array<ReturnType<typeof createOfficialReader>> = [];
  const archived: Array<{ sourceTool: string; subjectId: string }> = [];
  const saveCheckpoints = vi.fn(syncState.saveCheckpoints);
  const imports = createGarminImports({
    historyStartDate: () => options.limit,
    clock: () => new Date(),
    wait: async () => undefined,
    createReader: (control) => {
      options.beforeCreateReader?.();
      const reader = createOfficialReader({
        control,
        apiKey: () => "synthetic-key",
        fetch: api.fetch,
        clock: () => new Date(),
        archive: (entry) => {
          archived.push(entry);
          rawPayloads.upsertGarminRawPayload(entry);
        },
      });
      readers.push(reader);
      return reader;
    },
    store: {
      dataCounts: local.dataCounts,
      healthHistoryBounds: dailyHealth.healthHistoryBounds,
      finishSyncRun: syncState.finishSyncRun,
      getCheckpoint: syncState.getCheckpoint,
      getGarminAthleteBaseline: local.getGarminAthleteBaseline,
      getGarminBodyMetrics: local.getGarminBodyMetrics,
      listActivityIdsNeedingDetail:
        activityDetails.listActivityIdsNeedingDetail,
      listDailyHealthMissingGapDates:
        dailyHealth.listDailyHealthMissingGapDates,
      listDailyHealthRepairCandidateDates:
        dailyHealth.listDailyHealthRepairCandidateDates,
      listDailyHealthIntensityRepairCandidateDates:
        dailyHealth.listDailyHealthIntensityRepairCandidateDates,
      listDailyHealthTrailingCandidateDates:
        dailyHealth.listDailyHealthTrailingCandidateDates,
      listStoredDailyHealthDates: dailyHealth.listStoredDailyHealthDates,
      listActivityIdsNeedingEffortBackfill:
        activities.listActivityIdsNeedingEffortBackfill,
      listRecentActivities: local.listRecentActivities,
      recordActivityDetailAttempt: activityDetails.recordActivityDetailAttempt,
      recordGarminAthleteBaselineFailure:
        athleteBaseline.recordGarminAthleteBaselineFailure,
      recordGarminBodyMetricsFailure:
        bodyMetrics.recordGarminBodyMetricsFailure,
      recordSyncRun: syncState.recordSyncRun,
      saveCheckpoints,
      upsertActivities: activities.upsertActivities,
      upsertActivityDetail: activityDetails.upsertActivityDetail,
      upsertActivityHrZoneTime: activityDetails.upsertActivityHrZoneTime,
      replaceTrimmedActivityDetail:
        activityDetails.replaceTrimmedActivityDetail,
      upsertDailyHealth: dailyHealth.upsertDailyHealth,
      upsertDailyExtras: (days) => extraRepo.upsertDailyExtras(days),
      upsertActivityListExtras: (items) =>
        extraRepo.upsertActivityListExtras(items),
      upsertFitActivityExtras: (garminId, extras) =>
        extraRepo.upsertFitActivityExtras(garminId, extras),
      recordExtraCoverage: (entries) => extraRepo.recordExtraCoverage(entries),
      writeGarminAthleteBaselineRefresh:
        athleteBaseline.writeGarminAthleteBaselineRefresh,
      writeGarminBodyMetricsRefresh: bodyMetrics.writeGarminBodyMetricsRefresh,
      getDetailAvailability: (id) =>
        local.getActivityDetailForAnalytics(id).availability,
    },
  });
  const { getDatabase } = await import("../src/lib/db/connection");
  const { FRESHNESS_CHECKPOINT } =
    await import("../src/lib/garmin/latest-policy");
  const { normalizeDailyHealthRow: normalizeDailyHealth } =
    await import("./garmin-reader-fake");
  return {
    api,
    imports,
    readers,
    archived,
    athleteBaseline,
    bodyMetrics,
    dailyHealth,
    syncState,
    db: getDatabase(),
    FRESHNESS_CHECKPOINT,
    normalizeDailyHealth,
    saveCheckpoints,
  };
}
function populate(account: Account) {
  for (let i = 0; i < 21; i += 1)
    account.days.set(addDays("2026-08-31", i), { hours: 24, steps: 5000 + i });
  account.activities.push(
    activityRow(9001, "2026-09-18 07:00:00", {
      hrTimeInZone_1: 60,
      hrTimeInZone_2: 120,
      hrTimeInZone_3: 180,
      hrTimeInZone_4: 240,
      hrTimeInZone_5: 300,
    }),
    activityRow(9002, "2026-09-20 18:30:00"),
  );
  account.files.set(
    "9001",
    fitFor({
      sessionZones: [0, 10, 20, 30, 40, 50],
      highBoundaries: [100, 115, 130, 145, 160, 175],
      zonesTarget: { max: 190 },
    }),
  );
  account.files.set(
    "9002",
    fitFor({ highBoundaries: [100, 115, 130, 145, 160, 175] }),
  );
  account.weighIns.push({ calendarDate: "2026-09-10", grams: 70_200 });
}

describe("official reader composed with import and SQLite", () => {
  it("force-refreshes an already stored paused and trimmed activity as one replacement", async () => {
    const account = newAccount();
    const startedAt = new Date("2026-09-20T07:00:00Z");
    const row = activityRow(9049, "2026-09-20 09:00:00", {
      startTimeGMT: "2026-09-20 07:00:00",
      elapsedDuration: 4285,
      duration: 2742,
      activityType: { typeKey: "walking" },
    });
    account.activities.push(row);
    account.files.set(
      "9049",
      fitFor({
        startedAt,
        records: [0, 3, 2413, 3954, 3958, 4110, 4285].map((at) => ({
          at,
          hr: 120,
          speedMmps: at > 3958 ? 14778 : 1300,
        })),
        laps: [
          { index: 0, startOffset: 0, elapsedMs: 2000000 },
          { index: 1, startOffset: 2000, elapsedMs: 2200000 },
          { index: 2, startOffset: 4200, elapsedMs: 86000 },
        ],
        sessionCadence: { avg: 78 },
        sessionZones: [0, 10, 20, 2000, 40, 50],
        highBoundaries: [100, 115, 130, 145, 160, 175],
        lapZoneMessages: [{ reference: 1, seconds: [0, 60, 120, 60, 0, 0] }],
        snowSplits: [
          { index: 0, type: 0, start: 4110, end: 4285, elapsedMs: 175000 },
        ],
      }),
    );
    const h = await harness(account);
    expect(
      await h.imports.runGarminSync(undefined, { intent: "latest" }),
    ).toMatchObject({ status: "completed", detailsProcessed: 1 });
    const stream = () =>
      h.db
        .prepare(
          "select elapsed_sec, speed_mps from activity_stream_point where garmin_id = '9049' order by elapsed_sec",
        )
        .all();
    const coverage = () =>
      h.db
        .prepare(
          "select status, reason from garmin_data_coverage where subject_id = '9049' and data_group in ('lap_hr_zones','snow_run_lift_splits') order by data_group",
        )
        .all();
    const snapshot = () => [
      stream(),
      coverage(),
      ...[
        "activity_lap",
        "activity_detail_availability",
        "activity_hr_zone_time",
        "activity_snow_split",
        "activity_extra_metrics",
        "activity_lap_hr_zone_time",
      ].map((table) =>
        h.db.prepare(`select * from ${table} where garmin_id='9049'`).all(),
      ),
    ];
    expect(stream()).toHaveLength(7);
    expect(
      h.db
        .prepare(
          "select source from activity_hr_zone_time where garmin_id='9049' limit 1",
        )
        .get(),
    ).toEqual({ source: "garmin_official_fit" });
    account.activitySummaries.set("9049", {
      activityId: 9049,
      summaryDTO: {
        startTimeGMT: "2026-09-20T07:00:00.000",
        elapsedDuration: 3958,
        duration: 2415,
        distance: 2860,
      },
    });
    const before = snapshot();
    h.db.exec(
      "create trigger refuse_zone before insert on activity_hr_zone_time begin select raise(abort, 'authored write failure'); end",
    );
    expect(
      await h.imports.backfillActivityDetail("9049", { force: true }),
    ).toMatchObject({ status: "failed", preservedPrevious: true });
    expect(snapshot()).toEqual(before);
    h.db.exec("drop trigger refuse_zone");
    expect(
      await h.imports.backfillActivityDetail("9049", { force: true }),
    ).toMatchObject({ status: "completed", recordCount: 5, lapCount: 2 });
    expect(stream()).toEqual(
      [0, 3, 2413, 3954, 3958].map((elapsed_sec) => ({
        elapsed_sec,
        speed_mps: 1.3,
      })),
    );
    expect(coverage()).toEqual(
      Array(2).fill({ status: "unavailable", reason: "activity-trimmed" }),
    );
    expect(
      h.db
        .prepare(
          "select count(*) as n from activity_lap_hr_zone_time where garmin_id='9049'",
        )
        .get(),
    ).toEqual({ n: 0 });
    expect(
      h.db
        .prepare(
          "select count(*) as n from activity_snow_split where garmin_id='9049'",
        )
        .get(),
    ).toEqual({ n: 0 });
    expect(
      h.db
        .prepare(
          "select distinct source,source_total_seconds from activity_hr_zone_time where garmin_id='9049'",
        )
        .all(),
    ).toEqual([
      { source: "garmin_official_estimate", source_total_seconds: 7 },
    ]);
    expect(h.api.count("/activity-service/activity/9049")).toBe(2);
    const details = h.db
      .prepare(
        "select payload_json from garmin_raw_payload where source_tool='official_activity_fit' and subject_id='9049'",
      )
      .all() as { payload_json: string }[];
    expect(details).toHaveLength(1);
    expect(JSON.parse(details[0].payload_json).records).toHaveLength(7);
  });

  it("unlocks hourly latest after complete paused history, retries transient failures hourly, and never retries cancellation", async () => {
    const account = newAccount();
    populate(account);
    const h = await harness(account, { limit: "2026-09-01" });
    expect(await h.imports.runAutoSync()).toBeNull();
    expect(h.api.requests).toHaveLength(0);
    await h.imports.runGarminSync(undefined, {
      intent: "latest",
      interactive: true,
    });
    expect(await h.imports.runAutoSync()).toBeNull();
    const history = await h.imports.runGarminSync(undefined, {
      intent: "history",
      interactive: true,
    });
    expect(history.status).toBe("completed");
    expect(h.imports.syncSummary().sync.historical.state).toBe("complete");
    const keys = ["garmin_history_v1", "garmin_discovery_v1"];
    const pausedHistory = {
      ...JSON.parse(h.syncState.getCheckpoint(keys[0])!),
      outcome: "cancelled",
    };
    const discovery = JSON.parse(h.syncState.getCheckpoint(keys[1])!);
    h.syncState.saveCheckpoints([
      [keys[0], JSON.stringify(pausedHistory)],
      [
        keys[1],
        JSON.stringify({
          ...discovery,
          operation: { ...discovery.operation, outcome: "budget-limited" },
        }),
      ],
    ]);
    expect(h.imports.syncSummary().sync.historical).toMatchObject({
      state: "complete",
      action: null,
    });
    const before = keys.map(h.syncState.getCheckpoint);
    vi.setSystemTime(new Date(NOW.getTime() + 3_599_999));
    expect(await h.imports.runAutoSync()).toBeNull();
    vi.setSystemTime(new Date(NOW.getTime() + 3_600_000));
    const pending = h.imports.runAutoSync();
    expect(await h.imports.runAutoSync()).toBeNull();
    expect(await pending).toMatchObject({
      status: "completed",
      intent: "latest",
    });
    expect(keys.map(h.syncState.getCheckpoint)).toEqual(before);
    const count = h.api.requests.length;
    expect(await h.imports.runAutoSync()).toBeNull();
    expect(h.api.requests).toHaveLength(count);
    vi.setSystemTime(new Date(NOW.getTime() + 8 * 3_600_000));
    const active = h.imports.runAutoSync();
    expect(h.imports.requestCancel()).toBe(true);
    expect(await active).toMatchObject({ status: "cancelled" });
    const cancelledCount = h.api.requests.length;
    vi.setSystemTime(new Date(NOW.getTime() + 24 * 3_600_000));
    expect(await h.imports.runAutoSync()).toBeNull();
    expect(h.api.requests).toHaveLength(cancelledCount);
    await h.imports.runGarminSync(undefined, {
      intent: "latest",
      interactive: true,
    });
    vi.setSystemTime(new Date(NOW.getTime() + 25 * 3_600_000));
    account.failPaths.set("activities", 429);
    expect(await h.imports.runAutoSync()).toMatchObject({
      status: "failed",
      stopReason: "rate-limit",
    });
    const failedCount = h.api.requests.length;
    const atHour = (hour: number) => new Date(NOW.getTime() + hour * 3_600_000);
    expect(h.imports.syncSummaryWithAutoSync().autoSync).toEqual({
      state: "scheduled",
      due: false,
      retry: true,
      nextDueAt: atHour(26).toISOString(),
    });
    vi.setSystemTime(atHour(26).getTime() - 1);
    expect(await h.imports.runAutoSync()).toBeNull();
    expect(h.api.requests).toHaveLength(failedCount);
    vi.setSystemTime(atHour(26));
    expect(await h.imports.runAutoSync()).toMatchObject({
      status: "failed",
      stopReason: "rate-limit",
    });
    expect(h.imports.syncSummaryWithAutoSync().autoSync).toEqual({
      state: "scheduled",
      due: false,
      retry: true,
      nextDueAt: atHour(27).toISOString(),
    });
    expect(await h.imports.runAutoSync()).toBeNull();
    account.failPaths.delete("activities");
    vi.setSystemTime(atHour(27));
    expect(await h.imports.runAutoSync()).toMatchObject({
      status: "completed",
      intent: "latest",
    });
    expect(h.imports.syncSummaryWithAutoSync().autoSync).toEqual({
      state: "scheduled",
      due: false,
      nextDueAt: atHour(28).toISOString(),
    });
    expect(await h.imports.runAutoSync()).toBeNull();
    expect(keys.map(h.syncState.getCheckpoint)).toEqual(before);
    expect(h.db.prepare("pragma integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(h.db.prepare("pragma foreign_key_check").all()).toEqual([]);
  });
  it("schedules a new hourly retry for errors thrown before the latest checkpoint is replaced", async () => {
    const account = newAccount();
    populate(account);
    const beforeCreateReader = vi.fn();
    const h = await harness(account, {
      limit: "2026-09-01",
      beforeCreateReader,
    });
    expect(
      await h.imports.runGarminSync(undefined, {
        intent: "history",
        interactive: true,
      }),
    ).toMatchObject({ status: "completed" });
    const atHour = (hour: number) => new Date(NOW.getTime() + hour * 3_600_000);
    for (const [hour, message, stopReason] of [
      [1, "network unavailable", "network"],
      [2, "request timed out", "request-timeout"],
    ] as const) {
      beforeCreateReader.mockImplementationOnce(() => {
        throw new Error(message);
      });
      vi.setSystemTime(atHour(hour));
      await expect(h.imports.runAutoSync()).rejects.toThrow(message);
      const summary = h.imports.syncSummaryWithAutoSync();
      expect(summary.sync.operation).toMatchObject({
        outcome: "failed",
        stopReason,
      });
      expect(summary.autoSync).toEqual({
        state: "scheduled",
        due: false,
        retry: true,
        nextDueAt: atHour(hour + 1).toISOString(),
      });
      expect(await h.imports.runAutoSync()).toBeNull();
    }
  });
  it("imports activities, health, body facts and required details with official provenance", async () => {
    const account = newAccount();
    populate(account);
    const h = await harness(account, { limit: "2026-09-01" });
    const result = await h.imports.runGarminSync(undefined, {
      intent: "latest",
    });
    expect(result).toMatchObject({
      status: "completed",
      detailsRemaining: 0,
      detailsProcessed: 2,
      detailsFailed: 0,
    });
    expect(h.db.prepare("pragma integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(h.db.prepare("pragma foreign_key_check").all()).toEqual([]);
    expect(h.db.prepare("select count(*) as n from activity").get()).toEqual({
      n: 2,
    });
    const health = h.db
      .prepare(
        "select date, steps, sleep_minutes as sleep, hrv_ms as hrv, availability from daily_health order by date",
      )
      .all() as Array<Record<string, unknown>>;
    expect(health.length).toBeGreaterThanOrEqual(14);
    expect(health.at(-1)).toMatchObject({ date: "2026-09-21" });
    expect(health.find((row) => row.date === "2026-09-19")).toMatchObject({
      steps: 5019,
      sleep: 450,
      hrv: 55,
    });
    const zones = h.db
      .prepare(
        "select garmin_id as id, zone, seconds, source from activity_hr_zone_time order by garmin_id, zone",
      )
      .all() as Array<{
      id: string;
      zone: number;
      seconds: number;
      source: string;
    }>;
    expect(
      zones.filter((z) => z.id === "9001").map((z) => [z.seconds, z.source]),
    ).toEqual([10, 20, 30, 40, 50].map((s) => [s, "garmin_official_fit"]));
    expect(
      h.db.prepare("select count(*) as n from activity_stream_point").get(),
    ).toEqual({ n: 6 });
    expect(h.athleteBaseline.getGarminAthleteBaseline()).toMatchObject({
      source: "garmin_official",
      values: {
        configuredMaxHeartRateBpm: 188,
        availableTrainingDays: ["monday", "wednesday"],
      },
    });
    expect(h.bodyMetrics.getGarminBodyMetrics()).toMatchObject({
      source: "garmin_official",
      values: { weightKg: 70.2 },
    });
    expect(
      h.archived.every((entry) => entry.sourceTool.startsWith("official_")),
    ).toBe(true);
    const stored = JSON.stringify(
      h.db
        .prepare("select payload_json, payload_text from garmin_raw_payload")
        .all(),
    );
    expect(stored).not.toMatch(/signature|ApiKey|synthetic-key/);
    expect(
      h.api.requests.some((r) => r.query.limit && Number(r.query.limit) > 200),
    ).toBe(false);
  });

  it("finalizes only whole ended days by coverage, never fabricating upload evidence, and skips settled days on repeat", async () => {
    const account = newAccount();
    populate(account);
    account.days.set("2026-09-19", { hours: 14 });
    const h = await harness(account, { limit: "2026-09-01" });
    await h.imports.runGarminSync(undefined, { intent: "latest" });
    const fresh = JSON.parse(
      h.syncState.getCheckpoint(h.FRESHNESS_CHECKPOINT)!,
    );
    expect(fresh.days["2026-09-18"]).toMatchObject({
      source: "coverage",
      final: true,
      coverage: "full",
    });
    expect(fresh.days["2026-09-19"]).toMatchObject({
      final: false,
      coverage: "partial",
      reason: "ends-before-midnight",
    });
    expect(fresh.days["2026-09-21"]).toMatchObject({ final: false });
    expect(JSON.stringify(fresh)).not.toMatch(/primaryId|uploadedAt/);
    const before = h.api.requests.length;
    const detailBefore = h.api.requests.filter((r) =>
      r.path.includes("download-service"),
    ).length;
    await h.imports.runGarminSync(undefined, { intent: "latest" });
    const second = h.api.requests.slice(before);
    const summaryRanges = second.filter((r) =>
      r.path.endsWith("dailysummaries"),
    );
    expect(summaryRanges.length).toBeGreaterThan(0);
    for (const { query } of summaryRanges)
      expect(query.startDate >= "2026-09-19").toBe(true);
    const repeated = second.filter((r) => r.path.includes("download-service"));
    expect(repeated.map((r) => r.path)).toEqual([
      "/download-service/files/activity/9002",
    ]);
    expect(detailBefore).toBe(2);
  });

  it("is idempotent on repeat: counts and normalized facts are unchanged", async () => {
    const account = newAccount();
    populate(account);
    const h = await harness(account, { limit: "2026-09-01" });
    await h.imports.runGarminSync(undefined, { intent: "latest" });
    const snapshot = () =>
      JSON.stringify([
        h.db.prepare("select * from daily_health order by date").all(),
        h.db
          .prepare(
            "select garmin_id, name, started_at, duration_sec from activity order by garmin_id",
          )
          .all(),
        h.db
          .prepare(
            "select garmin_id, zone, seconds from activity_hr_zone_time order by 1, 2",
          )
          .all(),
        h.db.prepare("select count(*) from activity_stream_point").all(),
      ]);
    const first = snapshot();
    await h.imports.runGarminSync(undefined, { intent: "latest" });
    expect(snapshot()).toBe(first);
  });

  it("preserves good prior facts when a source read fails or reports emptiness", async () => {
    const account = newAccount();
    populate(account);
    const h = await harness(account, { limit: "2026-09-01" });
    await h.imports.runGarminSync(undefined, { intent: "latest" });
    const before = h.db
      .prepare(
        "select steps, sleep_minutes from daily_health where date = '2026-09-19'",
      )
      .get();
    account.days.set("2026-09-19", { hours: 0 });
    account.failPaths.set("activities", 500);
    const result = await h.imports.runGarminSync(undefined, {
      intent: "latest",
    });
    expect(result.status).toBe("failed");
    expect(
      h.db
        .prepare(
          "select steps, sleep_minutes from daily_health where date = '2026-09-19'",
        )
        .get(),
    ).toEqual(before);
    expect(h.db.prepare("select count(*) as n from activity").get()).toEqual({
      n: 2,
    });
    expect(h.bodyMetrics.getGarminBodyMetrics().values.weightKg).toBe(70.2);
  });

  it("transitions legacy MCP state: recent 14 and non-final rechecked, older finals kept as legacy, other data untouched", async () => {
    const account = newAccount();
    populate(account);
    const h = await harness(account, { limit: "2026-09-01" });
    h.dailyHealth.upsertDailyHealth([
      h.normalizeDailyHealth("2026-09-02", {
        summary: { movement: { steps: { value: 1111 } } },
      }),
      h.normalizeDailyHealth("2026-09-18", {
        summary: { movement: { steps: { value: 2222 } } },
      }),
    ]);
    const download = (final: boolean) => ({
      source: "download",
      final,
      downloadedAt: "2026-09-19T06:00:00.000Z",
      dayEndedAt: "2026-09-18T00:00:00.000Z",
      primaryId: final ? "w" : null,
      uploadedAt: final ? "2026-09-19T00:00:00.000Z" : null,
    });
    h.syncState.saveCheckpoints([
      [
        h.FRESHNESS_CHECKPOINT,
        JSON.stringify({
          version: 1,
          startDate: "2026-09-07",
          days: {
            "2026-09-02": download(true),
            "2026-09-18": download(true),
            "2026-09-17": download(false),
          },
          profileDay: null,
          ftpDay: null,
          fitActivity: null,
        }),
      ],
      ["garmin_history_v1", '{"retained":"unsupported-history"}'],
    ]);
    h.db
      .prepare(
        "insert into trainer_profile (id, goals_json, sports_json, preferences_json, constraints_json, updated_at) values ('default','[\"goal\"]','[]','{}','[]',1)",
      )
      .run();
    await h.imports.runGarminSync(undefined, { intent: "latest" });
    const fresh = JSON.parse(
      h.syncState.getCheckpoint(h.FRESHNESS_CHECKPOINT)!,
    );
    expect(fresh.coverageTransition).toMatchObject({ version: 1 });
    expect(fresh.days["2026-09-02"]).toEqual({ final: true, source: "legacy" });
    expect(fresh.days["2026-09-18"]).toMatchObject({
      source: "coverage",
      final: true,
    });
    expect(
      h.db
        .prepare("select steps from daily_health where date = '2026-09-02'")
        .get(),
    ).toEqual({ steps: 1111 });
    expect(
      h.db
        .prepare("select steps from daily_health where date = '2026-09-18'")
        .get(),
    ).toEqual({ steps: 5018 });
    expect(h.syncState.getCheckpoint("garmin_history_v1")).toBe(
      '{"retained":"unsupported-history"}',
    );
    expect(
      h.db
        .prepare("select goals_json from trainer_profile where id = 'default'")
        .get(),
    ).toEqual({ goals_json: '["goal"]' });
    const dayRequests = h.api.requests
      .filter((r) => r.path.endsWith("dailysummaries"))
      .map((r) => r.query.startDate);
    expect(dayRequests.every((date) => date >= "2026-09-07")).toBe(true);
  });

  it("refuses corrupt freshness bytes and leaves them intact", async () => {
    const account = newAccount();
    populate(account);
    const h = await harness(account, { limit: "2026-09-01" });
    h.syncState.saveCheckpoints([[h.FRESHNESS_CHECKPOINT, '{"version":99}']]);
    await expect(
      h.imports.runGarminSync(undefined, { intent: "latest" }),
    ).rejects.toThrow(/Unsupported latest freshness/);
    expect(h.syncState.getCheckpoint(h.FRESHNESS_CHECKPOINT)).toBe(
      '{"version":99}',
    );
    expect(h.api.requests).toHaveLength(0);
  });

  it("stops on cancellation without further writes or finality, then replays without duplicates", async () => {
    const account = newAccount();
    populate(account);
    const h = await harness(account, { limit: "2026-09-01" });
    const run = h.imports.runGarminSync(undefined, {
      intent: "latest",
      cancelled: () => h.api.requests.length >= 3,
    });
    const result = await run;
    expect(result.status).toBe("cancelled");
    const final = JSON.parse(
      h.syncState.getCheckpoint(h.FRESHNESS_CHECKPOINT) ?? '{"days":{}}',
    );
    expect(
      Object.values(final.days).some((d) => (d as { final: boolean }).final),
    ).toBe(false);
    const after = await h.imports.runGarminSync(undefined, {
      intent: "latest",
    });
    expect(after.status).toBe("completed");
    expect(h.db.prepare("select count(*) as n from activity").get()).toEqual({
      n: 2,
    });
    expect(
      h.db
        .prepare(
          "select count(*) as n from (select distinct date from daily_health)",
        )
        .get(),
    ).toEqual(h.db.prepare("select count(*) as n from daily_health").get());
  });

  it.each([true, false])(
    "reuses history coverage on next latest (existing coverage transition: %s)",
    async (transitioned) => {
      const account = newAccount();
      populate(account);
      account.days.set("2026-09-06", { hours: 14 });
      account.days.set("2026-09-07", { hours: 25 });
      account.days.set("2026-09-20", { hours: 14 });
      const h = await harness(account, { limit: "2026-09-01" });
      const { HISTORY_CHECKPOINT } =
        await import("../src/lib/garmin/history-policy");
      const { LATEST_CHECKPOINT } =
        await import("../src/lib/garmin/sync-policy");
      const freshness = () =>
        JSON.parse(h.syncState.getCheckpoint(h.FRESHNESS_CHECKPOINT)!);
      expect(
        (await h.imports.runGarminSync(undefined, { intent: "latest" })).status,
      ).toBe("completed");
      const before = freshness();
      before.fitActivity = "sentinel-fit";
      if (!transitioned) delete before.coverageTransition;
      h.syncState.saveCheckpoints([
        [h.FRESHNESS_CHECKPOINT, JSON.stringify(before)],
      ]);
      const latestBytes = h.syncState.getCheckpoint(LATEST_CHECKPOINT);
      expect(before.days["2026-09-01"]).toBeUndefined();
      h.saveCheckpoints.mockClear();
      expect(
        (
          await h.imports.runGarminSync(undefined, {
            intent: "history",
            interactive: true,
          })
        ).status,
      ).toBe("completed");
      const { days, ...after } = freshness();
      expect({ ...after, days: before.days }).toEqual(before);
      expect(h.syncState.getCheckpoint(LATEST_CHECKPOINT)).toBe(latestBytes);
      for (let i = 1; i <= 5; i++)
        expect(days[addDays("2026-09-01", i - 1)]).toMatchObject({
          final: true,
          source: "coverage",
          coverage: "full",
        });
      expect(days["2026-09-06"]).toMatchObject({
        final: false,
        coverage: "partial",
      });
      expect(days["2026-09-07"]).toMatchObject({
        final: false,
        coverage: "unknown",
      });
      expect(days["2026-09-21"]).toMatchObject({ final: false });
      const firstBatchWithOlderFinal = h.saveCheckpoints.mock.calls
        .map(([entries]) => new Map(entries))
        .find(
          (batch) =>
            JSON.parse(batch.get(h.FRESHNESS_CHECKPOINT) ?? '{"days":{}}').days[
              "2026-09-01"
            ]?.final,
        );
      expect(
        JSON.parse(firstBatchWithOlderFinal!.get(HISTORY_CHECKPOINT)!),
      ).toMatchObject({ health: { oldestChecked: "2026-09-01" } });

      const requestStart = h.api.requests.length;
      const archiveStart = h.archived.length;
      vi.setSystemTime(new Date("2026-09-22T12:00:00Z"));
      expect(
        (await h.imports.runGarminSync(undefined, { intent: "latest" })).status,
      ).toBe("completed");
      const summaries = h.api.requests
        .slice(requestStart)
        .filter((r) => r.path.endsWith("dailysummaries"));
      expect(summaries.map(({ query }) => query)).toEqual([
        { startDate: "2026-09-06", endDate: "2026-09-22" },
      ]);
      expect(
        h.archived
          .slice(archiveStart)
          .filter((entry) => entry.sourceTool === "official_daily_summary")
          .map(({ subjectId }) => subjectId.split(":")[0])
          .sort(),
      ).toEqual([
        "2026-09-06",
        "2026-09-07",
        "2026-09-20",
        "2026-09-21",
        "2026-09-22",
      ]);
    },
  );

  it.each([null, ' {"version":99} ', "{invalid"])(
    "settles history without replacing absent or invalid freshness (%s)",
    async (raw) => {
      const account = newAccount();
      populate(account);
      const h = await harness(account, { limit: "2026-09-01" });
      if (raw !== null)
        h.syncState.saveCheckpoints([[h.FRESHNESS_CHECKPOINT, raw]]);
      expect(
        await h.imports.runGarminSync(undefined, {
          intent: "history",
          interactive: true,
        }),
      ).toMatchObject({ status: "completed", history: { outcome: "settled" } });
      expect(h.syncState.getCheckpoint(h.FRESHNESS_CHECKPOINT)).toBe(raw);
      expect(h.dailyHealth.listStoredDailyHealthDates()).toContain(
        "2026-09-01",
      );
    },
  );

  it.each(["cancelled", "failed"])(
    "keeps completed history evidence but not the unstored date when %s",
    async (status) => {
      const account = newAccount();
      populate(account);
      const h = await harness(account, { limit: "2026-09-01" });
      await h.imports.runGarminSync(undefined, { intent: "latest" });
      const historyTime = new Date("2026-09-21T13:00:00Z");
      vi.setSystemTime(historyTime);
      const firstOlderDate = "2026-09-07";
      const onProgress = ({
        stage,
        date,
      }: {
        stage: string;
        date?: string;
      }) => {
        if (stage !== "health" || date !== firstOlderDate) return;
        if (status === "cancelled") h.imports.requestCancel();
        else account.failPaths.set("summary", 500);
      };
      const result = await h.imports.runGarminSync(onProgress, {
        intent: "history",
        interactive: true,
      });
      expect(result.status).toBe(status);
      if (status === "failed")
        expect(result.history?.unresolvedHealth).toContain(firstOlderDate);
      const days = JSON.parse(
        h.syncState.getCheckpoint(h.FRESHNESS_CHECKPOINT)!,
      ).days;
      expect(days[firstOlderDate]).toBeUndefined();
      expect(h.dailyHealth.listStoredDailyHealthDates()).not.toContain(
        firstOlderDate,
      );
      expect(days["2026-09-21"]).toMatchObject({
        final: false,
        downloadedAt: historyTime.toISOString(),
      });
    },
  );

  it("does not finalize a UTC-ended day while it is still today locally", async () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    vi.setSystemTime(new Date("2026-09-21T01:00:00Z"));
    const account = newAccount();
    populate(account);
    const h = await harness(account, { limit: "2026-09-07" });
    await h.imports.runGarminSync(undefined, { intent: "latest" });
    expect(
      (
        await h.imports.runGarminSync(undefined, {
          intent: "history",
          interactive: true,
        })
      ).status,
    ).toBe("completed");
    const days = JSON.parse(
      h.syncState.getCheckpoint(h.FRESHNESS_CHECKPOINT)!,
    ).days;
    expect(days["2026-09-20"]).toMatchObject({
      final: false,
      coverage: "partial",
      reason: "day-not-ended",
    });
  });

  it("runs history through ranges: one request per range, finite progress, no per-day network loop", async () => {
    const account = newAccount();
    for (let i = 0; i < 400; i += 1)
      account.days.set(addDays("2025-08-18", i), {
        hours: 24,
        steps: 4000 + i,
      });
    account.activities.push(
      activityRow(7001, "2026-08-10 07:00:00"),
      activityRow(7002, "2026-07-02 07:00:00"),
    );
    account.files.set("7001", fitFor());
    account.files.set("7002", fitFor());
    const h = await harness(account, { limit: "2026-06-01" });
    await h.imports.runGarminSync(undefined, { intent: "latest" });
    const requestsAfterLatest = h.api.requests.length;
    const result = await h.imports.runGarminSync(undefined, {
      intent: "history",
      interactive: true,
    });
    expect(["completed", "budget-limited"]).toContain(result.status);
    const history = h.api.requests.slice(requestsAfterLatest);
    const stats = h.readers.at(-1)!.requestStats();
    expect(stats.total).toBe(history.length);
    const dailyDays = h.db
      .prepare("select count(*) as n from daily_health")
      .get() as { n: number };
    const dailyRequests = history.filter((r) =>
      /dailysummaries|dailySleepSummariesByDate|hrv\/daily|bodyBattery/.test(
        r.path,
      ),
    );
    expect(dailyDays.n).toBeGreaterThan(14);
    expect(dailyRequests.length).toBeLessThanOrEqual(dailyDays.n / 2);
    for (const request of history.filter((r) =>
      r.path.includes("dailySleepSummariesByDate"),
    ))
      expect(
        (Date.parse(request.query.endDate) -
          Date.parse(request.query.startDate)) /
          86_400_000 +
          1,
      ).toBeLessThanOrEqual(31);
    expect(h.db.prepare("select count(*) as n from activity").get()).toEqual({
      n: 2,
    });
    expect(
      history.filter(
        (r) => r.query.startDate && r.query.startDate < "2026-06-01",
      ),
    ).toEqual([]);
    expect(h.db.prepare("pragma integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
  });

  it("preserves saved MCP history pages: page identity is unchanged and no cursor is reset", async () => {
    const account = newAccount();
    for (let i = 0; i < 250; i += 1)
      account.activities.push(activityRow(2000 + i, "2026-08-15 07:00:00"));
    for (let i = 0; i < 40; i += 1)
      account.days.set(addDays("2026-08-01", i), { hours: 24 });
    const h = await harness(account, { limit: "2026-08-01" });
    const { historyState, HISTORY_CHECKPOINT } =
      await import("../src/lib/garmin/history-policy");
    const saved = historyState(null, "2026-08-01", "2026-09-21");
    saved.activities.page = 1;
    saved.activities.windowEnd = "2026-08-31";
    saved.health.nextDate = "2026-07-31";
    h.syncState.saveCheckpoints([[HISTORY_CHECKPOINT, JSON.stringify(saved)]]);
    await h.imports.runGarminSync(undefined, {
      intent: "history",
      interactive: true,
    });
    const offsets = h.api.requests
      .filter((r) => r.path.includes("activitylist"))
      .map((r) => r.query.start);
    expect(offsets).toContain("100");
    expect(
      ["0", "100", "200"].every((offset) => offsets.includes(offset)),
    ).toBe(true);
    expect(h.db.prepare("select count(*) as n from activity").get()).toEqual({
      n: 250,
    });
    expect(
      JSON.parse(h.syncState.getCheckpoint(HISTORY_CHECKPOINT)!).version,
    ).toBe(1);
  });

  it.each([undefined, "2026-08-01"])(
    "completes history at a summary boundary with selected limit %s",
    async (limit) => {
      const account = newAccount();
      account.dataStartsAt = "2026-09-01";
      for (let i = 0; i < 21; i++)
        account.days.set(addDays(account.dataStartsAt, i), { hours: 24 });
      const h = await harness(account, { limit });
      await h.imports.runGarminSync(undefined, { intent: "latest" });
      const result = await h.imports.runGarminSync(undefined, {
        intent: "history",
        interactive: true,
      });
      expect(result.status).toBe("completed");
      const { sync, discovery } = h.imports.syncSummary();
      expect(sync.historical).toMatchObject({
        state: "complete",
        limit: limit ?? null,
        noDataBefore: limit ? null : account.dataStartsAt,
      });
      expect(discovery?.hint).toMatchObject({
        source: "official_daily_summaries",
        startDate: limit ?? "2025-09-09",
        endDate: "2026-09-07",
      });
      if (limit) expect(discovery?.noDataBefore).toBeUndefined();
      else expect(discovery?.nextHintEnd).toBeNull();
      expect(
        h.api.requests.filter(
          (r) =>
            r.path.endsWith("dailysummaries") &&
            (limit
              ? r.query.startDate === limit && r.query.endDate === "2026-09-07"
              : addDays(r.query.endDate, -363) === r.query.startDate),
        ),
      ).toHaveLength(1);
      expect(h.api.requests.some((r) => r.path.includes("steps"))).toBe(false);
    },
  );

  it("preserves a saved truncated discovery across reads and Latest, then retries the same window explicitly", async () => {
    const account = newAccount();
    const boundary = "2026-09-01";
    account.dataStartsAt = boundary;
    for (let i = 0; i < 21; i++)
      account.days.set(addDays(boundary, i), { hours: 24 });
    const h = await harness(account);
    const { HISTORY_CHECKPOINT, historyState } =
      await import("../src/lib/garmin/history-policy");
    const { DISCOVERY_CHECKPOINT, discoveryState } =
      await import("../src/lib/garmin/discovery-policy");
    const { SYNC_CHECKPOINT } = await import("../src/lib/garmin/sync-policy");
    const end = "2026-09-05";
    const history = historyState(null, null, "2026-09-21");
    history.outcome = "failed";
    history.failureClass = "protocol";
    history.expandedFrom = "2026-09-06";
    history.health.nextDate = end;
    history.body.nextDate = end;
    history.activities.nextDate = end;
    history.activities.windowEnd = end;
    history.health.checks = 12;
    history.health.oldestImported = "2026-09-06";
    const discovery = discoveryState(null, null, end);
    discovery.oldestPositive = "2026-09-06";
    discovery.operation = {
      phase: "settled",
      startedAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      attempts: 73,
      batches: 1,
      outcome: "failed",
      stopReason:
        "Import Garmin history: Garmin protocol failure: the response was unrecognized. Discovery range was truncated; coverage is unknown. Committed data and unresolved history are retained.",
    };
    const saved: [string, string][] = [
      [HISTORY_CHECKPOINT, JSON.stringify(history)],
      [DISCOVERY_CHECKPOINT, JSON.stringify(discovery)],
    ];
    h.syncState.saveCheckpoints([
      ...saved,
      [
        SYNC_CHECKPOINT,
        JSON.stringify({
          version: 1,
          intent: "history",
          outcome: "failed",
          updatedAt: NOW.toISOString(),
          stopReason: "protocol",
          detailsAttempted: 0,
          detailsProcessed: 0,
          detailsFailed: 0,
          detailsRemaining: 0,
        }),
      ],
    ]);
    expect(h.imports.syncSummaryWithAutoSync()).toMatchObject({
      autoSync: { state: "waiting", reason: "history-recovery" },
      sync: {
        historical: {
          state: "available",
          action: "continue",
          next: { family: "hint", date: end },
        },
      },
    });
    expect(await h.imports.runAutoSync()).toBeNull();
    expect(h.api.requests).toHaveLength(0);
    for (const [key, bytes] of saved)
      expect(h.syncState.getCheckpoint(key)).toBe(bytes);
    expect(
      (await h.imports.runGarminSync(undefined, { intent: "latest" })).status,
    ).toBe("completed");
    for (const [key, bytes] of saved)
      expect(h.syncState.getCheckpoint(key)).toBe(bytes);
    const hints = () =>
      h.api.requests
        .filter(
          (r) =>
            r.path.endsWith("dailysummaries") &&
            addDays(r.query.endDate, -363) === r.query.startDate,
        )
        .map((r) => r.query);
    expect(hints()).toEqual([]);

    const result = await h.imports.runGarminSync(undefined, {
      intent: "history",
      interactive: true,
    });
    expect(result).toMatchObject({
      status: "completed",
      history: { outcome: "settled", expandedFrom: "2026-09-06" },
      discovery: {
        nextHintEnd: null,
        noDataBefore: boundary,
        oldestPositive: boundary,
      },
      sync: {
        historical: { state: "complete", action: null, noDataBefore: boundary },
      },
    });
    expect(result.history?.failureClass).toBeUndefined();
    expect(result.history?.health.checks).toBeGreaterThanOrEqual(12);
    expect(hints()).toEqual([{ startDate: addDays(end, -363), endDate: end }]);
    expect(h.imports.syncSummaryWithAutoSync().autoSync).toMatchObject({
      state: "scheduled",
      due: false,
    });
  });

  it("still stops automatic discovery on an empty year of wellness data", async () => {
    const h = await harness(newAccount());
    expect(
      (
        await h.imports.runGarminSync(undefined, {
          intent: "history",
          interactive: true,
        })
      ).status,
    ).toBe("completed");
    expect(h.imports.syncSummary()).toMatchObject({
      sync: { historical: { state: "complete", noDataBefore: "2026-09-08" } },
      discovery: { nextHintEnd: null, hint: { weeksWithData: 0 } },
    });
  });
});
