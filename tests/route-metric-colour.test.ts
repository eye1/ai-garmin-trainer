import { describe, expect, it } from "vitest";
import {
  defaultRouteMetric,
  routeMetricAvailability,
  routeMetricPointColour,
  routeMetricScale,
  routeMetricSegmentColour,
} from "../src/lib/analytics/route-metric-colour";

const ROUTE_METRIC_MISSING_COLOUR = "#9c94a8";
const ROUTE_METRIC_PLAIN_COLOUR = "#f6ece4";
const HEART_RATE_ZONE_COLOURS = {
  1: "#7f9bd0",
  2: "#8fb58a",
  3: "#f2c07e",
  4: "#f2966b",
  5: "#d9607a",
} as const;

const zones = [
  { zone: 1, lowerBpm: 100, upperBpm: 119 },
  { zone: 2, lowerBpm: 120, upperBpm: 139 },
  { zone: 3, lowerBpm: 140, upperBpm: 154 },
  { zone: 4, lowerBpm: 155, upperBpm: 169 },
  { zone: 5, lowerBpm: 170, upperBpm: null },
] as const;

function point(
  gradePct: number | null,
  heartRateBpm: number | null = null,
  speedKmh: number | null = null,
) {
  return { gradePct, heartRateBpm, speedKmh };
}

describe("grade colour", () => {
  const scale = routeMetricScale("grade", [], []);

  it("uses the diverging ramp anchors and clamps outside −15 % … +20 %", () => {
    expect(routeMetricPointColour(scale, point(0))).toBe("#f4f1d0");
    expect(routeMetricPointColour(scale, point(-15))).toBe("#2b83ba");
    expect(routeMetricPointColour(scale, point(-40))).toBe("#2b83ba");
    expect(routeMetricPointColour(scale, point(20))).toBe("#9e0142");
    expect(routeMetricPointColour(scale, point(55))).toBe("#9e0142");
  });

  it("interpolates between anchors", () => {
    expect(routeMetricPointColour(scale, point(3))).toBe("#f9d099");
  });

  it("marks missing values and averages segment ends", () => {
    expect(routeMetricPointColour(scale, point(null))).toBe(
      ROUTE_METRIC_MISSING_COLOUR,
    );
    expect(routeMetricSegmentColour(scale, point(0), point(6))).toBe(
      routeMetricPointColour(scale, point(3)),
    );
    expect(routeMetricSegmentColour(scale, point(null), point(6))).toBe(
      "#fdae61",
    );
    expect(routeMetricSegmentColour(scale, point(null), point(null))).toBe(
      ROUTE_METRIC_MISSING_COLOUR,
    );
  });
});

describe("HR zone colour", () => {
  it("classifies with inclusive bounds like the zone chart", () => {
    const scale = routeMetricScale("hrZone", [], zones);
    const colour = (bpm: number) =>
      routeMetricPointColour(scale, point(null, bpm));
    expect(colour(99)).toBe(ROUTE_METRIC_MISSING_COLOUR);
    expect(colour(100)).toBe(HEART_RATE_ZONE_COLOURS[1]);
    expect(colour(119)).toBe(HEART_RATE_ZONE_COLOURS[1]);
    expect(colour(119.5)).toBe(ROUTE_METRIC_MISSING_COLOUR);
    expect(colour(154)).toBe(HEART_RATE_ZONE_COLOURS[3]);
    expect(colour(210)).toBe(HEART_RATE_ZONE_COLOURS[5]);
  });

  it("bounds open-ended zones by the next zone's lower bound", () => {
    const lowerOnly = zones.map((zone) => ({ ...zone, upperBpm: null }));
    const scale = routeMetricScale("hrZone", [], lowerOnly);
    const colour = (bpm: number) =>
      routeMetricPointColour(scale, point(null, bpm));
    expect(colour(99)).toBe(ROUTE_METRIC_MISSING_COLOUR);
    expect(colour(100)).toBe(HEART_RATE_ZONE_COLOURS[1]);
    expect(colour(119.9)).toBe(HEART_RATE_ZONE_COLOURS[1]);
    expect(colour(120)).toBe(HEART_RATE_ZONE_COLOURS[2]);
    expect(colour(160)).toBe(HEART_RATE_ZONE_COLOURS[4]);
    expect(colour(200)).toBe(HEART_RATE_ZONE_COLOURS[5]);
  });

  it("uses the zone chart colours and a zone legend", () => {
    const scale = routeMetricScale("hrZone", [], zones);
    expect(routeMetricPointColour(scale, point(null, 160))).toBe(
      HEART_RATE_ZONE_COLOURS[4],
    );
    expect(routeMetricPointColour(scale, point(null, 80))).toBe(
      ROUTE_METRIC_MISSING_COLOUR,
    );
    expect(scale.legend).toEqual({
      kind: "zones",
      title: "HR zone",
      zones: [1, 2, 3, 4, 5].map((zone) => ({
        label: `Z${zone}`,
        colour: HEART_RATE_ZONE_COLOURS[zone as 1 | 2 | 3 | 4 | 5],
      })),
    });
  });
});

describe("speed colour", () => {
  it("scales over the activity's p5–p95 and clamps outliers", () => {
    const points = Array.from({ length: 100 }, (_, index) =>
      point(null, null, index + 1),
    );
    const scale = routeMetricScale("speed", points, []);
    const slowest = routeMetricPointColour(scale, point(null, null, 5));
    expect(routeMetricPointColour(scale, point(null, null, 1))).toBe(slowest);
    expect(slowest).toBe("#5e3c99");
    expect(routeMetricPointColour(scale, point(null, null, 95))).toBe(
      "#f38ba8",
    );
    expect(routeMetricPointColour(scale, point(null, null, 50))).toBe(
      "#a6e3a1",
    );
    expect(scale.legend).toMatchObject({
      ticks: ["5.0 km/h", "", "95 km/h"],
    });
  });

  it("stays finite when every speed is equal", () => {
    const scale = routeMetricScale(
      "speed",
      [point(null, null, 8), point(null, null, 8)],
      [],
    );
    expect(routeMetricPointColour(scale, point(null, null, 8))).toMatch(
      /^#[0-9a-f]{6}$/,
    );
  });
});

describe("plain colour and availability", () => {
  it("draws plain routes in one colour without a legend", () => {
    const scale = routeMetricScale("plain", [], []);
    expect(routeMetricPointColour(scale, point(null))).toBe(
      ROUTE_METRIC_PLAIN_COLOUR,
    );
    expect(scale.legend).toBeNull();
  });

  it("disables metrics without data, with a reason, and defaults to Plain", () => {
    const availability = routeMetricAvailability(
      [point(null), point(null)],
      [],
    );
    expect(availability).toEqual({
      grade: "No grade data for this activity",
      hrZone: "No HR zones configured",
      speed: "No speed data for this activity",
      plain: null,
    });
    expect(defaultRouteMetric(availability)).toBe("plain");
    expect(
      routeMetricAvailability([point(null), point(null)], zones).hrZone,
    ).toBe("No heart-rate data for this activity");
  });

  it("enables every metric with data and defaults to Grade", () => {
    const availability = routeMetricAvailability(
      [point(1, 130, 9), point(2, 131, 10)],
      zones,
    );
    expect(Object.values(availability).every((reason) => reason === null)).toBe(
      true,
    );
    expect(defaultRouteMetric(availability)).toBe("grade");
  });
});
