/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeMapViewportFor } from "../src/app/dashboard/activity-charts";
import { ActivityView } from "../src/app/dashboard/activity-view";
import type { ActivityDashboardPayload } from "../src/app/dashboard/contracts";
import { buildActivityDashboardRoute } from "../src/lib/analytics/activity-dashboard-calculations";
import { stubNativeDialog } from "./native-dialog-stub";

const chartPoints = [0, 60, 120, 180].map((elapsedSec, index) => ({
  elapsedSec,
  sourceElapsedSec: elapsedSec,
  heartRate: [100, 130, 150, 120][index]!,
  altitudeMeters: [200, 210, 230, 220][index]!,
  speedKmh: [3, 5, 6, 4][index]!,
  gradePct: null,
}));
const routePoints = [0, 60, 120, 180].map((elapsedSec) => ({
  elapsedSec,
  lat: 40 + elapsedSec / 10000,
  lon: 10 + elapsedSec / 10000,
  altitudeMeters: null,
  gradePct: null,
}));
const zoneBuckets = [5, 4, 3, 2, 1].map((zone) => ({
  zone,
  label: `Zone ${zone}`,
  lowerBpm: 80 + zone * 10,
  upperBpm: 90 + zone * 10,
  seconds: 60,
  percent: 20,
}));

function payload(
  overrides: {
    id?: string;
    label?: string;
    hr?: boolean;
    route?: boolean;
    zones?: boolean;
    sport?: string;
  } = {},
): ActivityDashboardPayload {
  const {
    id = "act-1",
    label = "Authored run",
    hr = true,
    route = true,
    zones = true,
    sport = "running",
  } = overrides;
  return {
    activity: {
      garminId: id,
      name: null,
      label,
      sport,
      date: "2026-10-13",
      startedAt: "2026-10-13T07:00:00Z",
      detailStatus: null,
      durationSec: 3600,
      distanceMeters: 8000,
      elevationGainMeters: 100,
      elevationLossMeters: 90,
      calories: 500,
      avgHeartRate: 130,
      maxHeartRate: 170,
      steps: 9000,
      trainingEffect: 3,
      anaerobicTrainingEffect: 1,
      trainingEffectLabel: null,
      trainingLoad: 80,
      moderateIntensityMinutes: 10,
      vigorousIntensityMinutes: 5,
      totalIntensityMinutes: 20,
    },
    detail: {
      status: "available",
      hasHeartRate: hr,
      hasElevation: true,
      hasLaps: false,
      recordCount: 4,
      lapCount: 0,
    },
    charts: {
      downsampled: false,
      sourcePointCount: 4,
      pointCount: 4,
      maxPoints: 400,
      domainStartSec: 0,
      domainEndSec: 180,
      timeScaleStatus: "elapsed",
      timeScaleMessage: null,
      points: chartPoints,
      speed: {
        status: "available",
        sourcePointCount: 4,
        pointCount: 4,
        message: "Speed available",
      },
    } as ActivityDashboardPayload["charts"],
    route: route
      ? buildActivityDashboardRoute(routePoints)
      : {
          status: "missing_gps",
          sourcePointCount: 0,
          pointCount: 0,
          maxPoints: 400,
          simplified: false,
          bounds: null,
          points: [],
          message: "Route unavailable",
        },
    heartRateZones: {
      status: zones ? "available" : "missing_zones",
      timeSource: null,
      zoneSource: null,
      zoneStatus: "available",
      formula: null,
      classifiedSeconds: zones ? 300 : 0,
      unclassifiedSeconds: 0,
      noHeartRateSeconds: 0,
      activityDurationSec: null,
      sourceTotalSeconds: null,
      message: null,
      buckets: zones ? zoneBuckets : [],
    } as unknown as ActivityDashboardPayload["heartRateZones"],
    laps: [],
  };
}

function view(dashboard: ActivityDashboardPayload): ReactElement {
  return (
    <ActivityView
      activitySelectorCollapsed={false}
      closeActivityDashboard={() => {}}
      activityDashboardCloseRef={{ current: null }}
      setActivitySelectorCollapsed={() => {}}
      activitySearchQuery=""
      setActivitySearchQuery={() => {}}
      activityListMessage=""
      handleActivityListScroll={() => {}}
      activityListState="loaded"
      activities={[dashboard.activity]}
      selectedActivityId={dashboard.activity.garminId}
      runInBackground={() => {}}
      selectActivityDashboard={() => Promise.resolve()}
      isActivityListLoadingMore={false}
      activityListNextOffset={null}
      activityListTotalApprox={1}
      activityDashboardState="loaded"
      activityDashboard={dashboard}
    />
  );
}

