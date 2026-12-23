import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installSyntheticKey } from "./garmin-reader-fake";
import { skipDiskSync } from "./skip-disk-sync";
import type { NormalizedDailyHealth } from "../src/lib/garmin/types";

let dbDir: string | undefined;
const mcpState = {
  failStart: false,
  activities: [] as Array<Record<string, unknown>>,
  calls: [] as Array<{ operation: string; args: Record<string, unknown> }>,
  statsByDate: new Map<string, Record<string, unknown>>(),
  sleepByDate: new Map<string, Record<string, unknown>>(),
  bodyBatteryByDate: new Map<string, unknown>(),
};

function officialSummary(stats: Record<string, unknown> = {}) {
  const number = (value: unknown) =>
    typeof value === "number" ? value : undefined;
  const intensity = {
    moderate: number(stats.moderateIntensityMinutes),
    vigorous: number(stats.vigorousIntensityMinutes),
  };
  return {
    movement: { steps: { value: number(stats.total_steps) } },
    calories: { burnedTotal: number(stats.total_calories) },
    stress: { avgLevel: number(stats.avg_stress_level) },
    bodyBattery: { latestValue: number(stats.body_battery_current) },
    ...(intensity.moderate !== undefined || intensity.vigorous !== undefined
      ? { intensityMinutes: intensity }
      : {}),
  };
}

vi.mock("../src/lib/garmin/official-reader", async () => {
  const fake = await import("./garmin-reader-fake");
  const { normalizeActivity } = await import("../src/lib/garmin/normalize");
  const { normalizeActivityDetail } =
    await import("../src/lib/garmin/detail-normalize");
  return fake.fakeOfficialReaderModule((deps) => ({
    calls: [],
    async start() {
      if (mcpState.failStart) throw new Error("connector start failed");
    },
    profile: () => ({ userData: { lactateThresholdHeartRate: null } }),
    cyclingFtp: () => ({ functional_threshold_power_watts: null }),
    activityPage: () => ({
      activities: mcpState.activities.map((activity) =>
        normalizeActivity(activity),
      ),
      hasMore: false,
    }),
    dailyHealthEvidence(date) {
      for (const operation of [
        "get_stats",
        "get_sleep_summary",
        "get_body_battery",
      ])
        mcpState.calls.push({ operation, args: { date } });
      const stats = mcpState.statsByDate.get(date);
      const sleep = mcpState.sleepByDate.get(date);
      const levels = mcpState.bodyBatteryByDate.get(date) as
        Array<{ startTime: string; bodyBatteryLevel: number }> | undefined;
      const summary = stats
        ? {
            ...officialSummary(stats),
            heartRate: { restingValue: sleep?.resting_heart_rate_bpm },
          }
        : sleep?.resting_heart_rate_bpm !== undefined
          ? { heartRate: { restingValue: sleep.resting_heart_rate_bpm } }
          : undefined;
      const sleepRow = sleep && { sleepTimeSeconds: sleep.sleepTimeSeconds };
      const hrv =
        sleep?.avg_overnight_hrv !== undefined
          ? { lastNightAvg: sleep.avg_overnight_hrv }
          : undefined;
      const battery = levels?.length
        ? {
            bodyBatteryValuesArray: levels.map((entry) => [
              Date.parse(entry.startTime),
              entry.bodyBatteryLevel,
            ]),
          }
        : undefined;
      for (const [sourceTool, kind, payload] of [
        ["official_daily_summary", "stats", summary],
        ["official_sleep", "sleep", sleepRow],
        ["official_body_battery", "body_battery", battery],
      ] as const)
        deps.archive({
          sourceTool,
          subjectType: "daily_health",
          subjectId: `${date}:${kind}`,
          payload: payload ?? null,
        });
      return {
        day: fake.normalizeDailyHealthRow(date, {
          summary,
          sleep: sleepRow,
          hrv,
          bodyBattery: battery,
        }),
        coverage: { kind: "none" as const, reason: "not-returned" as const },
      };
    },
    activityDetail: (garminId) => ({
      recognized: true,
      detail: normalizeActivityDetail(garminId, { records: [] }),
    }),
  }));
});

