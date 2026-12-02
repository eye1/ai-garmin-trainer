import { afterEach, describe, expect, it } from "vitest";
import {
  latestFreshness,
  latestHealthDates,
  localDate,
  transitionToCoverage,
} from "../src/lib/garmin/latest-policy";

const timezone = process.env.TZ;
afterEach(() => {
  process.env.TZ = timezone;
});

const storedDownload = {
  final: true,
  source: "download" as const,
  downloadedAt: "2026-03-29T10:00:00.000Z",
  dayEndedAt: "2026-03-28T23:00:00.000Z",
  primaryId: "watch",
  uploadedAt: "2026-03-28T23:00:01.000Z",
  uploadedThrough: "2026-03-28T23:00:01.999Z",
};

describe("local daily-health freshness compatibility", () => {
  it("parses stored MCP-era download and legacy entries without recomputing finality", () => {
    process.env.TZ = "Europe/Prague";
    const state = {
      version: 1,
      startDate: "2026-03-20",
      days: { "2026-03-28": storedDownload },
      profileDay: null,
      ftpDay: null,
      fitActivity: null,
    };
    expect(
      latestFreshness(JSON.stringify(state), [], "2026-03-29", null),
    ).toEqual(state);
  });

  it("rejects corrupt stored download entries and keeps the saved state unchanged", () => {
    const state = {
      version: 1,
      startDate: "2026-03-20",
      profileDay: null,
      ftpDay: null,
      fitActivity: null,
    };
    for (const bad of [
      { ...storedDownload, uploadedThrough: "2026-03-28T23:00:00.000Z" },
      { ...storedDownload, uploadedThrough: "2026-03-29T10:00:00.000Z" },
      { ...storedDownload, uploadedThrough: "not-an-instant" },
      { ...storedDownload, uploadedAt: null, final: false },
    ])
      expect(() =>
        latestFreshness(
          JSON.stringify({ ...state, days: { "2026-03-28": bad } }),
          [],
          "2026-03-29",
          null,
        ),
      ).toThrow();
  });

  it("moves stored download finality to legacy outside the recheck window through transitionToCoverage", () => {
    const state = latestFreshness(
      JSON.stringify({
        version: 1,
        startDate: "2026-03-01",
        days: {
          "2026-03-01": storedDownload,
          "2026-03-28": storedDownload,
        },
        profileDay: null,
        ftpDay: null,
        fitActivity: null,
      }),
      [],
      "2026-03-29",
      null,
    );
    const moved = transitionToCoverage(
      state,
      "2026-03-29",
      new Date("2026-03-29T10:00:00Z"),
    );
    expect(moved.days["2026-03-01"]).toEqual({ final: true, source: "legacy" });
    expect(moved.days["2026-03-28"]).toBeUndefined();
    expect(moved.coverageTransition).toMatchObject({
      version: 1,
      recheckedFrom: "2026-03-16",
    });
  });

  it("initializes only stored older days once; preserves a >14-day forward backlog and missing gaps", () => {
    const state = latestFreshness(
      null,
      ["2025-01-01", "2026-11-01", "2026-11-15"],
      "2026-11-16",
      null,
    );
    expect(state.days["2025-01-01"]).toEqual({ final: true, source: "legacy" });
    expect(state.days["2026-11-01"].final).toBe(true);
    expect(state.days["2026-11-15"]).toBeUndefined();
    expect(state.startDate).toBe("2026-11-03");
    expect(
      latestFreshness(JSON.stringify(state), [], "2026-12-20", null),
    ).toEqual(state);
    const dates = latestHealthDates(
      state,
      ["2025-01-01", "2026-11-01", "2026-11-15"],
      "2026-12-20",
      null,
    );
    expect(dates).toHaveLength(48);
    expect(dates[0]).toBe("2026-11-03");
    expect(dates.at(-1)).toBe("2026-12-20");
    state.days["2026-11-20"] = { final: true, source: "legacy" };
    expect(
      latestHealthDates(state, ["2026-11-20"], "2026-12-20", "2026-11-10"),
    ).toContain("2026-11-19");
  });

  it("rejects corrupt/new state unchanged and never reattributes UTC day keys", () => {
    for (const raw of [
      "{",
      '{"version":2}',
      '{"version":1,"startDate":"2026-02-30"}',
    ])
      expect(() => latestFreshness(raw, [], "2026-11-16", null)).toThrow();
    process.env.TZ = "America/Los_Angeles";
    expect(localDate(new Date("2026-01-01T01:00:00Z"))).toBe("2025-12-31");
  });
});
