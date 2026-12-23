import { describe, expect, it } from "vitest";
import {
  activityChartIntervals,
  activityListSummary,
  activityMapSampleSec,
  activityPresentation,
  isSnowSport,
} from "../src/app/dashboard/activity-presentation";
import { emptyLap, sparseStrength, supplement } from "./activity-fixtures";

it.each([
  ["strength_training", 4500, 0, "0 kcal · 1h 00m"],
  ["strength_training", 4500, NaN, "1h 00m"],
  ["resort_skiing", 4500, null, "4.50 km · 1h 00m"],
  ["resort_skiing", 0, null, "0.00 km · 1h 00m"],
  ["resort_snowboarding", undefined, null, "— · 1h 00m"],
  ["resort_snowboarding", -1, null, "— · 1h 00m"],
  ["resort_snowboarding", Infinity, null, "— · 1h 00m"],
  ["backcountry_skiing", 4500, null, "10.00 km · 1h 00m"],
  ["running", 4500, null, "10.00 km · 1h 00m"],
] as const)(
  "summarizes %s with snow distance %s and calories %s",
  (sport, snowRunDistanceMeters, calories, text) => {
    expect(
      activityListSummary({
        ...sparseStrength().activity,
        sport,
        snowRunDistanceMeters,
        calories,
        distanceMeters: 10000,
        durationSec: 3600,
      }),
    ).toBe(text);
  },
);

it.each([
  ["running", 158, 79.5, "158 steps/min", "79.5 strides/min"],
  ["hiking", null, 30.8, "≈ 62 steps/min", "30.8 strides/min"],
  ["road_biking", 85, 88.4, "88.4 rpm", undefined],
  ["cycling", 85, null, "85 steps/min", undefined],
  ["rowing", null, 24.5, "24.5 cycles/min", undefined],
  ["rowing", 150, 24.5, "150 steps/min", "24.5 cycles/min"],
  ["walking", 112.5, null, "112.5 steps/min", undefined],
  ["running", 0, null, "0 steps/min", undefined],
  ["running", null, NaN, "Unavailable", undefined],
] as const)(
  "presents %s cadence from list %s and FIT %s",
  (sport, avgSpm, avgCpm, value, detail) => {
    const data = sparseStrength();
    data.activity.sport = sport;
    data.supplement = supplement({
      listCadence: { avgSpm, maxSpm: 231, strideLengthCm: null },
      fitCadence: { avgCpm, stepLengthM: null },
    });
    const cadence = activityPresentation(data).summary.filter(
      ({ label }) => label === "Cadence",
    );
    expect(cadence).toEqual(
      value === "Unavailable"
        ? []
        : [
            {
              label: "Cadence",
              value,
              available: true,
              ...(detail ? { detail } : {}),
            },
          ],
    );
  },
);

it.each([
  [7, "+7 points"],
  [-12, "−12 points"],
  [0, "0 points"],
  [null, "Unavailable"],
] as const)(
  "presents battery change %s and rounds measured lengths",
  (bodyBatteryDelta, value) => {
    const data = sparseStrength();
    data.supplement = supplement({
      bodyBatteryDelta,
      listCadence: { avgSpm: null, maxSpm: 231, strideLengthCm: 61.54 },
      fitCadence: { avgCpm: null, stepLengthM: 1.037 },
    });
    expect(activityPresentation(data).summary).toEqual([
      ...(bodyBatteryDelta === null
        ? []
        : [{ label: "Body Battery change", value, available: true }]),
      { label: "Stride length", value: "61.5 cm", available: true },
      { label: "Step length", value: "1.04 m", available: true },
    ]);
  },
);

it.each([
  ["strength_training", ["Duration", "Elevation gain", "Calories"]],
  [
    "running",
    [
      "Duration",
      "Distance",
      "Elevation gain",
      "Elevation loss",
      "Calories",
      "Avg HR",
      "Max HR",
      "Steps",
    ],
  ],
] as const)(
  "selects summary fields for %s without masking measured zeros",
  (sport, labels) => {
    const data = sparseStrength();
    Object.assign(data.activity, {
      sport,
      durationSec: 0,
      elevationGainMeters: 0,
      calories: 0,
      steps: Infinity,
    });
    data.supplement = supplement();
    const { summary } = activityPresentation(data);
    expect(summary.map(({ label }) => label)).toEqual(labels);
    expect(
      summary.filter(({ available }) => available).map(({ value }) => value),
    ).toEqual(["0m", "0 m", "0"]);
  },
);