function fetchedHealthDates(
  operation: "get_stats" | "get_sleep_summary" | "get_body_battery",
) {
  return mcpState.calls
    .filter((call) => call.operation === operation)
    .map((call) => String(call.args.date ?? call.args.start_date));
}

function dailyHealth(
  date: string,
  values: Partial<NormalizedDailyHealth>,
): NormalizedDailyHealth {
  return {
    date,
    sleepMinutes: values.sleepMinutes ?? null,
    sleepScore: values.sleepScore ?? null,
    sleepDeepMinutes: values.sleepDeepMinutes ?? null,
    sleepLightMinutes: values.sleepLightMinutes ?? null,
    sleepRemMinutes: values.sleepRemMinutes ?? null,
    sleepAwakeMinutes: values.sleepAwakeMinutes ?? null,
    sleepNapMinutes: values.sleepNapMinutes ?? null,
    restingHeartRate: values.restingHeartRate ?? null,
    hrvStatus: values.hrvStatus ?? null,
    hrvMs: values.hrvMs ?? null,
    stressAvg: values.stressAvg ?? null,
    steps: values.steps ?? null,
    calories: values.calories ?? null,
    activeCalories: values.activeCalories ?? null,
    restingCalories: values.restingCalories ?? null,
    totalCalories: values.totalCalories ?? null,
    intensityMinutes: values.intensityMinutes ?? null,
    bodyBatteryAvg: values.bodyBatteryAvg ?? null,
    bodyBatteryMorning: values.bodyBatteryMorning ?? null,
    bodyBatteryEvening: values.bodyBatteryEvening ?? null,
    availability: values.availability ?? "missing",
  };
}

function completeDailyHealth(date: string): NormalizedDailyHealth {
  return dailyHealth(date, {
    sleepMinutes: 420,
    restingHeartRate: 48,
    hrvMs: 62,
    stressAvg: 21,
    steps: 8200,
    totalCalories: 2300,
    intensityMinutes: 42,
    bodyBatteryAvg: 61,
    availability: "complete",
  });
}

const SEEDED_FROM = "2026-05-01";

function dateRange(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  while (cursor <= end) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function recordDailyHealthPayloadEvidence(
  upsertGarminRawPayload: (input: {
    sourceTool: "get_stats" | "get_sleep_summary" | "get_body_battery";
    subjectType: "daily_health";
    subjectId: string;
    payload: unknown;
  }) => void,
  date: string,
  payloads: {
    stats?: unknown;
    sleep?: unknown;
    bodyBattery?: unknown;
  } = {},
): void {
  upsertGarminRawPayload({
    sourceTool: "get_stats",
    subjectType: "daily_health",
    subjectId: `${date}:stats`,
    payload: payloads.stats ?? { total_steps: 8200 },
  });
  upsertGarminRawPayload({
    sourceTool: "get_sleep_summary",
    subjectType: "daily_health",
    subjectId: `${date}:sleep`,
    payload: payloads.sleep ?? { sleepTimeSeconds: 25200 },
  });
  upsertGarminRawPayload({
    sourceTool: "get_body_battery",
    subjectType: "daily_health",
    subjectId: `${date}:body_battery`,
    payload: payloads.bodyBattery ?? [{ bodyBatteryLevel: 61 }],
  });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-07-23T12:00:00Z"));
  dbDir = mkdtempSync(join(tmpdir(), "ai-garmin-daily-health-sync-tests-"));
  process.env.DATABASE_PATH = join(dbDir, `${crypto.randomUUID()}.sqlite`);
  process.env.GARMIN_HISTORY_START_DATE = SEEDED_FROM;
  mcpState.failStart = false;
  mcpState.activities = [];
  mcpState.calls = [];
  mcpState.statsByDate = new Map();
  mcpState.sleepByDate = new Map();
  mcpState.bodyBatteryByDate = new Map();
  vi.resetModules();
  await installSyntheticKey();
  await skipDiskSync();
});

afterEach(async () => {
  vi.useRealTimers();
  if (!dbDir) return;
  const { getDatabase } = await import("../src/lib/db/connection");
  getDatabase().close();
  rmSync(dbDir, { recursive: true, force: true });
  dbDir = undefined;
});

