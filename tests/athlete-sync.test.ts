import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installSyntheticKey } from "./garmin-reader-fake";
import { skipDiskSync } from "./skip-disk-sync";
import {
  emptyDailyHealth,
  fakeOfficialReaderModule,
  type FakeGarminRemote,
} from "./garmin-reader-fake";
import { normalizeActivityDetail } from "../src/lib/garmin/detail-normalize";
import { normalizeActivity } from "../src/lib/garmin/normalize";

let dbDir: string | undefined;
const mcpState = {
  failAthlete: false,
  failBodyMetrics: false,
  failWeighIns: false,
  nullAthlete: false,
  activities: [] as Array<Record<string, unknown>>,
  weighIns: [] as Array<Record<string, unknown>>,
};
const remote: FakeGarminRemote = {
  calls: [],
  profile() {
    if (mcpState.failAthlete) throw new Error("profile endpoint timeout");
    return mcpState.nullAthlete
      ? { userData: { lactateThresholdHeartRate: null } }
      : {
          userData: {
            lactateThresholdHeartRate: 168,
            availableTrainingDays: ["monday", "wednesday"],
            weight: 70.2,
            height: 181,
          },
        };
  },
  cyclingFtp() {
    if (mcpState.failAthlete) throw new Error("ftp endpoint timeout");
    return mcpState.nullAthlete
      ? { functional_threshold_power_watts: null, sport: "cycling" }
      : {
          functional_threshold_power_watts: 250,
          calendar_date: "2026-07-19",
          is_stale: false,
          sport: "cycling",
        };
  },
  bodyComposition() {
    if (mcpState.failBodyMetrics) throw new Error("body endpoint timeout");
    return {
      dateWeightList: [{ date: "2026-07-21", weight: 70.4 }],
      totalAverage: { weight: 70.4, bodyFat: 20 },
    };
  },
  weighIns() {
    if (mcpState.failWeighIns) throw new Error("weigh-in endpoint timeout");
    return {
      measurement_count: mcpState.weighIns.length,
      measurements: mcpState.weighIns,
    };
  },
  activityPage: () => ({
    activities: mcpState.activities.map((activity) =>
      normalizeActivity(activity),
    ),
    hasMore: false,
  }),
  dailyHealthEvidence: (date) => ({
    day: emptyDailyHealth(date),
    coverage: { kind: "none", reason: "not-returned" },
  }),
  activityDetail: (garminId) => ({
    recognized: true,
    detail: normalizeActivityDetail(garminId, {
      zones_target: { max_heart_rate: 190 },
      records: [{ timestamp: "2026-07-21T07:00:00Z", heart_rate_bpm: 140 }],
    }),
  }),
};

vi.mock("../src/lib/garmin/official-reader", () =>
  fakeOfficialReaderModule(() => remote),
);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-07-22T12:00:00Z"));
  dbDir = mkdtempSync(join(tmpdir(), "ai-garmin-athlete-sync-tests-"));
  process.env.DATABASE_PATH = join(dbDir, `${crypto.randomUUID()}.sqlite`);
  process.env.GARMIN_HISTORY_START_DATE = "2026-07-21";
  mcpState.failAthlete = false;
  mcpState.failBodyMetrics = false;
  mcpState.failWeighIns = false;
  mcpState.nullAthlete = false;
  mcpState.activities = [];
  mcpState.weighIns = [];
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

