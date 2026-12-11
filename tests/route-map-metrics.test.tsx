// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RouteMap } from "../src/app/dashboard/activity-charts";
import { buildActivityDashboardRoute } from "../src/lib/analytics/activity-dashboard-calculations";

const ROUTE_METRIC_PLAIN_COLOUR = "#f6ece4";
const HEART_RATE_ZONE_COLOURS = { 4: "#f2966b" } as const;

const zones = [
  { zone: 1, lowerBpm: 90, upperBpm: 119 },
  { zone: 2, lowerBpm: 120, upperBpm: 139 },
  { zone: 3, lowerBpm: 140, upperBpm: 154 },
  { zone: 4, lowerBpm: 155, upperBpm: 169 },
  { zone: 5, lowerBpm: 170, upperBpm: null },
] as const;

function northRoute(count: number, { grade = true, heartRate = true } = {}) {
  const route = buildActivityDashboardRoute(
    Array.from({ length: count }, (_, index) => ({
      elapsedSec: index * 60,
      lat: 46 + index * 0.0045,
      lon: 14,
      altitudeMeters: 300 + (index % 5) * 10,
      gradePct: null,
      distanceMeters: index * 500,
      heartRate: heartRate ? 160 : null,
    })),
  );
  route.points = route.points.map((point, index) => ({
    ...point,
    gradePct: grade ? (index % 2 ? 8 : -8) : null,
    speedKmh: 6 + index,
  }));
  return route;
}

function segmentColours() {
  return [...document.querySelectorAll(".route-map-route-line line")].map(
    (line) => line.getAttribute("stroke"),
  );
}

afterEach(cleanup);

describe("inline route map", () => {
  it("shows grade colours and km markers without picker, legend or strip", () => {
    render(<RouteMap route={northRoute(9)} heartRateZones={[...zones]} />);
    expect(new Set(segmentColours()).size).toBe(1);
    expect(segmentColours()[0]).not.toBe(ROUTE_METRIC_PLAIN_COLOUR);
    expect(
      [...document.querySelectorAll(".route-map-km-marker text")].map(
        (text) => text.textContent,
      ),
    ).toEqual(["1", "2", "3"]);
    expect(screen.queryByRole("group", { name: "Route colour" })).toBeNull();
    expect(document.querySelector(".route-map-legend")).toBeNull();
    expect(document.querySelector(".route-elevation-strip")).toBeNull();
    expect(
      screen.getByRole("img", {
        name: /coloured by grade, with start, finish and kilometre markers/,
      }),
    ).toBeTruthy();
  });

  it("hides km markers that would collide with each other or the endpoints", () => {
    const outAndBack = buildActivityDashboardRoute(
      [0, 1, 2, 3, 4, 5, 6, 7, 8].map((index) => ({
        elapsedSec: index * 60,
        lat: 46 + (index <= 4 ? index : 8 - index) * 0.0045,
        lon: 14,
        altitudeMeters: 300,
        gradePct: null,
        distanceMeters: index * 500,
      })),
    );
    expect(outAndBack.kmMarkers.map((marker) => marker.km)).toEqual([1, 2, 3]);
    render(<RouteMap route={outAndBack} />);
    expect(
      [...document.querySelectorAll(".route-map-km-marker text")].map(
        (text) => text.textContent,
      ),
    ).toEqual(["1", "2"]);
  });
});

describe("expanded route map", () => {
  function renderExpanded(route = northRoute(9)) {
    return render(
      <RouteMap
        route={route}
        heartRateZones={[...zones]}
        viewport={{ width: 900, height: 520 }}
        expanded
      />,
    );
  }

  it("defaults to Grade with legend and elevation strip", () => {
    renderExpanded();
    const grade = screen.getByRole("button", { name: "Grade" });
    expect(grade.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText("Grade legend")).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: /^Elevation along the route, 300–340 m, coloured by grade/,
      }),
    ).toBeTruthy();
  });

  it("recolours line, legend and strip when the metric changes", () => {
    renderExpanded();
    const gradeColours = segmentColours();
    fireEvent.click(screen.getByRole("button", { name: "HR zone" }));
    expect(new Set(segmentColours())).toEqual(
      new Set([HEART_RATE_ZONE_COLOURS[4]]),
    );
    expect(segmentColours()).not.toEqual(gradeColours);
    expect(screen.getByLabelText("HR zone legend").textContent).toContain("Z5");
    const stops = [
      ...document.querySelectorAll(".route-elevation-strip stop"),
    ].map((stop) => stop.getAttribute("stop-color"));
    expect(new Set(stops)).toEqual(new Set([HEART_RATE_ZONE_COLOURS[4]]));
    fireEvent.click(screen.getByRole("button", { name: "Speed" }));
    expect(new Set(segmentColours()).size).toBeGreaterThan(1);
    expect(screen.getByLabelText("Speed legend")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Plain" }));
    expect(new Set(segmentColours())).toEqual(
      new Set([ROUTE_METRIC_PLAIN_COLOUR]),
    );
    expect(document.querySelector(".route-map-legend")).toBeNull();
  });

  it("disables metrics without data with a reason and falls back to Plain", () => {
    renderExpanded(northRoute(9, { grade: false, heartRate: false }));
    const grade = screen.getByRole("button", { name: "Grade" });
    expect(grade.getAttribute("aria-disabled")).toBe("true");
    expect(grade.getAttribute("title")).toBe("No grade data for this activity");
    expect(
      screen.getByRole("button", { name: "HR zone" }).getAttribute("title"),
    ).toBe("No heart-rate data for this activity");
    expect(
      screen
        .getByRole("button", { name: "Plain" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(grade);
    expect(
      screen
        .getByRole("button", { name: "Plain" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByText("No grade data for this activity")).toBeTruthy();
  });

  it("shows chart hover and the terrain section on the strip", () => {
    render(
      <RouteMap
        route={northRoute(9)}
        viewport={{ width: 900, height: 520 }}
        selectedSourceElapsedSec={120}
        selectedStoredElapsedInterval={{ start: 60, end: 240 }}
        expanded
      />,
    );
    expect(document.querySelector(".route-map-chart-position")).toBeTruthy();
    expect(document.querySelector(".route-map-terrain-selection")).toBeTruthy();
    expect(
      document.querySelector(".route-elevation-strip-position line"),
    ).toBeTruthy();
    expect(
      document.querySelector(".route-elevation-strip-selection"),
    ).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: /^Elevation along the route.*selected terrain section highlighted$/,
      }),
    ).toBeTruthy();
  });

  it("keeps the route above the elevation strip", () => {
    renderExpanded();
    const ys = [
      ...document.querySelectorAll(".route-map-route-line line"),
    ].flatMap((line) => [
      Number(line.getAttribute("y1")),
      Number(line.getAttribute("y2")),
    ]);
    expect(Math.max(...ys)).toBeLessThanOrEqual(520 - 64);
  });
});