const enlargeButton = (title: string) =>
  screen.queryByRole("button", { name: `Enlarge ${title}` });
const dialog = () => document.querySelector("dialog");
const mapSvg = (root: ParentNode = document) =>
  root.querySelector<SVGSVGElement>(".route-map-svg")!;

beforeEach(() => {
  stubNativeDialog();
  vi.spyOn(SVGElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: 320,
    height: 120,
    right: 320,
    bottom: 120,
    toJSON: () => ({}),
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Activity widget enlarge modal", () => {
  it("offers an enlarge button for each of the five widgets", () => {
    render(view(payload()));
    for (const title of [
      "Heart rate",
      "Elevation profile",
      "Speed",
      "Route map",
      "Time in HR zones",
    ]) {
      const button = enlargeButton(title)!;
      expect(button.getAttribute("aria-haspopup")).toBe("dialog");
      expect(button.getAttribute("title")).toBe(`Enlarge ${title}`);
    }
    expect(dialog()).toBeNull();
  });

  it("offers no button for empty or unavailable widgets", () => {
    render(view(payload({ hr: false, route: false, zones: false })));
    expect(enlargeButton("Heart rate")).toBeNull();
    expect(enlargeButton("Route map")).toBeNull();
    expect(enlargeButton("Time in HR zones")).toBeNull();
    expect(enlargeButton("Elevation profile")).not.toBeNull();
  });

  it("keeps HR zones enlargeable when a strength activity hides the route", () => {
    render(view(payload({ sport: "strength_training", route: false })));
    expect(enlargeButton("Route map")).toBeNull();
    expect(enlargeButton("Time in HR zones")).not.toBeNull();
  });

  it("opens one titled modal showing a fresh interactive chart, then closes with Close and returns focus", () => {
    render(view(payload()));
    const opener = enlargeButton("Heart rate")!;
    opener.focus();
    fireEvent.click(opener);
    const modal = dialog()!;
    expect(modal.open).toBe(true);
    expect(modal.getAttribute("aria-label")).toBe("Heart rate");
    expect(
      within(modal).getByRole("heading", { name: "Heart rate" }),
    ).toBeTruthy();
    expect(within(modal).queryByRole("button", { name: /Enlarge/ })).toBeNull();
    const svg = within(modal).getByRole("img", {
      name: "Heart rate over elapsed time",
    });
    fireEvent.keyDown(svg, { key: "ArrowRight" });
    expect(within(modal).getByText(/Avg 130 bpm/)).toBeTruthy();
    expect(document.activeElement).toBe(
      within(modal).getByRole("button", { name: "Close" }),
    );
    fireEvent.click(within(modal).getByRole("button", { name: "Close" }));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it.each(["Heart rate", "Elevation profile", "Speed"])(
    "shows the %s pause band inline and in the enlarged chart",
    (title) => {
      const dashboard = payload();
      dashboard.charts.points = [0, 10, 20, 200, 210].map((elapsedSec) => ({
        elapsedSec,
        sourceElapsedSec: elapsedSec,
        heartRate: 100 + elapsedSec / 10,
        altitudeMeters: 200 + elapsedSec / 10,
        speedKmh: 5,
        gradePct: null,
      }));
      dashboard.charts.domainEndSec = 210;
      dashboard.charts.pauses = [{ startSec: 20, endSec: 200 }];
      render(view(dashboard));
      const inline = screen.getByRole("img", {
        name: `${title} over elapsed time; paused stretches shown`,
      });
      expect(inline.querySelectorAll("polyline")).toHaveLength(2);
      expect(inline.querySelector(".activity-chart-pause-band")).not.toBeNull();
      fireEvent.click(enlargeButton(title)!);
      const enlarged = within(dialog()!).getByRole("img", {
        name: `${title} over elapsed time; paused stretches shown`,
      });
      expect(enlarged.querySelectorAll("polyline")).toHaveLength(2);
      expect(
        enlarged.querySelector(".activity-chart-pause-label")?.textContent,
      ).toBe("Paused");
    },
  );

  it("closes on Escape without letting the dashboard's window handler see it", () => {
    const windowEscape = vi.fn();
    window.addEventListener("keydown", windowEscape);
    render(view(payload()));
    const opener = enlargeButton("Speed")!;
    fireEvent.click(opener);
    fireEvent.keyDown(
      within(dialog()!).getByRole("button", { name: "Close" }),
      {
        key: "Escape",
      },
    );
    window.removeEventListener("keydown", windowEscape);
    expect(windowEscape).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(screen.getByLabelText("Selected activity dashboard")).toBeTruthy();
    expect(document.activeElement).toBe(opener);
  });

  it("closes on Escape even when focus has left the dialog", () => {
    const windowEscape = vi.fn();
    window.addEventListener("keydown", windowEscape);
    render(view(payload()));
    fireEvent.click(enlargeButton("Route map")!);
    fireEvent.keyDown(document.body, { key: "Escape" });
    window.removeEventListener("keydown", windowEscape);
    expect(windowEscape).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it("closes on the native cancel event and on a backdrop click, but not on content clicks", () => {
    render(view(payload()));
    fireEvent.click(enlargeButton("Time in HR zones")!);
    const modal = dialog()!;
    expect(within(modal).getByText("Zone 5")).toBeTruthy();
    fireEvent.pointerDown(within(modal).getByText("Zone 5"));
    fireEvent.click(within(modal).getByText("Zone 5"));
    expect(dialog()).not.toBeNull();
    fireEvent.pointerDown(modal);
    fireEvent.click(modal);
    expect(dialog()).toBeNull();
    fireEvent.click(enlargeButton("Elevation profile")!);
    fireEvent(dialog()!, new Event("cancel", { cancelable: true }));
    expect(dialog()).toBeNull();
  });

  it("closes the modal instead of showing stale data when the selected activity changes", () => {
    const { rerender } = render(view(payload()));
    fireEvent.click(enlargeButton("Heart rate")!);
    expect(dialog()).not.toBeNull();
    rerender(view(payload({ id: "act-2", label: "Second run" })));
    expect(dialog()).toBeNull();
    expect(screen.getByRole("heading", { name: "Second run" })).toBeTruthy();
  });

  it("renders the enlarged map with the measured larger viewport while inline stays 420 by 220", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    render(view(payload()));
    const inline = mapSvg();
    expect(inline.getAttribute("viewBox")).toBe("0 0 420 220");
    const inlineTiles = inline.querySelectorAll(
      ".route-map-tiles image",
    ).length;
    fireEvent.click(enlargeButton("Route map")!);
    const modal = dialog()!;
    const enlarged = mapSvg(modal);
    const expected = routeMapViewportFor({ width: 1400, height: 800 });
    expect(expected.width).toBeGreaterThan(420);
    expect(expected.height).toBeGreaterThan(220);
    expect(enlarged.getAttribute("viewBox")).toBe(
      `0 0 ${expected.width} ${expected.height}`,
    );
    expect(
      enlarged.querySelectorAll(".route-map-tiles image").length,
    ).toBeGreaterThan(inlineTiles);
    expect(within(modal).getByText(/Map data © OpenStreetMap/)).toBeTruthy();
    fireEvent.click(
      within(modal).getByRole("button", { name: "Zoom in route map" }),
    );
    expect(enlarged.getAttribute("data-zoom-offset")).toBe("1");
    expect(mapSvg().getAttribute("data-zoom-offset")).toBe("0");
    fireEvent.click(
      within(modal).getByRole("button", { name: "Reset route map view" }),
    );
    expect(enlarged.getAttribute("data-zoom-offset")).toBe("0");
  });

  it("falls back to the offline route drawing in the modal when tiles fail", () => {
    render(view(payload()));
    fireEvent.click(enlargeButton("Route map")!);
    const modal = dialog()!;
    const tile = modal.querySelector(".route-map-tiles image")!;
    act(() => {
      fireEvent.error(tile);
    });
    expect(
      within(modal).getByText(/tiles failed; offline route shown/),
    ).toBeTruthy();
    expect(
      modal.querySelectorAll(".route-map-route-line line").length,
    ).toBeGreaterThan(0);
  });

  it("bounds the enlarged map viewport", () => {
    expect(routeMapViewportFor({ width: 100, height: 100 })).toEqual({
      width: 420,
      height: 220,
    });
    expect(routeMapViewportFor({ width: 99999, height: 99999 })).toEqual({
      width: 1920,
      height: 1200,
    });
  });
});
