import { describe, expect, it } from "vitest";

import { normalizeGarminAthleteBaseline } from "../src/lib/garmin/athlete-normalize";
import { normalizeGarminBodyMetrics } from "../src/lib/garmin/body-metrics-normalize";
import { normalizeActivityDetail } from "../src/lib/garmin/detail-normalize";
import { normalizeActivity } from "../src/lib/garmin/normalize";
import { normalizeDailyHealthRow } from "./garmin-reader-fake";

describe("Garmin boundary", () => {
  it("normalizes athlete baseline facts and excludes unsupported profile fields", () => {
    const normalized = normalizeGarminAthleteBaseline({
      profilePayload: {
        userData: {
          lactateThresholdHeartRate: 169,
          lactateThresholdHeartRateCycling: "172",
          lactateThresholdHeartRateRowing: -1,
          vo2MaxRunning: 51.23,
          vo2MaxCycling: Number.NaN,
          availableTrainingDays: ["MONDAY", "wed", "Bogus", "monday"],
          preferredLongTrainingDays: ["Sunday", "fri"],
          birthDate: "1980-01-01",
          gender: "private",
          weight: 70,
        },
      },
      fitPayload: { zones_target: { max_heart_rate: 190 } },
      ftpPayload: {
        functional_threshold_power_watts: 255,
        calendar_date: "2026-07-19",
        is_stale: true,
        sport: "cycling",
      },
      fetchedAt: new Date("2026-07-20T08:00:00Z"),
    });

    expect(normalized.availability).toBe("complete");
    expect(normalized.values).toMatchObject({
      configuredMaxHeartRateBpm: 190,
      heartRateZones: {
        status: "derived_from_garmin_max_hr",
        boundaries: [
          { zone: 1, label: "Zone 1", lowerBpm: 95, upperBpm: 113 },
          { zone: 2, label: "Zone 2", lowerBpm: 114, upperBpm: 132 },
          { zone: 3, label: "Zone 3", lowerBpm: 133, upperBpm: 151 },
          { zone: 4, label: "Zone 4", lowerBpm: 152, upperBpm: 170 },
          { zone: 5, label: "Zone 5", lowerBpm: 171, upperBpm: null },
        ],
      },
      cyclingFtpWatts: 255,
      cyclingFtpMeasuredOn: "2026-07-19",
      cyclingFtpSourceStale: true,
      availableTrainingDays: ["monday", "wednesday"],
      preferredLongTrainingDays: ["friday", "sunday"],
    });
    expect(JSON.stringify(normalized)).not.toContain(
      "lactateThresholdHeartRate",
    );
    expect(JSON.stringify(normalized)).not.toContain("vo2MaxRunning");
    expect(JSON.stringify(normalized)).not.toContain("birthDate");
    expect(JSON.stringify(normalized)).not.toContain("gender");
    expect(JSON.stringify(normalized)).not.toContain("weight");
  });

  it("normalizes accepted Garmin body metrics while excluding forbidden profile fields", () => {
    const normalized = normalizeGarminBodyMetrics({
      profilePayload: {
        userData: {
          weight: 70.25,
          height: 181,
          birthDate: "1980-01-01",
          gender: "private",
          weatherLocation: "private",
          email: "private@example.invalid",
        },
      },
      historyPayload: {
        dateWeightList: [
          { date: "2026-08-10", weight: 70.4, bodyFat: 20 },
          { calendarDate: "2026-08-11", weight: "70.2" },
          { date: "2026-08-12", weight: 0 },
        ],
        totalAverage: { weight: 70.3, bodyFat: 20, bmi: 22 },
      },
      fetchedAt: new Date("2026-08-12T08:00:00Z"),
    });

    expect(normalized).toMatchObject({
      availability: "complete",
      values: { weightKg: 70.25, heightCm: 181 },
      history: {
        availability: "available",
        rangeStart: "2026-08-10",
        rangeEnd: "2026-08-11",
        count: 2,
      },
    });
    expect(normalized.historyRows).toHaveLength(2);
    expect(JSON.stringify(normalized)).not.toContain("birthDate");
    expect(JSON.stringify(normalized)).not.toContain("gender");
    expect(JSON.stringify(normalized)).not.toContain("weatherLocation");
    expect(JSON.stringify(normalized)).not.toContain("bodyFat");
    expect(JSON.stringify(normalized)).not.toContain("bmi");
  });

  it("normalizes Garmin weigh-ins into history with the latest weigh-in as current weight", () => {
    const normalized = normalizeGarminBodyMetrics({
      profilePayload: { userData: { height: 181 } },
      weighInPayload: {
        date_range: { start: "2026-08-01", end: "2026-08-17" },
        measurement_count: 2,
        measurements: [
          { date: "2026-08-10", weight_kg: 70.4, source_type: "SCALE" },
          {
            date: "2026-08-15",
            weight_kg: 70.2,
            weight_grams: 70200,
            source_type: "MANUAL",
            timestamp_gmt: 1755273600,
          },
        ],
      },
      fetchedAt: new Date("2026-08-17T08:00:00Z"),
    });

    expect(normalized).toMatchObject({
      availability: "complete",
      values: { weightKg: 70.2, heightCm: 181 },
      currentWeightSource: "weigh_in",
      weighInAvailability: "available",
      history: {
        availability: "available",
        source: "weigh_in",
        rangeStart: "2026-08-10",
        rangeEnd: "2026-08-15",
        count: 2,
      },
    });
    expect(normalized.historyRows.map((row) => row.date)).toEqual([
      "2026-08-10",
      "2026-08-15",
    ]);
    expect(JSON.stringify(normalized)).not.toContain("source_type");
    expect(JSON.stringify(normalized)).not.toContain("weight_grams");
    expect(JSON.stringify(normalized)).not.toContain("timestamp_gmt");
    expect(JSON.stringify(normalized)).not.toContain("measurement_count");
  });

  it("rejects implausible/malformed/non-finite weigh-in values and rows without dates", () => {
    const normalized = normalizeGarminBodyMetrics({
      profilePayload: { userData: { height: 181 } },
      weighInPayload: {
        measurements: [
          { date: "2026-08-10", weight_kg: 70.4 },
          { date: "2026-08-11", weight_kg: 0 },
          { date: "2026-08-12", weight_kg: -70 },
          { date: "2026-08-13", weight_kg: 450 },
          { date: "2026-08-14", weight_kg: Number.NaN },
          { date: "not-a-date", weight_kg: 70 },
          { weight_kg: 71 },
          { date: "2026-08-16", weight_grams: 70100 },
        ],
      },
      fetchedAt: new Date("2026-08-17T08:00:00Z"),
    });

    expect(normalized.historyRows).toHaveLength(2);
    expect(normalized.historyRows.map((row) => row.date)).toEqual([
      "2026-08-10",
      "2026-08-16",
    ]);
    expect(normalized.historyRows[1]?.weightKg).toBe(70.1);
  });

  it("gives weigh-in rows deterministic priority over body-composition rows on date overlap", () => {
    const normalized = normalizeGarminBodyMetrics({
      profilePayload: { userData: { height: 181 } },
      historyPayload: {
        dateWeightList: [
          { date: "2026-08-10", weight: 70.4 },
          { date: "2026-08-12", weight: 71.0 },
        ],
      },
      weighInPayload: {
        measurements: [
          { date: "2026-08-10", weight_kg: 69.9 },
          { date: "2026-08-11", weight_kg: 70.0 },
        ],
      },
      fetchedAt: new Date("2026-08-17T08:00:00Z"),
    });

    expect(
      normalized.historyRows.map((row) => [row.date, row.weightKg]),
    ).toEqual([
      ["2026-08-10", 69.9],
      ["2026-08-11", 70.0],
      ["2026-08-12", 71.0],
    ]);
    expect(normalized.history).toMatchObject({
      availability: "available",
      source: "mixed",
      count: 3,
    });
    expect(normalized.values.weightKg).toBe(70.0);
    expect(normalized.currentWeightSource).toBe("weigh_in");
  });

  it("falls back to profile weight only when no weigh-in rows exist", () => {
    const profileOnly = normalizeGarminBodyMetrics({
      profilePayload: { userData: { weight: 70.25, height: 181 } },
      historyPayload: {
        dateWeightList: [{ date: "2026-08-10", weight: 70.4 }],
      },
      fetchedAt: new Date("2026-08-17T08:00:00Z"),
    });
    expect(profileOnly).toMatchObject({
      values: { weightKg: 70.25, heightCm: 181 },
      currentWeightSource: "profile",
      weighInAvailability: "unavailable",
      history: {
        availability: "available",
        source: "body_composition",
        count: 1,
      },
    });

    const noWeightAtAll = normalizeGarminBodyMetrics({
      profilePayload: { userData: { height: 181 } },
      weighInPayload: { measurements: [] },
      fetchedAt: new Date("2026-08-17T08:00:00Z"),
    });
    expect(noWeightAtAll).toMatchObject({
      values: { weightKg: null, heightCm: 181 },
      currentWeightSource: null,
      weighInAvailability: "unavailable",
      history: { availability: "unavailable", source: null, count: 0 },
    });
  });

  it("marks history failed when weigh-in refresh fails and no rows exist", () => {
    const normalized = normalizeGarminBodyMetrics({
      profilePayload: { userData: { height: 181 } },
      historyPayload: { dateWeightList: [] },
      weighInFailed: true,
      fetchedAt: new Date("2026-08-17T08:00:00Z"),
    });
    expect(normalized).toMatchObject({
      availability: "partial",
      weighInAvailability: "failed",
      history: { availability: "failed", source: null, count: 0 },
      values: { weightKg: null, heightCm: 181 },
    });
  });

  it("treats all-null athlete baseline payloads as unavailable without estimating max HR", () => {
    const normalized = normalizeGarminAthleteBaseline({
      profilePayload: { userData: { lactateThresholdHeartRate: null } },
      ftpPayload: { functional_threshold_power_watts: 0, sport: "cycling" },
    });

    expect(normalized.availability).toBe("unavailable");
    expect(normalized.values.cyclingFtpWatts).toBeNull();
    expect(JSON.stringify(normalized)).not.toContain("maxHeartRate");
  });

  it("normalizes activity and explicit missing health data", () => {
    expect(
      normalizeActivity({
        activityId: 123,
        activityType: { typeKey: "running" },
        startTimeLocal: "2026-07-01T07:00:00",
        duration: 1800,
      }).sport,
    ).toBe("running");
    expect(normalizeDailyHealthRow("2026-07-01", {}).availability).toBe(
      "missing",
    );
  });

  it("normalizes source-proven Garmin sleep score and stage durations fail-closed", () => {
    expect(
      normalizeDailyHealthRow("2026-07-01", {
        sleep: {
          sleepTimeSeconds: 28800,
          sleepScores: { overall: { value: 87.4 } },
          deepSleepSeconds: 5400,
          lightSleepSeconds: 16200,
          remSleepSeconds: 6000,
          awakeSleepSeconds: 1200,
          napTimeSeconds: 0,
        },
      }),
    ).toMatchObject({
      sleepMinutes: 480,
      sleepScore: 87,
      sleepDeepMinutes: 90,
      sleepLightMinutes: 270,
      sleepRemMinutes: 100,
      sleepAwakeMinutes: 20,
      sleepNapMinutes: 0,
      availability: "partial",
    });

    expect(
      normalizeDailyHealthRow("2026-07-01", {
        sleep: {
          sleepTimeSeconds: -1,
          sleepScores: { overall: { value: 120 } },
          deepSleepSeconds: Number.NaN,
          lightSleepSeconds: -30,
          remSleepSeconds: "3600",
          awakeSleepSeconds: Infinity,
          napTimeSeconds: null,
        },
      }),
    ).toMatchObject({
      sleepMinutes: null,
      sleepScore: null,
      sleepDeepMinutes: null,
      sleepLightMinutes: null,
      sleepRemMinutes: null,
      sleepAwakeMinutes: null,
      sleepNapMinutes: null,
      availability: "missing",
    });
  });

  it("normalizes Garmin Connect daily sleep, stats, and body-battery payload aliases", () => {
    expect(
      normalizeDailyHealthRow("2026-08-24", {
        summary: {
          movement: { steps: { value: 8400 } },
          calories: {
            burnedTotal: 2350,
            burnedActive: 720,
            burnedResting: 1630,
          },
          intensityMinutes: { moderate: 24, vigorous: 8 },
          heartRate: { restingValue: 47 },
          stress: { avgLevel: 21 },
        },
        sleep: {
          sleepTimeSeconds: 26820,
          deepSleepSeconds: 5400,
          lightSleepSeconds: 14400,
          remSleepSeconds: 6000,
          awakeSleepSeconds: 1020,
        },
        hrv: { lastNightAvg: 63 },
        bodyBattery: {
          bodyBatteryValuesArray: [
            [Date.parse("2026-08-24T06:30:00.000Z"), 79],
            [Date.parse("2026-08-24T21:30:00.000Z"), 42],
          ],
        },
      }),
    ).toMatchObject({
      availability: "complete",
      sleepMinutes: 447,
      sleepDeepMinutes: 90,
      sleepLightMinutes: 240,
      sleepRemMinutes: 100,
      sleepAwakeMinutes: 17,
      restingHeartRate: 47,
      hrvMs: 63,
      stressAvg: 21,
      steps: 8400,
      totalCalories: 2350,
      activeCalories: 720,
      restingCalories: 1630,
      intensityMinutes: 32,
      bodyBatteryMorning: 79,
      bodyBatteryEvening: 42,
    });
  });

  it("normalizes proven Garmin activity effort fields fail-closed", () => {
    const base = {
      activityId: 123,
      activityType: { typeKey: "running" },
      startTimeLocal: "2026-07-01T07:00:00",
    };

    expect(
      normalizeActivity({
        id: 123,
        type: "running",
        start_time_local: "2026-07-01T07:00:00",
        training_effect: 3.4,
        anaerobic_training_effect: 1.2,
        training_effect_label: "  Tempo benefit  ",
        training_load: 88,
        moderate_intensity_minutes: 12,
        vigorous_intensity_minutes: 4,
      }),
    ).toMatchObject({
      trainingEffect: 3.4,
      anaerobicTrainingEffect: 1.2,
      trainingEffectLabel: "Tempo benefit",
      trainingLoad: 88,
      moderateIntensityMinutes: 12,
      vigorousIntensityMinutes: 4,
      totalIntensityMinutes: 16,
    });

    expect(
      normalizeActivity({
        ...base,
        training_effect: -1,
        anaerobic_training_effect: Number.NaN,
        training_effect_label: " ",
        training_load: Number.POSITIVE_INFINITY,
        moderate_intensity_minutes: -2,
        vigorous_intensity_minutes: "4" as unknown as number,
      }),
    ).toMatchObject({
      trainingEffect: null,
      anaerobicTrainingEffect: null,
      trainingEffectLabel: null,
      trainingLoad: null,
      moderateIntensityMinutes: null,
      vigorousIntensityMinutes: null,
      totalIntensityMinutes: null,
    });
  });

  it("normalizes source activity names safely", () => {
    const base = {
      activityId: 123,
      activityType: { typeKey: "running" },
      startTimeLocal: "2026-07-01T07:00:00",
    };

    expect(
      normalizeActivity({
        ...base,
        activityName: "  Jutranji tek — Rožnik  ",
        name: "Fallback name",
      }).name,
    ).toBe("Jutranji tek — Rožnik");
    expect(
      normalizeActivity({ ...base, activityName: " ", name: "Bike" }).name,
    ).toBe("Bike");
    expect(normalizeActivity({ ...base, activityName: "\t\n" }).name).toBe(
      null,
    );
    expect(
      normalizeActivity({ ...base, name: "  Élan / Šmarna gora  " }).name,
    ).toBe("Élan / Šmarna gora");
  });

  it("normalizes detailed FIT parser payloads without retaining raw data", () => {
    const detail = normalizeActivityDetail("42", {
      session: { avg_heart_rate_bpm: 140, total_ascent_m: 220 },
      laps: [{ lap_number: 1, total_elapsed_time_s: 600 }],
      records: [
        {
          timestamp: "2026-07-01T07:00:00Z",
          heart_rate_bpm: 130,
          distance: 12.5,
          speed_mps: 2.5,
          altitude_m: 1000,
          grade_pct: 6,
          lat_deg: 46.1,
          lon_deg: 13.8,
        },
        {
          timestamp: "2026-07-01T07:00:01Z",
          distance_meters: 13.5,
          heart_rate_bpm: 131,
          altitude: 1001,
        },
        {
          timestamp: "2026-07-01T07:00:02Z",
          distance_meters: -1,
          heart_rate_bpm: 132,
          enhanced_altitude: 1002,
        },
      ],
      climbs: [{ elevation_gain_m: 80 }],
    });
    expect(detail.status).toBe("available");
    expect(detail.hasStreams).toBe(true);
    expect(detail.hasGps).toBe(true);
    expect(detail.hasElevation).toBe(true);
    expect(detail.hasHeartRate).toBe(true);
    expect(detail.recordCount).toBe(3);
    expect(detail.stream.map((point) => point.elapsedSec)).toEqual([0, 1, 2]);
    expect(detail.stream.map((point) => point.distanceMeters)).toEqual([
      12.5,
      13.5,
      null,
    ]);
    expect(detail.stream.map((point) => point.altitudeMeters)).toEqual([
      1000, 1001, 1002,
    ]);
    expect(JSON.stringify(detail)).not.toContain("garmin_tokens");
  });

  it("normalizes true stream speed fields without accepting fallback speed sources", () => {
    const detail = normalizeActivityDetail("51", {
      session: { avg_speed_mps: 9.9 },
      laps: [{ lap_number: 1, avg_speed_mps: 8.8, averageSpeed: 7.7 }],
      records: [
        { elapsed_time_s: 0, speed_mps: 0 },
        { elapsed_time_s: 1, enhanced_speed: 2.5 },
        { elapsed_time_s: 2, speed: 3.25 },
        { elapsed_time_s: 3, speed_mps: -1, enhanced_speed: Number.NaN },
        { elapsed_time_s: 4, averageSpeed: 4.5, avg_speed_mps: 4.5 },
      ],
    });

    expect(detail.stream.map((point) => point.speedMps)).toEqual([
      0,
      2.5,
      3.25,
      null,
      null,
    ]);
  });

  it("preserves zero and near-zero measured stream speeds during movement", () => {
    const detail = normalizeActivityDetail("54", {
      records: [
        { elapsed_time_s: 0, distance: 0, speed_mps: 1.5 },
        { elapsed_time_s: 10, distance: 6, speed_mps: 0 },
        { elapsed_time_s: 20, distance: 12, enhanced_speed: 0.03 },
        { elapsed_time_s: 30, distance: 18, speed: 1.5 },
      ],
    });

    expect(detail.stream.map((point) => point.distanceMeters)).toEqual([
      0, 6, 12, 18,
    ]);
    expect(detail.stream.map((point) => point.speedMps)).toEqual([
      1.5, 0, 0.03, 1.5,
    ]);
  });

  it("preserves zero stream speeds for true pauses and ambiguous stop boundaries", () => {
    const detail = normalizeActivityDetail("55", {
      records: [
        { elapsed_time_s: 0, distance: 0, speed_mps: 2 },
        { elapsed_time_s: 10, distance: 5, speed_mps: 0 },
        { elapsed_time_s: 20, distance: 5, speed_mps: 0 },
        { elapsed_time_s: 30, distance: 5, speed_mps: 0 },
      ],
    });

    expect(detail.stream.map((point) => point.speedMps)).toEqual([2, 0, 0, 0]);
  });

  it("uses real FIT elapsed seconds before timestamp and array-index fallback", () => {
    const detail = normalizeActivityDetail("46", {
      records: [
        {
          elapsed_time_s: 0,
          timestamp: "2026-08-01T07:00:00Z",
          heart_rate_bpm: 130,
        },
        {
          elapsed_time_s: 60,
          timestamp: "2026-08-01T07:05:00Z",
          heart_rate_bpm: 136,
        },
        { timestamp: "2026-08-01T07:10:00Z", heart_rate_bpm: 140 },
        { elapsed_time_s: -5, heart_rate_bpm: 145 },
      ],
    });

    expect(detail.stream.map((point) => point.elapsedSec)).toEqual([
      0, 60, 600, 3,
    ]);
  });

  it("derives stream elapsed seconds from timestamps when explicit elapsed is absent", () => {
    const detail = normalizeActivityDetail("47", {
      records: [
        { timestamp: "2026-08-01T07:00:00Z", heart_rate_bpm: 130 },
        { timestamp: "2026-08-01T07:15:00Z", heart_rate_bpm: 136 },
        { timestamp: "2026-08-01T07:30:00Z", heart_rate_bpm: 140 },
      ],
    });

    expect(detail.stream.map((point) => point.elapsedSec)).toEqual([
      0, 900, 1800,
    ]);
  });

  it("does not synthesize stream distance from summary, lap, GPS, speed, grade, or availability fields", () => {
    const detail = normalizeActivityDetail("50", {
      session: { total_distance_m: 1000, avg_speed_mps: 2.5 },
      laps: [
        {
          lap_number: 1,
          total_elapsed_time_s: 600,
          total_distance_m: 1000,
        },
      ],
      records: [
        {
          timestamp: "2026-07-01T07:00:00Z",
          heart_rate_bpm: 130,
          speed_mps: 2.5,
          grade_pct: 6,
          lat_deg: 46.1,
          lon_deg: 13.8,
          has_distance: true,
        },
      ],
    });

    expect(detail.stream).toHaveLength(1);
    expect(detail.stream[0].distanceMeters).toBeNull();
  });

  it("does not synthesize stream altitude from summary, lap, GPS, grade, or availability fields", () => {
    const detail = normalizeActivityDetail("43", {
      session: { total_ascent_m: 220, total_descent_m: 210 },
      laps: [
        {
          lap_number: 1,
          total_elapsed_time_s: 600,
          total_ascent_m: 80,
          total_descent_m: 70,
        },
      ],
      records: [
        {
          timestamp: "2026-07-01T07:00:00Z",
          heart_rate_bpm: 130,
          grade_pct: 6,
          lat_deg: 46.1,
          lon_deg: 13.8,
          has_elevation: true,
        },
      ],
      climbs: [{ elevation_gain_m: 80 }],
    });

    expect(detail.hasElevation).toBe(true);
    expect(detail.stream).toHaveLength(1);
    expect(detail.stream[0].altitudeMeters).toBeNull();
  });
});

describe("KPI measurement source mapping (T0328)", () => {
  it("maps displayed timer Time, not moving or elapsed time, and keeps hiking/walking type keys", () => {
    const paused = normalizeActivity({
      id: 1,
      name: "Steep slow hike",
      type: "hiking",
      start_time: "2026-11-10T08:00:00",
      duration_seconds: 7300,
      moving_duration_seconds: 5100,
      elapsed_duration_seconds: 9100,
    });
    expect(paused).toMatchObject({ sport: "hiking", durationSec: 7300 });
    const walk = normalizeActivity({
      activityId: 2,
      activityType: { typeKey: "walking" },
      startTimeLocal: "2026-11-11T08:00:00",
      duration: 3600,
      movingDuration: 3000,
      elapsedDuration: 4000,
    });
    expect(walk).toMatchObject({ sport: "walking", durationSec: 3600 });
    expect(
      normalizeActivity({
        id: 3,
        type: "hiking",
        start_time: "2026-11-12T08:00:00",
        moving_duration_seconds: 100,
        elapsed_duration_seconds: 200,
      }).durationSec,
    ).toBeNull();
  });
});