it.each([
  [null, [], null],
  [0, [["Moderate", "0 min"]], null],
  [
    0,
    [
      ["Total", "0 min"],
      ["Moderate", "0 min"],
      ["Vigorous", "0 min"],
    ],
    0,
  ],
] as const)(
  "includes only supported strength intensity with moderate %s and expected rows %j",
  (moderateIntensityMinutes, rows, vigorousIntensityMinutes) => {
    const data = sparseStrength();
    Object.assign(data.activity, {
      moderateIntensityMinutes,
      vigorousIntensityMinutes,
      anaerobicTrainingEffect: 0,
      trainingLoad: 0,
      trainingEffectLabel: " __aErObIc___BASE__ ",
    });
    const { intensity, trainingEffect } = activityPresentation(data);
    expect(intensity.map(({ label, value }) => [label, value])).toEqual(rows);
    expect(trainingEffect.map(({ label, value }) => [label, value])).toEqual([
      ["Anaerobic", "0.0"],
      ["Primary Benefit", "Aerobic Base"],
      ["Exercise Load", "0"],
    ]);
  },
);

describe("strength chart visibility", () => {
  it.each([
    ["running", false, false, [true, true, true, true, true]],
    ["strength_training", false, false, [false, false, false, false, false]],
    ["strength_training", true, false, [false, false, false, false, false]],
    ["strength_training", true, true, [true, true, true, true, true]],
  ] as const)(
    "shows the %s charts with availability %s and usable data %s",
    (sport, flagged, usable, visible) => {
      const data = sparseStrength();
      data.activity.sport = sport;
      Object.assign(data.detail, {
        hasHeartRate: flagged,
        hasElevation: flagged,
      });
      if (flagged) data.charts.speed!.status = "available";
      data.charts.points = [0, 60].map((elapsedSec) => ({
        elapsedSec,
        heartRate: elapsedSec && !usable ? NaN : 130,
        altitudeMeters: elapsedSec && !usable ? Infinity : 0,
        speedKmh: elapsedSec && usable ? 2 : 0,
        gradePct: null,
      }));
      if (flagged) {
        data.route.status = "available";
        data.heartRateZones.status = "available";
      }
      if (usable) {
        data.route.bounds = {
          minLat: 1,
          maxLat: 2,
          minLon: 1,
          maxLon: 2,
          minAltitudeMeters: null,
          maxAltitudeMeters: null,
        };
        data.route.points = [1, 2].map((lat) => ({
          elapsedSec: lat,
          lat,
          lon: lat,
          altitudeMeters: null,
          gradePct: null,
        }));
        data.heartRateZones.buckets = [
          {
            zone: 1,
            label: null,
            lowerBpm: 100,
            upperBpm: null,
            seconds: 0,
            percent: 0,
          },
        ];
      }
      const { heartRate, elevation, speed, showRoute, zones } =
        activityPresentation(data);
      expect([heartRate, elevation, speed, showRoute, zones]).toEqual(visible);
    },
  );
});

it.each([
  ["strength_training", 0, false],
  ["strength_training", 1, false],
  ["strength_training", 2, true],
  ["running", 0, false],
  ["hiking", 1, false],
  ["cycling", 2, true],
  ["future_sport", 2, true],
] as const)(
  "shows lap details for %s from %s source rows, not their metadata",
  (sport, count, shown) => {
    const data = sparseStrength();
    data.activity.sport = sport;
    data.detail.lapCount = count < 2 ? 99 : 0;
    data.detail.hasLaps = count < 2;
    data.laps = Array.from({ length: count }, (_, i) => ({
      ...emptyLap,
      lapNumber: i + 1,
      durationSec: 60,
    }));
    expect(activityPresentation(data).showLapDetails).toBe(shown);
  },
);

it.each([
  [0, ["Duration", "Elev +/−"], ["1m", null, null, "0 km/h", null, "0 m / —"]],
  [
    2,
    ["Duration", "Avg Speed", "Elev +/−"],
    ["1m", null, null, "7.2 km/h", null, "0 m / —"],
  ],
] as const)(
  "keeps only evidenced strength lap columns with speed %s",
  (avgSpeedMps, columns, cells) => {
    const data = sparseStrength();
    data.laps = [
      {
        ...emptyLap,
        durationSec: 60,
        distanceMeters: 0,
        avgSpeedMps,
        elevationGainMeters: 0,
      },
      { ...emptyLap, lapNumber: 2 },
    ];
    const shown = activityPresentation(data);
    expect(shown.showLapDetails).toBe(true);
    expect(shown.lapColumns.map(({ label }) => label)).toEqual(columns);
    expect(shown.visibleLaps).toEqual([
      { lapNumber: 1, cells, zones: undefined },
    ]);
  },
);

