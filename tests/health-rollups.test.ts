import { describe, expect, it } from "vitest";
import {
  hasSeparateSleepRollup,
  healthRollups,
  healthRollupWindow,
  recordedTotalCalories,
} from "../src/app/dashboard/health-rollups";
import { healthDay } from "./health-day-fixture";

const julyDays = ["2026-07-24", "2026-07-23", "2026-07-22", "2026-07-21"];

describe("Health rollups", () => {
  it.each([
    ["steps", 10],
    ["intensityMinutes", 10],
    ["activeCalories", 10],
    ["restingCalories", 10],
    ["sleepMinutes", 5],
    ["sleepScore", 5],
    ["sleepDeepMinutes", 5],
    ["sleepLightMinutes", 5],
    ["sleepRemMinutes", 5],
    ["sleepAwakeMinutes", 5],
    ["sleepNapMinutes", 5],
    ["restingHeartRate", 5],
    ["hrvMs", 5],
    ["stressAvg", 5],
  ] as const)(
    "aggregates %s over finite values including zero",
    (field, expected) => {
      const values = [10, 0, null, NaN];
      const days = julyDays.map((date, index) =>
        healthDay(date, { [field]: values[index] }),
      );
      expect(healthRollups(days, "weekly")[0][field]).toBe(expected);
    },
  );

  it("keeps all-unavailable fields null and uses only the recorded total or legacy calories in sums", () => {
    const days = [
      healthDay("2026-07-22", {
        totalCalories: Infinity,
        calories: 300,
        steps: null,
        sleepScore: null,
      }),
      healthDay("2026-07-21", {
        totalCalories: null,
        calories: 140,
        steps: Infinity,
        sleepScore: NaN,
      }),
      healthDay("2026-07-20", {
        totalCalories: 0,
        calories: 999,
        steps: NaN,
        sleepScore: Infinity,
      }),
      healthDay("2026-07-12", { totalCalories: null, calories: null }),
    ];
    expect(healthRollups(days, "weekly")).toMatchObject([
      { key: "2026-07-06", totalCalories: null },
      { key: "2026-07-20", totalCalories: 140, steps: null, sleepScore: null },
    ]);
  });

  it.each([
    [undefined, null],
    [null, null],
    [{ calories: 23 }, 23],
    [{ totalCalories: null, calories: 23 }, 23],
    [{ totalCalories: 0, calories: 23 }, 0],
    [{ totalCalories: NaN, calories: 23 }, NaN],
    [{ totalCalories: Infinity, calories: 23 }, Infinity],
  ] as const)("selects the nullish recorded total for %j", (day, expected) => {
    expect(recordedTotalCalories(day)).toBe(expected);
  });

  it("groups Sunday and Monday into UTC Monday weeks and keeps periods oldest first", () => {
    const days = ["2026-08-03", "2026-08-02", "2026-08-01", "2026-07-26"].map(
      (date) => healthDay(date),
    );
    const result = healthRollups(days, "weekly");
    expect(result.map(({ key, dayCount }) => [key, dayCount])).toEqual([
      ["2026-07-20", 1],
      ["2026-07-27", 2],
      ["2026-08-03", 1],
    ]);
    expect(result[1].label).toBe(
      `Week of ${new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "long",
        day: "numeric",
      }).format(new Date(2026, 6, 27))}`,
    );
    expect(days.map(({ date }) => date)).toEqual([
      "2026-08-03",
      "2026-08-02",
      "2026-08-01",
      "2026-07-26",
    ]);
  });

  it("groups by calendar month and formats the first day in UTC, including across years", () => {
    const days = ["2027-01-03", "2027-01-01", "2026-12-31"].map((date) =>
      healthDay(date),
    );
    const result = healthRollups(days, "monthly");
    expect(result.map(({ key, dayCount }) => [key, dayCount])).toEqual([
      ["2026-12", 1],
      ["2027-01", 2],
    ]);
    expect(result[1].label).toBe(
      new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "short",
        timeZone: "UTC",
      }).format(Date.UTC(2027, 0, 1)),
    );
  });

  it.each([
    ["weekly", "Week of unknown"],
    ["monthly", "unknown"],
  ] as const)(
    "preserves the unparseable key and label in %s mode",
    (mode, label) => {
      expect(healthRollups([healthDay("unknown")], mode)).toMatchObject([
        { key: "unknown", label },
      ]);
    },
  );

  it.each([
    [null, null, false],
    [NaN, Infinity, false],
    [0, null, true],
    [null, 8, true],
  ] as const)(
    "shows separate sleep for finite awake=%s or nap=%s",
    (sleepAwakeMinutes, sleepNapMinutes, visible) => {
      const rollups = healthRollups(
        [
          healthDay("2026-07-21", { sleepAwakeMinutes, sleepNapMinutes }),
          healthDay("2026-06-02", {
            sleepAwakeMinutes: null,
            sleepNapMinutes: null,
          }),
        ],
        "weekly",
      );
      expect(hasSeparateSleepRollup(rollups)).toBe(visible);
    },
  );
});

describe("Health rollup window", () => {
  const periods = Array.from({ length: 17 }, (_, index) =>
    healthDay(
      new Date(Date.UTC(2026, 16 - index, 1)).toISOString().slice(0, 10),
    ),
  );
  const rollups = healthRollups(periods, "monthly");

  it.each([
    [0, 0, 9, 17, true, false],
    [1, 1, 1, 9, true, true],
    [2, 2, 0, 1, false, true],
    [9, 2, 0, 1, false, true],
  ] as const)(
    "shows the expected eight-period window for page %i",
    (requested, page, start, end, canBrowseOlder, canBrowseNewer) => {
      const rangeLabel =
        end - start === 1
          ? rollups[start].label
          : `${rollups[start].label} – ${rollups[end - 1].label}`;
      expect(healthRollupWindow(rollups, requested)).toEqual({
        rollups: rollups.slice(start, end),
        page,
        rangeLabel,
        canBrowseOlder,
        canBrowseNewer,
      });
    },
  );

  it("does not offer paging without any recorded periods", () => {
    expect(healthRollupWindow([], 3)).toEqual({
      rollups: [],
      page: 0,
      rangeLabel: "No available periods",
      canBrowseOlder: false,
      canBrowseNewer: false,
    });
  });
});
