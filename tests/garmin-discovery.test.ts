import { describe, expect, it } from "vitest";
import { discoveryState } from "../src/lib/garmin/discovery-policy";
import {
  createFakeGarminReader,
  type FakeGarminRemote,
} from "./garmin-reader-fake";

describe("reviewed weekly steps hints, never health coverage", () => {
  it("performs one named range dispatch through the reader and never archives hints", async () => {
    const remote: FakeGarminRemote = {
      calls: [],
      hintSource: "get_weekly_steps",
      weeklySteps: () => ({
        startDate: "2026-02-23",
        endDate: "2026-09-07",
        positiveDates: [],
        weeksWithData: 0,
      }),
    };
    const admit: string[] = [];
    const reader = createFakeGarminReader(remote, {
      admit: () => {
        admit.push("admitted");
      },
      cancelled: () => false,
      remainingMs: () => 1000,
    });
    expect(await reader.weeklySteps("2026-09-07", 52)).toMatchObject({
      weeksWithData: 0,
      positiveDates: [],
    });
    expect(remote.calls).toEqual([
      { method: "weeklySteps", args: ["2026-09-07", 52, undefined] },
    ]);
    expect(admit).toEqual(["admitted"]);
    reader.close();
  });

  it("refuses an out-of-range weekly steps request before any read", async () => {
    const remote: FakeGarminRemote = {
      calls: [],
      weeklySteps: () => {
        throw new Error("unreachable");
      },
    };
    const reader = createFakeGarminReader(remote);
    await expect(reader.weeklySteps("2026-09-07", 53)).rejects.toThrow();
    expect(remote.calls.map((call) => call.method)).toEqual(["weeklySteps"]);
    reader.close();
  });
});

describe("additive discovery compatibility", () => {
  it("leaves v1 untouched and refuses unknown/corrupt discovery instead of resetting", () => {
    const state = discoveryState(null, null, "2026-09-07");
    expect(discoveryState(JSON.stringify(state), null, null)).toEqual(state);
    expect(() =>
      discoveryState(JSON.stringify({ ...state, version: 2 }), null, null),
    ).toThrow("preserve");
    expect(() =>
      discoveryState(
        JSON.stringify({ ...state, positiveDates: ["bad"] }),
        null,
        null,
      ),
    ).toThrow("preserve");
    expect(() =>
      discoveryState(
        JSON.stringify({ ...state, operation: { outcome: "running" } }),
        null,
        null,
      ),
    ).toThrow("preserve");
    expect(
      discoveryState(JSON.stringify(state), "2025-01-01", "2026-09-07"),
    ).toMatchObject({ limit: "2025-01-01", hint: null });
  });

  it.each(["get_weekly_steps", "official_daily_summaries"] as const)(
    "accepts a saved %s hint without recomputing it",
    (source) => {
      const state = discoveryState(null, null, "2026-09-07");
      const saved = {
        ...state,
        hint: {
          source,
          startDate: "2026-02-23",
          endDate: "2026-09-07",
          weeksWithData: 1,
          checkedAt: "2026-09-07T12:00:00.000Z",
        },
      };
      expect(discoveryState(JSON.stringify(saved), null, null)).toEqual(saved);
    },
  );
});