it.each([
  ["resort_snowboarding", "populated", true, true],
  ["resort_snowboarding", "failed", true, true],
  ["resort_snowboarding", "empty", true, true],
  ["resort_snowboarding", "unavailable", true, true],
  ["backcountry_snowboarding", "not_imported", true, true],
  ["resort_snowboarding", "populated", false, true],
  ["running", "populated", true, false],
  ["hiking", "populated", true, false],
  ["walking", "populated", true, false],
  ["cycling", "populated", true, false],
  ["strength_training", "populated", true, false],
] as const)(
  "uses stored individual runs for lap suppression in %s with %s coverage",
  (sport, status, hasRuns, snow) => {
    const data = sparseStrength();
    data.activity.sport = sport;
    data.laps = [
      { ...emptyLap, durationSec: 60 },
      { ...emptyLap, lapNumber: 2 },
    ];
    const sup = supplement({
      snowTotals: [
        {
          splitType: "SKI_RUN_SPLIT",
          count: 1,
          durationSec: null,
          distanceMeters: null,
          bestSplitDistanceMeters: null,
          maxSpeedMps: null,
        },
      ],
    });
    sup.coverage.snow_run_lift_splits = { status, reason: null };
    sup.snowRuns = {
      total: 1,
      returned: hasRuns ? 1 : 0,
      truncated: false,
      relevant: true,
      entries: hasRuns
        ? [
            {
              splitKey: "index:1",
              timerSeconds: 30,
              distanceMeters: 400,
              ascentMeters: null,
              descentMeters: null,
              avgSpeedMps: null,
              maxSpeedMps: null,
            },
          ]
        : [],
    };
    data.supplement = sup;
    expect(isSnowSport(sport)).toBe(snow);
    expect(activityPresentation(data).showLapDetails).toBe(!(snow && hasRuns));
  },
);

it.each([
  ["elapsed", 2, 3, 60, true, { start: 5, end: 9 }],
  ["sample_index_limited", 2, 3, 60, true, { start: 5, end: 9 }],
  ["timestamp_derived", 2, 2, 60, true, { start: 60, end: 120 }],
  ["timestamp_derived", 2, 3, 60, false, null],
  ["timestamp_derived", 2, 2, null, true, null],
] as const)(
  "aligns %s charts for %s source pts / %s terrain pts and start %s",
  (
    timeScaleStatus,
    sourcePointCount,
    inputPoints,
    startTimeSec,
    aligned,
    chartInterval,
  ) => {
    expect(
      activityChartIntervals(
        { timeScaleStatus, sourcePointCount },
        inputPoints,
        {
          startStoredElapsedSec: 5,
          endStoredElapsedSec: 9,
          startTimeSec,
          endTimeSec: 120,
        },
      ),
    ).toEqual({
      aligned,
      chartInterval,
      storedElapsedInterval: { start: 5, end: 9 },
    });
  },
);

it("returns no interval without a selected section", () => {
  expect(activityChartIntervals(undefined, undefined, undefined)).toEqual({
    aligned: true,
    chartInterval: null,
    storedElapsedInterval: null,
  });
});

it.each([
  ["heartRate", true, true, 0],
  ["heartRate", true, false, null],
  ["altitudeMeters", true, true, 0],
  ["altitudeMeters", false, true, null],
  ["speedKmh", true, true, 0],
  ["speedKmh", true, false, null],
  ["speedKmh", false, true, null],
] as const)(
  "selects a %s route key only when visible (%s) and supported (%s)",
  (owner, visible, supported, selected) => {
    const data = sparseStrength();
    data.detail.hasHeartRate = supported;
    data.detail.hasElevation = supported;
    data.charts.speed!.status = supported ? "available" : "missing_speed";
    const model = { heartRate: visible, elevation: visible, speed: visible };
    expect(
      activityMapSampleSec(data, model, { owner, sourceElapsedSec: 0 }),
    ).toBe(selected);
  },
);