describe("Garmin sync athlete baseline stage", () => {
  it("imports populated athlete facts without obscuring health sync", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const progress: string[] = [];

    const result = await runGarminSync((event) => progress.push(event.stage));

    expect(result.status).toBe("completed");
    expect(result.healthDaysImported).toBe(2);
    expect(result.athleteBaseline.availability).toBe("partial");
    expect(result.athleteBaseline.values).toMatchObject({
      cyclingFtpWatts: 250,
      availableTrainingDays: ["monday", "wednesday"],
    });
    expect(result.bodyMetrics).toMatchObject({
      availability: "complete",
      values: { weightKg: 70.2, heightCm: 181 },
      history: { availability: "available", count: 1 },
    });
    expect(progress).toContain("athlete");
    expect(progress).toContain("body_metrics");
  });

  it("uses refresh copy when importing missing activity detail", async () => {
    mcpState.activities = [
      {
        activityId: 123456,
        activityType: { typeKey: "running" },
        startTimeLocal: "2026-07-21T07:00:00",
        duration: 1800,
      },
    ];
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const messages: string[] = [];

    const result = await runGarminSync((event) => messages.push(event.message));

    expect(result.status).toBe("completed");
    expect(messages).toContain("Fetching pending activity details…");
    expect(result).toMatchObject({
      detailsAttempted: 1,
      detailsProcessed: 1,
      detailsRemaining: 0,
    });
    expect(messages.join("\n")).not.toContain("1/1");
    expect(messages.join("\n")).not.toContain("Backfilling activity detail");
  });

  it("records unavailable athlete attempts for all-null profile facts", async () => {
    mcpState.nullAthlete = true;
    const { runGarminSync } = await import("../src/lib/garmin/composition");

    const result = await runGarminSync();

    expect(result.status).toBe("completed");
    expect(result.athleteBaseline).toMatchObject({
      availability: "unavailable",
      fetchedAt: null,
      source: null,
    });
  });

  it("preserves previous body metrics after failed refresh", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    await runGarminSync();

    mcpState.failAthlete = true;
    mcpState.failBodyMetrics = true;
    mcpState.failWeighIns = true;
    const result = await runGarminSync();

    expect(result.status).toBe("completed");
    expect(result.bodyMetrics).toMatchObject({
      availability: "failed",
      preservedPrevious: true,
      values: { weightKg: 70.2 },
    });
  });

  it("preserves previous athlete facts after failed refresh", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    await runGarminSync();

    mcpState.failAthlete = true;
    const result = await runGarminSync();

    expect(result.status).toBe("completed");
    expect(result.athleteBaseline).toMatchObject({
      availability: "failed",
      preservedPrevious: true,
      values: { cyclingFtpWatts: 250 },
    });
  });

  it("imports weigh-ins with latest weigh-in as current weight and truthful status", async () => {
    mcpState.weighIns = [
      { date: "2026-07-20", weight_kg: 70.6, source_type: "SCALE" },
      { date: "2026-07-22", weight_kg: 70.1, source_type: "MANUAL" },
    ];
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    const messages: string[] = [];

    const result = await runGarminSync((event) => messages.push(event.message));

    expect(result.status).toBe("completed");
    expect(result.bodyMetrics).toMatchObject({
      availability: "complete",
      values: { weightKg: 70.1, heightCm: 181 },
      currentWeightSource: "weigh_in",
      weighInAvailability: "available",
      history: {
        availability: "available",
        source: "mixed",
        count: 3,
      },
    });
    expect(messages.join("\n")).toContain("weigh-ins available");
  });

  it("stores only weigh-in rows and reports unavailable weigh-in status when the surface is empty", async () => {
    const { runGarminSync } = await import("../src/lib/garmin/composition");

    const result = await runGarminSync();

    expect(result.status).toBe("completed");
    expect(result.bodyMetrics).toMatchObject({
      availability: "complete",
      values: { weightKg: 70.2, heightCm: 181 },
      currentWeightSource: "profile",
      weighInAvailability: "unavailable",
      history: {
        availability: "available",
        source: "body_composition",
        count: 1,
      },
    });
  });

  it("preserves previous body metrics and marks weigh-in failed after refresh failure", async () => {
    mcpState.weighIns = [
      { date: "2026-07-22", weight_kg: 70.1, source_type: "MANUAL" },
    ];
    const { runGarminSync } = await import("../src/lib/garmin/composition");
    await runGarminSync();

    mcpState.failAthlete = true;
    mcpState.failBodyMetrics = true;
    mcpState.failWeighIns = true;
    const result = await runGarminSync();

    expect(result.status).toBe("completed");
    expect(result.bodyMetrics).toMatchObject({
      availability: "failed",
      preservedPrevious: true,
      values: { weightKg: 70.1 },
    });
  });
});
