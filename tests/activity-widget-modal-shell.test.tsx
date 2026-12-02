/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TrainerDashboard } from "../src/app/trainer-dashboard";
import { stubNativeDialog } from "./native-dialog-stub";

const json = (body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
const points = [0, 60, 120].map((elapsedSec, i) => ({
  elapsedSec,
  sourceElapsedSec: elapsedSec,
  heartRate: [100, 140, 120][i]!,
  altitudeMeters: null,
  speedKmh: null,
  gradePct: null,
}));
const dashboard = {
  activity: {
    garminId: "111111",
    name: "Morning Trail Run",
    label: "Morning Trail Run",
    sport: "running",
    date: "2026-08-01",
    startedAt: "2026-08-01T07:00:00.000Z",
    durationSec: 3600,
    distanceMeters: 10000,
    avgHeartRate: 130,
    detailStatus: "available",
  },
  detail: {
    status: "available",
    hasHeartRate: true,
    hasElevation: false,
    hasLaps: false,
    recordCount: 3,
    lapCount: 0,
  },
  charts: {
    downsampled: false,
    sourcePointCount: 3,
    pointCount: 3,
    maxPoints: 3,
    domainStartSec: 0,
    domainEndSec: 120,
    timeScaleStatus: "elapsed",
    timeScaleMessage: null,
    speed: {
      status: "missing_speed",
      sourcePointCount: 0,
      pointCount: 0,
      message: "Speed unavailable",
    },
    points,
  },
  route: {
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
    status: "missing_zones",
    classifiedSeconds: 0,
    unclassifiedSeconds: 0,
    noHeartRateSeconds: 0,
    activityDurationSec: null,
    sourceTotalSeconds: null,
    buckets: [],
  },
  laps: [],
};

beforeEach(() => {
  stubNativeDialog();
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return json(
          init?.method === "PUT"
            ? JSON.parse(String(init.body))
            : { conversationId: "default" },
        );
      if (url.startsWith("/api/chat") || url.startsWith("/api/conversations/"))
        return json({
          conversationId: "default",
          messages: [],
          contextWindow: 0,
          historyLimit: 12,
        });
      if (url.startsWith("/api/activities/111111/dashboard"))
        return json(dashboard);
      if (url.startsWith("/api/activities?"))
        return json({ activities: [dashboard.activity], totalApprox: 1 });
      if (url === "/api/profile")
        return json({
          goals: [],
          sports: [],
          constraints: [],
          preferences: {},
        });
      return json({ ok: true });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Activity widget modal inside the real shell", () => {
  it("Escape closes only the enlarged widget; a second Escape then leaves the dashboard", async () => {
    render(React.createElement(TrainerDashboard));
    fireEvent.click(screen.getByRole("button", { name: "Activities" }));
    fireEvent.click(await screen.findByText("Morning Trail Run"));
    await screen.findByText("Detail: available");

    fireEvent.click(screen.getByRole("button", { name: "Enlarge Heart rate" }));
    expect(document.querySelector("dialog")).not.toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector("dialog")).toBeNull();
    expect(screen.getByLabelText("Selected activity dashboard")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByLabelText("Selected activity dashboard")).toBeNull();
  });
});