describe("Garmin daily health adaptive freshness", () => {
  it("refreshes complete recent history without replaying dates outside the tail", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const {
      getCheckpoint,
      getDatabase,
      saveCheckpoint,
      upsertDailyHealth,
      upsertGarminRawPayload,
    } = await import("./storage-fixture");
    saveCheckpoint("health_next_date", "2026-07-24");
    upsertDailyHealth(
      dateRange(SEEDED_FROM, "2026-07-23").map(completeDailyHealth),
    );
    recordDailyHealthPayloadEvidence(upsertGarminRawPayload, "2026-07-23");

    const result = await runGarminSync();

    expect(result).toMatchObject({
      status: "budget-limited",
      stopReason: "required-work-remaining",
      continuationAvailable: true,
    });
    expect(result.healthDaysImported).toBe(14);
    expect(
      getDatabase()
        .prepare(
          "select status, coverage_start as coverageStart, coverage_end as coverageEnd from sync_run order by started_at desc limit 1",
        )
        .get(),
    ).toMatchObject({
      status: "budget-limited",
      coverageStart: "2026-07-10",
      coverageEnd: "2026-07-23",
    });
    expect(fetchedHealthDates("get_stats")).toEqual(
      dateRange("2026-07-10", "2026-07-23").reverse(),
    );
    expect(fetchedHealthDates("get_sleep_summary")).toEqual(
      fetchedHealthDates("get_stats"),
    );
    expect(fetchedHealthDates("get_body_battery")).toEqual(
      fetchedHealthDates("get_stats"),
    );
    expect(getCheckpoint("health_next_date")).toBe("2026-07-24");
  });

  it("refreshes mutable recent dates without moving a past-today checkpoint", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const { getCheckpoint, saveCheckpoint, upsertDailyHealth } =
      await import("./storage-fixture");
    saveCheckpoint("health_next_date", "2026-07-24");
    upsertDailyHealth(
      dateRange(SEEDED_FROM, "2026-07-22")
        .map(completeDailyHealth)
        .concat([
          dailyHealth("2026-07-23", {
            steps: 1000,
            availability: "partial",
          }),
        ]),
    );
    mcpState.statsByDate.set("2026-07-23", {
      total_steps: 8200,
      total_calories: 2300,
      moderateIntensityMinutes: 20,
      vigorousIntensityMinutes: 10,
    });

    const result = await runGarminSync();

    expect(result).toMatchObject({
      status: "budget-limited",
      stopReason: "required-work-remaining",
      continuationAvailable: true,
    });
    expect(result.healthDaysImported).toBe(14);
    expect(fetchedHealthDates("get_stats")).toEqual(
      dateRange("2026-07-10", "2026-07-23").reverse(),
    );
    expect(fetchedHealthDates("get_sleep_summary")).toEqual(
      fetchedHealthDates("get_stats"),
    );
    expect(getCheckpoint("health_next_date")).toBe("2026-07-24");
  });

  it("retries source-empty daily-health rows in the mutable trailing tail", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const {
      getDatabase,
      getCheckpoint,
      saveCheckpoint,
      upsertDailyHealth,
      upsertGarminRawPayload,
    } = await import("./storage-fixture");
    saveCheckpoint("health_next_date", "2026-07-24");
    upsertDailyHealth(
      dateRange(SEEDED_FROM, "2026-07-20")
        .map(completeDailyHealth)
        .concat(
          dateRange("2026-07-21", "2026-07-23").map((date) =>
            dailyHealth(date, {}),
          ),
        ),
    );
    for (const date of dateRange("2026-07-21", "2026-07-23")) {
      recordDailyHealthPayloadEvidence(upsertGarminRawPayload, date, {
        stats: {},
        sleep: {},
        bodyBattery: [],
      });
      mcpState.statsByDate.set(date, {
        total_steps: 8200,
        total_calories: 2300,
        avg_stress_level: 22,
      });
      mcpState.sleepByDate.set(date, {
        sleepTimeSeconds: 25200,
        avg_overnight_hrv: 62,
        resting_heart_rate_bpm: 48,
      });
      mcpState.bodyBatteryByDate.set(date, [
        { startTime: `${date}T07:00:00.000Z`, bodyBatteryLevel: 73 },
        { startTime: `${date}T21:00:00.000Z`, bodyBatteryLevel: 44 },
      ]);
    }

    const result = await runGarminSync();

    expect(result).toMatchObject({
      status: "budget-limited",
      stopReason: "required-work-remaining",
      continuationAvailable: true,
    });
    expect(result.healthDaysImported).toBe(14);
    expect(fetchedHealthDates("get_stats")).toEqual(
      dateRange("2026-07-10", "2026-07-23").reverse(),
    );
    expect(getCheckpoint("health_next_date")).toBe("2026-07-24");
    expect(
      getDatabase()
        .prepare(
          "select availability, steps, hrv_ms as hrvMs from daily_health where date = ?",
        )
        .get("2026-07-21"),
    ).toMatchObject({ availability: "complete", steps: 8200, hrvMs: 62 });
    expect(result.detail).toContain(
      "Remote earliest-health boundary is unknown",
    );
  });

  it("does not retry non-trailing source-empty rows with terminal raw evidence", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const {
      getDatabase,
      saveCheckpoint,
      upsertDailyHealth,
      upsertGarminRawPayload,
    } = await import("./storage-fixture");
    saveCheckpoint("health_next_date", "2026-07-24");
    upsertDailyHealth(
      dateRange(SEEDED_FROM, "2026-07-23").map((date) =>
        date === "2026-07-05"
          ? dailyHealth(date, {})
          : completeDailyHealth(date),
      ),
    );
    recordDailyHealthPayloadEvidence(upsertGarminRawPayload, "2026-07-05", {
      stats: {},
      sleep: {},
      bodyBattery: [],
    });
    recordDailyHealthPayloadEvidence(upsertGarminRawPayload, "2026-07-23");
    mcpState.statsByDate.set("2026-07-05", {
      total_steps: 8200,
      total_calories: 2300,
    });

    const result = await runGarminSync();

    expect(result).toMatchObject({
      status: "budget-limited",
      stopReason: "required-work-remaining",
      continuationAvailable: true,
    });
    expect(result.healthDaysImported).toBe(14);
    expect(fetchedHealthDates("get_stats")).not.toContain("2026-07-05");
    expect(
      getDatabase()
        .prepare("select availability from daily_health where date = ?")
        .get("2026-07-05"),
    ).toMatchObject({ availability: "missing" });
  });

  it("records requested coverage before connector startup failures", async () => {
    mcpState.failStart = true;
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const { getDatabase } = await import("./storage-fixture");

    const result = await runGarminSync();

    expect(result.status).toBe("failed");
    expect(result.coverageStart).toBe("2026-07-10");
    expect(result.coverageEnd).toBe("2026-07-23");
    expect(
      getDatabase()
        .prepare(
          "select status, coverage_start as coverageStart, coverage_end as coverageEnd, last_error as lastError from sync_run order by started_at desc limit 1",
        )
        .get(),
    ).toMatchObject({
      status: "failed",
      coverageStart: "2026-07-10",
      coverageEnd: "2026-07-23",
      lastError:
        "Start Garmin Sync reader failed (Error). Committed data and unresolved history are retained.",
    });
  });

  it("deduplicates historical backfill overlap with adaptive latest and repair candidates", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const { getCheckpoint, saveCheckpoint, upsertDailyHealth } =
      await import("./storage-fixture");
    saveCheckpoint("health_next_date", "2026-07-20");
    upsertDailyHealth(
      dateRange(SEEDED_FROM, "2026-07-19").map(completeDailyHealth),
    );
    upsertDailyHealth([dailyHealth("2026-07-21", {})]);

    const result = await runGarminSync();

    expect(result).toMatchObject({
      status: "budget-limited",
      stopReason: "required-work-remaining",
      continuationAvailable: true,
    });
    expect(result.healthDaysImported).toBe(14);
    expect(fetchedHealthDates("get_stats")).toEqual(
      dateRange("2026-07-10", "2026-07-23").reverse(),
    );
    expect(new Set(fetchedHealthDates("get_stats")).size).toBe(14);
    expect(getCheckpoint("health_next_date")).toBe("2026-07-20");
  });

  it("repairs missing rows that have no raw daily-health payload evidence", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const {
      getDatabase,
      saveCheckpoint,
      upsertDailyHealth,
      upsertGarminRawPayload,
    } = await import("./storage-fixture");
    saveCheckpoint("health_next_date", "2026-07-24");
    upsertDailyHealth(
      dateRange(SEEDED_FROM, "2026-07-23")
        .filter((date) => date !== "2026-07-03" && date !== "2026-07-04")
        .map(completeDailyHealth),
    );
    recordDailyHealthPayloadEvidence(upsertGarminRawPayload, "2026-07-23");
    upsertDailyHealth([
      dailyHealth("2026-07-03", {}),
      dailyHealth("2026-07-04", {}),
    ]);
    upsertGarminRawPayload({
      sourceTool: "get_stats",
      subjectType: "daily_health",
      subjectId: "2026-07-04:stats",
      payload: {},
    });
    upsertGarminRawPayload({
      sourceTool: "get_sleep_summary",
      subjectType: "daily_health",
      subjectId: "2026-07-04:sleep",
      payload: {},
    });
    mcpState.statsByDate.set("2026-07-03", {
      total_steps: 8200,
      total_calories: 2300,
      avg_stress_level: 22,
      body_battery_current: 65,
    });

    const result = await runGarminSync();

    expect(result).toMatchObject({
      status: "budget-limited",
      stopReason: "required-work-remaining",
      continuationAvailable: true,
    });
    expect(result.healthDaysImported).toBe(15);
    expect(fetchedHealthDates("get_stats")).toContain("2026-07-03");
    expect(fetchedHealthDates("get_stats")).not.toContain("2026-07-04");
    expect(
      getDatabase()
        .prepare("select availability, steps from daily_health where date = ?")
        .get("2026-07-03"),
    ).toMatchObject({ availability: "partial", steps: 8200 });
    expect(
      getDatabase()
        .prepare("select availability from daily_health where date = ?")
        .get("2026-07-04"),
    ).toMatchObject({ availability: "missing" });
  });

  it("repairs historical daily intensity coverage for source-stat rows missing raw stats payload evidence", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const {
      getDatabase,
      saveCheckpoint,
      upsertDailyHealth,
      upsertGarminRawPayload,
    } = await import("./storage-fixture");
    saveCheckpoint("health_next_date", "2026-07-24");
    upsertDailyHealth(
      dateRange(SEEDED_FROM, "2026-07-23")
        .filter((date) => date !== "2026-07-05")
        .map(completeDailyHealth),
    );
    recordDailyHealthPayloadEvidence(upsertGarminRawPayload, "2026-07-23");
    upsertDailyHealth([
      dailyHealth("2026-07-05", {
        steps: 7100,
        calories: 2200,
        intensityMinutes: null,
        availability: "partial",
      }),
    ]);
    mcpState.statsByDate.set("2026-07-05", {
      total_steps: 7100,
      total_calories: 2200,
      moderateIntensityMinutes: 12,
      vigorousIntensityMinutes: 5,
    });

    const result = await runGarminSync();

    expect(result).toMatchObject({
      status: "budget-limited",
      stopReason: "required-work-remaining",
      continuationAvailable: true,
    });
    expect(result.healthDaysImported).toBe(15);
    expect(fetchedHealthDates("get_stats")).toContain("2026-07-05");
    expect(
      getDatabase()
        .prepare(
          "select intensity_minutes as intensityMinutes, availability from daily_health where date = ?",
        )
        .get("2026-07-05"),
    ).toMatchObject({ intensityMinutes: 17, availability: "partial" });
    expect(result.healthCoverage.metrics.intensityDays).toBeGreaterThanOrEqual(
      1,
    );
    expect(result.detail).toContain(
      "Remote earliest-health boundary is unknown",
    );
  });

  it("bounds repeat complete-row refreshes to six calls inside the daily cadence", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const { saveCheckpoint, upsertDailyHealth, upsertGarminRawPayload } =
      await import("./storage-fixture");
    saveCheckpoint("health_next_date", "2026-07-24");
    upsertDailyHealth(
      dateRange(SEEDED_FROM, "2026-07-23").map(completeDailyHealth),
    );
    recordDailyHealthPayloadEvidence(upsertGarminRawPayload, "2026-07-23");

    await runGarminSync();
    const firstRunDates = fetchedHealthDates("get_stats");
    mcpState.calls = [];
    const second = await runGarminSync();

    expect(firstRunDates).toHaveLength(14);
    expect(second.healthDaysImported).toBe(2);
    for (const operation of [
      "get_stats",
      "get_sleep_summary",
      "get_body_battery",
    ] as const) {
      expect(fetchedHealthDates(operation)).toEqual([
        "2026-07-23",
        "2026-07-22",
      ]);
    }
  });

  it("updates complete totals on the same day, next day, and after a multi-day delay", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const {
      getDatabase,
      getCheckpoint,
      saveCheckpoint,
      upsertDailyHealth,
      upsertGarminRawPayload,
    } = await import("./storage-fixture");
    saveCheckpoint("health_next_date", "2026-07-25");
    upsertDailyHealth(
      dateRange(SEEDED_FROM, "2026-07-24").map(completeDailyHealth),
    );
    for (const date of dateRange(SEEDED_FROM, "2026-07-24")) {
      recordDailyHealthPayloadEvidence(upsertGarminRawPayload, date);
    }
    const stored = (date: string) =>
      getDatabase()
        .prepare(
          "select steps, total_calories as totalCalories, sleep_minutes as sleepMinutes, availability from daily_health where date = ?",
        )
        .get(date);
    mcpState.statsByDate.set("2026-07-23", {
      total_steps: 9000,
      total_calories: 2500,
    });
    await runGarminSync();
    expect(fetchedHealthDates("get_stats")).toEqual([
      "2026-07-23",
      "2026-07-22",
    ]);
    expect(stored("2026-07-23")).toMatchObject({
      steps: 9000,
      totalCalories: 2500,
      sleepMinutes: 420,
      availability: "complete",
    });

    mcpState.calls = [];
    await runGarminSync();
    expect(fetchedHealthDates("get_stats")).toHaveLength(2);
    expect(stored("2026-07-23")).toMatchObject({
      steps: 9000,
      sleepMinutes: 420,
    });

    vi.setSystemTime(new Date("2026-07-24T00:01:00Z"));
    mcpState.calls = [];
    mcpState.statsByDate.set("2026-07-23", {
      total_steps: 9500,
      total_calories: 2600,
    });
    await runGarminSync();
    expect(fetchedHealthDates("get_stats")).toEqual([
      "2026-07-24",
      "2026-07-23",
    ]);
    expect(stored("2026-07-23")).toMatchObject({
      steps: 9500,
      totalCalories: 2600,
    });

    vi.setSystemTime(new Date("2026-07-24T12:00:00Z"));
    mcpState.calls = [];
    mcpState.statsByDate.set("2026-07-20", {
      total_steps: 0,
      total_calories: 1900,
    });
    const delayed = await runGarminSync();
    expect(delayed.healthDaysRefreshed).toBe(14);
    expect(fetchedHealthDates("get_stats")).toContain("2026-07-20");
    expect(fetchedHealthDates("get_stats")).not.toContain("2026-07-10");
    expect(stored("2026-07-20")).toMatchObject({
      steps: 0,
      totalCalories: 1900,
      sleepMinutes: 420,
      availability: "complete",
    });
    expect(getCheckpoint("health_next_date")).toBe("2026-07-25");
    expect(
      getDatabase().prepare("select count(*) as n from daily_health").get(),
    ).toEqual({ n: dateRange(SEEDED_FROM, "2026-07-24").length });
  });

  it("requires fresh evidence from all three tools and retries at the 24-hour boundary", async () => {
    const {
      getDatabase,
      listDailyHealthTrailingCandidateDates,
      upsertDailyHealth,
      upsertGarminRawPayload,
    } = await import("./storage-fixture");
    upsertDailyHealth(
      dateRange(SEEDED_FROM, "2026-07-23").map(completeDailyHealth),
    );
    for (const date of dateRange(SEEDED_FROM, "2026-07-23"))
      recordDailyHealthPayloadEvidence(upsertGarminRawPayload, date);
    const candidates = () =>
      listDailyHealthTrailingCandidateDates({
        startDate: "2026-07-01",
        endDate: "2026-07-23",
      });
    expect(candidates()).toEqual(["2026-07-22", "2026-07-23"]);
    getDatabase()
      .prepare("delete from garmin_raw_payload where subject_id = ?")
      .run("2026-07-20:sleep");
    upsertGarminRawPayload({
      sourceTool: "get_stats",
      subjectType: "daily_health",
      subjectId: "2026-07-20:stats",
      payload: { total_steps: 1234 },
    });
    getDatabase()
      .prepare(
        "update garmin_raw_payload set fetched_at = ? where subject_id = ?",
      )
      .run(Date.now() - 86400000, "2026-07-19:body_battery");
    expect(candidates()).toEqual([
      "2026-07-19",
      "2026-07-20",
      "2026-07-22",
      "2026-07-23",
    ]);
    vi.setSystemTime(new Date("2026-07-24T11:59:59.999Z"));
    expect(candidates()).toHaveLength(4);
    vi.setSystemTime(new Date("2026-07-24T12:00:00Z"));
    expect(candidates()).toEqual(dateRange("2026-07-10", "2026-07-23"));
    expect(
      listDailyHealthTrailingCandidateDates({
        startDate: "2026-07-21",
        endDate: "2026-07-23",
        limit: 1,
      }),
    ).toEqual(["2026-07-21"]);
    expect(
      listDailyHealthTrailingCandidateDates({
        startDate: "2026-07-24",
        endDate: "2026-07-23",
      }),
    ).toEqual([]);
  });

  it.each([
    ["2028-03-01T00:05:00+02:00", "2028-02-28", "2028-02-29"],
    ["2027-01-01T00:05:00Z", "2026-12-31", "2027-01-01"],
    ["2026-08-01T01:00:00+02:00", "2026-07-30", "2026-07-31"],
  ])(
    "keeps the UTC request/stored dates at offset, leap, and year boundaries: %s",
    async (instant, yesterday, today) => {
      vi.setSystemTime(new Date(instant));
      process.env.GARMIN_HISTORY_START_DATE = yesterday;
      const { runGarminSync } = await import("../src/lib/garmin/composition");
      const { getDatabase, getCheckpoint, saveCheckpoint, upsertDailyHealth } =
        await import("./storage-fixture");
      saveCheckpoint("health_next_date", "2030-01-01");
      upsertDailyHealth([
        completeDailyHealth(yesterday),
        completeDailyHealth(today),
      ]);
      mcpState.statsByDate.set(yesterday, {
        date: yesterday,
        total_steps: 111,
      });
      mcpState.statsByDate.set(today, { date: today, total_steps: 222 });
      const result = await runGarminSync();
      expect(result.coverageEnd).toBe(today);
      for (const operation of [
        "get_stats",
        "get_sleep_summary",
        "get_body_battery",
      ] as const)
        expect(fetchedHealthDates(operation)).toEqual([today, yesterday]);
      expect(
        getDatabase()
          .prepare("select date, steps from daily_health order by date")
          .all(),
      ).toEqual([
        { date: yesterday, steps: 111 },
        { date: today, steps: 222 },
      ]);
      expect(getCheckpoint("health_next_date")).toBe("2030-01-01");
    },
  );

  it("preserves stored non-null fields on partial refreshes and accepts new non-null arrivals", async () => {
    const { listRecentDailyHealth, upsertDailyHealth } =
      await import("./storage-fixture");

    upsertDailyHealth([
      dailyHealth("2026-07-23", {
        sleepMinutes: 420,
        sleepScore: 85,
        sleepDeepMinutes: 72,
        sleepLightMinutes: 238,
        sleepRemMinutes: 88,
        sleepAwakeMinutes: 22,
        restingHeartRate: 48,
        steps: 8200,
        calories: 2300,
        availability: "partial",
      }),
    ]);
    upsertDailyHealth([
      dailyHealth("2026-07-23", {
        hrvMs: 62,
        stressAvg: 21,
        availability: "partial",
      }),
    ]);
    upsertDailyHealth([dailyHealth("2026-07-23", {})]);

    expect(listRecentDailyHealth(1)[0]).toMatchObject({
      date: "2026-07-23",
      sleepMinutes: 420,
      sleepScore: 85,
      sleepDeepMinutes: 72,
      sleepLightMinutes: 238,
      sleepRemMinutes: 88,
      sleepAwakeMinutes: 22,
      restingHeartRate: 48,
      hrvMs: 62,
      stressAvg: 21,
      steps: 8200,
      calories: 2300,
      availability: "complete",
    });
  });
});
