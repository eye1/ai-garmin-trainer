/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubNativeDialog } from "./native-dialog-stub";

beforeEach(stubNativeDialog);
import { TrainerDashboard } from "../src/app/trainer-dashboard";
import { HealthDashboardView } from "../src/app/dashboard/health-metrics";
import { HealthView } from "../src/app/dashboard/health-view";
import { healthDay as day } from "./health-day-fixture";
import { localDate } from "../src/lib/local-date";

const emptyChat = {
  conversationId: "default",
  messages: [],
  contextWindow: 0,
  historyLimit: 12,
};

function jsonResponse(body: unknown, init?: ResponseInit) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status: init?.status ?? 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

function profile() {
  return {
    goals: [],
    sports: [],
    preferences: {},
    constraints: [],
  };
}

function healthDashboard() {
  return {
    latestDate: "2026-07-21",
    days: [
      day("2026-07-21"),
      day("2026-07-20", {
        sleepMinutes: 390,
        sleepScore: 78,
        sleepDeepMinutes: 60,
        sleepLightMinutes: 210,
        sleepRemMinutes: 85,
        sleepAwakeMinutes: 35,
        sleepNapMinutes: null,
        restingHeartRate: 54,
        hrvStatus: null,
        hrvMs: 39.8,
        stressAvg: 42,
        steps: 7900,
        calories: 2105,
        activeCalories: 505,
        restingCalories: 1600,
        totalCalories: 2105,
        intensityMinutes: 22,
        bodyBatteryAvg: 68,
        bodyBatteryMorning: 82,
        bodyBatteryEvening: 39,
        availability: "partial",
      }),
      day("2026-07-19", {
        sleepMinutes: null,
        sleepScore: null,
        sleepDeepMinutes: null,
        sleepLightMinutes: null,
        sleepRemMinutes: null,
        sleepAwakeMinutes: null,
        sleepNapMinutes: null,
        restingHeartRate: 53,
        hrvStatus: "Low",
        hrvMs: 36.1,
        stressAvg: null,
        steps: 10200,
        calories: 2480,
        activeCalories: null,
        restingCalories: null,
        totalCalories: 2480,
        intensityMinutes: null,
        bodyBatteryAvg: 71,
        bodyBatteryMorning: null,
        bodyBatteryEvening: null,
        availability: "missing",
      }),
    ],
  };
}

function sourceUnavailableDay(date: string) {
  return day(date, {
    sleepMinutes: null,
    restingHeartRate: null,
    hrvStatus: null,
    hrvMs: null,
    stressAvg: null,
    steps: null,
    calories: null,
    activeCalories: null,
    restingCalories: null,
    totalCalories: null,
    intensityMinutes: null,
    bodyBatteryAvg: null,
    bodyBatteryMorning: null,
    bodyBatteryEvening: null,
    availability: "missing",
  });
}

function healthDashboardWithSparseRollups() {
  return {
    latestDate: "2026-07-21",
    days: [
      ...healthDashboard().days,
      sourceUnavailableDay("2026-06-30"),
      day("2026-06-23", {
        steps: 1200,
        calories: 1780,
        activeCalories: 180,
        restingCalories: 1600,
        totalCalories: 1780,
        intensityMinutes: 0,
      }),
      sourceUnavailableDay("2026-05-28"),
    ],
  };
}

function stubViewport(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function renderDashboard(fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", fetchMock);
  render(React.createElement(TrainerDashboard));
  return fetchMock;
}

const appStyles = readFileSync("src/app/style.css", "utf8");
function appStyleRule(selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = appStyles.match(
    new RegExp(`${escapedSelector}\\s*\\{([\\s\\S]*?)\\}`),
  );
  expect(match, `missing ${selector} rule`).toBeTruthy();
  return match?.[1] ?? "";
}

function expectRollupEmptyState(panel: HTMLElement, title: string) {
  const heading = within(panel).getByText(title);
  const card = heading.closest<HTMLElement>(".health-rollup-chart");
  expect(card).toBeTruthy();
  expect(card?.classList.contains("empty-state")).toBe(true);
  expect(within(card as HTMLElement).queryByRole("img")).toBeNull();
}

function baseFetchMock() {
  return vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/chat")) return jsonResponse(emptyChat);
    if (url === "/api/profile") return jsonResponse(profile());
    if (url === "/api/health-dashboard") return jsonResponse(healthDashboard());
    return jsonResponse({ ok: true });
  });
}

async function openHealthDashboard() {
  fireEvent.click(await screen.findByRole("button", { name: "Health" }));
  const panel = screen.getByRole("region", { name: "Health" });
  await waitFor(() =>
    expect(within(panel).queryByText("Loading health data…")).toBeNull(),
  );
  return panel;
}

function rollupChart(panel: HTMLElement, title: string) {
  return within(panel).getByRole("group", { name: `${title} rollup chart` });
}

function healthTab(name: string) {
  return within(screen.getByLabelText("Health time range")).getByRole("tab", {
    name,
  });
}

describe("TrainerDashboard Health dashboard", () => {
  it("labels populated Health across modes, but not empty, loading or error states", () => {
    const props = {
      closeHealthDashboard: vi.fn(),
      healthDashboardCloseRef: { current: null },
      healthDashboardState: "loaded" as const,
      healthDashboardError: "Unavailable",
      healthDashboardData: healthDashboard(),
      healthRangeEnd: null,
      healthRangeNotice: "",
      setHealthRangeEnd: vi.fn(),
    };
    const { rerender } = render(<HealthView {...props} />);
    const panel = screen.getByRole("region", { name: "Health" });
    for (const name of ["Daily", "Weekly", "Monthly"]) {
      fireEvent.click(healthTab(name));
      expect(screen.getAllByText("Source: Garmin")).toHaveLength(1);
      expect(
        within(panel).getByText("Source: Garmin").closest("footer"),
      ).toBeTruthy();
      expect(
        screen.getAllByRole("heading", { name: "Health", level: 1 }),
      ).toHaveLength(1);
    }
    for (const state of ["loading", "error"] as const) {
      rerender(<HealthView {...props} healthDashboardState={state} />);
      expect(screen.queryByText("Source: Garmin")).toBeNull();
    }
    rerender(
      <HealthView
        {...props}
        healthDashboardData={{ ...healthDashboard(), days: [] }}
      />,
    );
    expect(screen.queryByText("Source: Garmin")).toBeNull();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("associates exact per-day values, including zero/unavailable/source-only semantics, without aggregation", () => {
    render(
      <HealthDashboardView
        days={[
          day("2026-07-21", {
            sleepMinutes: 0,
            sleepScore: null,
            sleepDeepMinutes: 0,
            sleepNapMinutes: null,
            activeCalories: 0,
            restingCalories: 1200,
            totalCalories: 999,
            intensityMinutes: 0,
          }),
          day("2026-07-19", { totalCalories: Infinity, calories: 2800 }),
          day("2026-07-20", {
            sleepMinutes: Number.NaN,
            hrvMs: Number.POSITIVE_INFINITY,
            hrvStatus: "Low",
            activeCalories: null,
            restingCalories: null,
            totalCalories: null,
            calories: 1500,
            stressAvg: Number.NaN,
          }),
        ]}
        rangeEnd={null}
        onSelectRange={vi.fn()}
        notice=""
      />,
    );
    const values = (title: string) =>
      within(screen.getByLabelText(`${title} daily values`))
        .getAllByRole("button")
        .map((button) => button.querySelector("strong")?.textContent);
    expect(
      within(screen.getByLabelText("Sleep stages daily values"))
        .getAllByRole("button")
        .slice(-2)
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "July 20, 2026: REM: 1 h 36 m · Deep: 1 h 14 m · Light: 4 h 4 m · Recorded duration: Unavailable",
      "July 21, 2026: REM: 1 h 36 m · Deep: 0 m · Light: 4 h 4 m · Recorded duration: 0 m · Stage sum 5 h 40 m; differs from recorded duration.",
    ]);
    for (const title of [
      "Sleep duration",
      "Deep sleep",
      "Light sleep",
      "REM sleep",
    ])
      expect(screen.queryByLabelText(`${title} daily values`)).toBeNull();
    expect(values("Sleep score").slice(-2)).toEqual(["86", "Unavailable"]);
    expect(values("Awake sleep").slice(-2)).toEqual(["30 m", "30 m"]);
    expect(values("Nap sleep").slice(-2)).toEqual(["0 m", "Unavailable"]);
    const calories = within(
      screen.getByLabelText("Calories daily values"),
    ).getAllByRole("button");
    expect(calories[4].getAttribute("aria-label")).toContain(
      "Recorded total: Unavailable",
    );
    expect(
      calories.slice(-2).map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "July 20, 2026: Resting: Unavailable · Active: Unavailable · Recorded total: 1,500 kcal · Breakdown incomplete; no stack shown.",
      "July 21, 2026: Resting: 1,200 kcal · Active: 0 kcal · Recorded total: 999 kcal · Component sum 1,200 kcal; differs from recorded total.",
    ]);
    for (const title of [
      "Total calories",
      "Active calories",
      "Resting calories",
    ])
      expect(screen.queryByLabelText(`${title} daily values`)).toBeNull();
    expect(values("HRV").slice(-2)).toEqual([
      "Unavailable · Low",
      "41.2 ms · Balanced",
    ]);
    expect(values("Stress avg").slice(-2)).toEqual(["Unavailable", "38"]);
    expect(values("Intensity minutes").slice(-2)).toEqual(["38 min", "0 min"]);
    expect(screen.queryByText(/16,824|2,200/)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(/Period average|Period total/)).toBeNull();
    expect(screen.queryByText("Complete daily health record")).toBeNull();
  });

  it.each([
    ["Europe/Zagreb", "2026-07-20T22:30:00Z"],
    ["America/New_York", "2026-07-22T00:30:00Z"],
  ])(
    "shows and marks the local today's row in %s when the UTC date differs",
    (zone, instant) => {
      const timezone = process.env.TZ;
      process.env.TZ = zone;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(instant));
      try {
        render(
          <HealthDashboardView
            days={[day("2026-07-21")]}
            rangeEnd={null}
            onSelectRange={vi.fn()}
            notice=""
          />,
        );
        expect(screen.getByText("Today · in progress, not final")).toBeTruthy();
        expect(screen.getByText(/in progress, not final\.$/)).toBeTruthy();
      } finally {
        vi.useRealTimers();
        if (timezone === undefined) delete process.env.TZ;
        else process.env.TZ = timezone;
      }
    },
  );

  it("marks today's values not final even with complete source coverage and supports roving keyboard tabs", () => {
    const today = localDate(new Date());
    render(
      <HealthDashboardView
        days={[day(today)]}
        rangeEnd={null}
        onSelectRange={vi.fn()}
        notice=""
      />,
    );
    expect(screen.getByText("Today · in progress, not final")).toBeTruthy();
    const daily = healthTab("Daily");
    const weekly = healthTab("Weekly");
    const monthly = healthTab("Monthly");
    expect(daily.tabIndex).toBe(0);
    expect(weekly.tabIndex).toBe(-1);
    fireEvent.keyDown(daily, { key: "ArrowRight" });
    expect(document.activeElement).toBe(weekly);
    expect(weekly.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(
      weekly.id,
    );
    fireEvent.keyDown(weekly, { key: "End" });
    expect(document.activeElement).toBe(monthly);
    fireEvent.keyDown(monthly, { key: "Home" });
    expect(document.activeElement).toBe(daily);
    expect(
      screen.getByRole("group", { name: "Sleep stages daily chart" }),
    ).toBeTruthy();
  });

  it("shows a Daily-only empty state for future/invalid rows without hiding rollup tabs", () => {
    render(
      <HealthDashboardView
        days={[day("9999-01-01"), day("2026-02-30")]}
        rangeEnd={null}
        onSelectRange={vi.fn()}
        notice=""
      />,
    );
    expect(screen.getByText(/No eligible Daily records/)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: /Next 7 days/ })).toBeNull();
    expect(screen.getByRole("tab", { name: "Weekly" })).toBeTruthy();
  });

  it("opens from desktop navigation, renders seven-date charts, and never POSTs to /api/sync", async () => {
    const fetchMock = renderDashboard(baseFetchMock());

    const panel = await openHealthDashboard();

    expect(
      screen.getByRole("heading", { name: "Health", level: 1 }),
    ).toBeTruthy();
    expect(panel).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input) === "/api/sync" && init?.method === "POST",
      ),
    ).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith("/api/health-dashboard", {
      method: "GET",
    });

    expect(within(panel).queryByRole("table")).toBeNull();
    const cards = within(panel).getAllByRole("group", { name: /daily chart$/ });
    expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual(
      [
        "Calories",
        "Sleep stages",
        "Sleep score",
        "Steps",
        "Resting HR",
        "HRV",
        "Stress avg",
        "Intensity minutes",
        "Awake sleep",
        "Nap sleep",
        "Stress breakdown",
        "Body Battery charged and drained",
        "VO2 max",
      ].map((title) => `${title} daily chart`),
    );
    for (const card of cards) {
      const buttons = within(card).getAllByRole("button");
      expect(
        buttons.map((button) => button.getAttribute("data-source-date")),
      ).toEqual([
        "2026-07-15",
        "2026-07-16",
        "2026-07-17",
        "2026-07-18",
        "2026-07-19",
        "2026-07-20",
        "2026-07-21",
      ]);
      for (const button of buttons) expect(button.tabIndex).toBe(0);
    }
    expect(within(panel).queryByText("Body battery morning")).toBeNull();
    expect(within(panel).queryByText("Body battery evening")).toBeNull();
    expect(
      within(panel).queryByText(/Numeric morning\/evening readings/),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    expect(
      screen.queryByRole("heading", { name: "Health", level: 1 }),
    ).toBeNull();
  });

  it("closes Health on Escape and returns focus to Health navigation", async () => {
    stubViewport(false);
    renderDashboard(baseFetchMock());

    const panel = await openHealthDashboard();
    const back = within(panel).getByRole("button", { name: "Back to chat" });
    expect(document.activeElement).toBe(back);

    fireEvent.keyDown(back, { key: "Escape" });

    expect(
      screen.queryByRole("heading", { name: "Health", level: 1 }),
    ).toBeNull();
    expect(screen.getByRole("log", { name: "Chat transcript" })).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Health" }),
    );
  });

  it("opens Health dashboard from the mobile main menu and dismisses the menu", async () => {
    stubViewport(true);
    renderDashboard(baseFetchMock());

    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Main menu" })).getByRole(
        "button",
        { name: "Health" },
      ),
    );

    expect(screen.queryByRole("dialog", { name: "Main menu" })).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Health", level: 1 }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to chat" })).toBeTruthy();
  });

  it("renders all metric widgets with units and labels for the selected day", async () => {
    renderDashboard(baseFetchMock());

    const panel = await openHealthDashboard();

    for (const [title, value] of [
      [
        "Sleep stages",
        "REM: 1 h 36 m · Deep: 1 h 14 m · Light: 4 h 4 m · Recorded duration: 7 h 24 m · Stage sum 6 h 54 m; differs from recorded duration.",
      ],
      ["Sleep score", "86"],
      ["Awake sleep", "30 m"],
      ["Nap sleep", "0 m"],
      ["Resting HR", "52 bpm"],
      ["HRV", "41.2 ms · balanced"],
      ["Stress avg", "38"],
      ["Steps", "8,412 steps"],
      [
        "Calories",
        "Resting: 1,600 kcal · Active: 710 kcal · Recorded total: 2,310 kcal",
      ],
      ["Intensity minutes", "38 min"],
    ]) {
      const card = within(panel).getByLabelText(`${title} daily chart`);
      expect(
        within(card).getByRole("button", { name: `July 21, 2026: ${value}` }),
      ).toBeTruthy();
    }
    expect(within(panel).queryByText("Body battery morning")).toBeNull();
    expect(within(panel).queryByText("Body battery evening")).toBeNull();
    expect(
      within(panel).getByRole("heading", {
        name: "July 15, 2026 – July 21, 2026",
      }),
    ).toBeTruthy();
  });

  it("browses calendar pages including gaps, preserves range through tabs and away/back, and resets explicitly", async () => {
    const fetch = baseFetchMock();
    fetch.mockImplementation((input) =>
      String(input) === "/api/health-dashboard"
        ? jsonResponse(healthDashboardWithSparseRollups())
        : String(input).startsWith("/api/chat")
          ? jsonResponse(emptyChat)
          : jsonResponse(profile()),
    );
    renderDashboard(fetch);
    let panel = await openHealthDashboard();
    const browser = within(
      within(panel).getByLabelText("Browse seven-day comparisons"),
    );
    const previous = browser.getByRole("button", { name: /Previous 7 days/ });
    const next = browser.getByRole("button", { name: /Next 7 days/ });
    expect(next.hasAttribute("disabled")).toBe(true);
    fireEvent.click(previous);
    expect(
      within(panel).getByText(/No imported records in this range/),
    ).toBeTruthy();
    expect(panel.querySelectorAll("time")).toHaveLength(7);
    expect(panel.querySelector("time")?.dateTime).toBe("2026-07-08");
    expect(next.hasAttribute("disabled")).toBe(false);
    fireEvent.click(healthTab("Weekly"));
    fireEvent.click(healthTab("Daily"));
    expect(panel.querySelector("time")?.dateTime).toBe("2026-07-08");
    fireEvent.click(
      within(panel).getByRole("button", { name: "Back to chat" }),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Health" }),
      ),
    );
    panel = await openHealthDashboard();
    expect(panel.querySelector("time")?.dateTime).toBe("2026-07-08");
    fireEvent.click(
      within(
        within(panel).getByLabelText("Browse seven-day comparisons"),
      ).getByRole("button", { name: /Latest 7 days/ }),
    );
    expect(panel.querySelector("time")?.dateTime).toBe("2026-07-15");
    expect(
      fetch.mock.calls.filter(
        ([url]) => String(url) === "/api/health-dashboard",
      ),
    ).toHaveLength(1);
    expect(fetch.mock.calls.some(([url]) => String(url) === "/api/sync")).toBe(
      false,
    );
  });

  it("renders truthful unavailable copy for null fields and missing days without estimating", async () => {
    renderDashboard(baseFetchMock());

    const panel = await openHealthDashboard();
    expect(
      within(panel)
        .getByRole("button", { name: /Previous 7 days/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    const unavailable = within(panel).getAllByText("Unavailable");
    expect(unavailable.length).toBeGreaterThanOrEqual(2);
    expect(within(panel).getByText("Source marked missing")).toBeTruthy();
    expect(within(panel).getByText("Partial source coverage")).toBeTruthy();
    expect(within(panel).getByText("Recorded coverage")).toBeTruthy();
    expect(within(panel).getAllByText("Outside loaded history")).toHaveLength(
      4,
    );
    expect(
      within(panel).queryByText("Complete daily health record"),
    ).toBeNull();
    expect(
      within(panel).getByText(
        /Unavailable sleep score or stage details may be source-limited/,
      ),
    ).toBeTruthy();
    expect(
      within(panel).queryByText(/Numeric morning\/evening readings/),
    ).toBeNull();
    expect(
      within(panel).queryByText(/unavailable metrics are not estimated/),
    ).toBeNull();
  });

  it("shows a truthful no-data state when no daily health rows exist and never syncs", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/chat")) return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile());
      if (url === "/api/health-dashboard")
        return jsonResponse({ days: [], latestDate: null });
      return jsonResponse({ ok: true });
    });
    renderDashboard(fetchMock);

    const panel = await openHealthDashboard();

    expect(within(panel).getByText("No health data yet")).toBeTruthy();
    expect(
      within(panel).getByText(/never starts a sync by itself/),
    ).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input) === "/api/sync" && init?.method === "POST",
      ),
    ).toBe(false);
  });

  it("shows raw Daily chart graphics and exact pointer/keyboard values without rollup copy", async () => {
    renderDashboard(baseFetchMock());

    const panel = await openHealthDashboard();

    const card = within(panel).getByRole("group", {
      name: "Steps daily chart",
    });
    expect(card.querySelector(".health-rollup-plot")).toBeTruthy();
    expect(
      card.querySelectorAll(".recharts-bar-rectangle").length,
    ).toBeGreaterThan(0);
    const exact = within(card).getByRole("button", {
      name: "July 19, 2026: 10,200 steps",
    });
    for (const action of [
      fireEvent.pointerEnter,
      fireEvent.focus,
      fireEvent.click,
    ]) {
      action(exact);
      expect(card.querySelector(".health-rollup-readout")?.textContent).toBe(
        "July 19, 2026: 10,200 steps",
      );
    }
    expect(
      within(panel).queryByText(/Period average|Period total|\/day/),
    ).toBeNull();
  });

  it("renders the rollup charts and switches between Weekly and Monthly labels", () => {
    render(
      <HealthDashboardView
        days={healthDashboard().days}
        rangeEnd={null}
        onSelectRange={vi.fn()}
        notice=""
      />,
    );
    const panel = screen.getByRole("tabpanel");
    fireEvent.click(screen.getByRole("tab", { name: "Weekly" }));
    expect(
      within(panel).getByRole("heading", { name: "Weekly Health rollups" }),
    ).toBeTruthy();
    expect(
      within(panel).getByText(
        "Showing Week of July 13, 2026 – Week of July 20, 2026",
      ),
    ).toBeTruthy();
    const stages = rollupChart(panel, "Sleep stages");
    expect(stages.querySelector(".health-rollup-plot")).toBeTruthy();
    expect(
      within(stages).getByLabelText("Sleep stages period values"),
    ).toBeTruthy();
    expect(
      within(stages).getByRole("button", {
        name: /Week of July 20, 2026: REM: .*\/day · Deep: 1 h 7 m\/day · Light: .*\/day · Recorded duration: 6 h 57 m\/day/,
      }),
    ).toBeTruthy();
    for (const title of [
      "Sleep score avg",
      "Awake sleep daily avg",
      "Nap sleep daily avg",
      "Steps",
      "Total calories",
      "Intensity minutes",
    ])
      expect(
        rollupChart(panel, title).querySelector(".health-rollup-plot"),
      ).toBeTruthy();
    expect(
      within(rollupChart(panel, "Sleep score avg")).getByRole("button", {
        name: "Week of July 20, 2026: 82 avg",
      }),
    ).toBeTruthy();
    expect(panel.textContent).not.toMatch(
      /(Sleep duration|Deep sleep|Light sleep|REM sleep) daily avg|Body battery (morning|evening) avg|Sleep duration and sleep stages are averages|Garmin did not expose numeric/,
    );
    for (const name of [/Older periods/, /Newer periods/])
      expect(
        within(panel).getByRole("button", { name }).hasAttribute("disabled"),
      ).toBe(true);

    fireEvent.click(screen.getByRole("tab", { name: "Monthly" }));
    expect(
      within(panel).getByRole("heading", { name: "Monthly Health rollups" }),
    ).toBeTruthy();
    expect(within(panel).getByText("Showing Jul 2026")).toBeTruthy();
    expect(
      within(rollupChart(panel, "Total calories")).getByRole("button", {
        name: "Jul 2026: 6,895 kcal",
      }),
    ).toBeTruthy();
  });

  it("browses older and newer rollups and starts the new mode at its latest window", () => {
    const days = Array.from({ length: 10 }, (_, offset) =>
      day(new Date(Date.UTC(2026, 6 - offset, 21)).toISOString().slice(0, 10)),
    );
    render(
      <HealthDashboardView
        days={days}
        rangeEnd={null}
        onSelectRange={vi.fn()}
        notice=""
      />,
    );
    const panel = screen.getByRole("tabpanel");
    fireEvent.click(screen.getByRole("tab", { name: "Weekly" }));
    const older = within(panel).getByRole("button", { name: /Older periods/ });
    const newer = within(panel).getByRole("button", { name: /Newer periods/ });
    const range = () => within(panel).getByText(/^Showing /).textContent;
    const latestWeekly = range();
    expect(older.hasAttribute("disabled")).toBe(false);
    expect(newer.hasAttribute("disabled")).toBe(true);
    fireEvent.click(older);
    expect(range()).not.toBe(latestWeekly);
    expect(older.hasAttribute("disabled")).toBe(true);
    expect(newer.hasAttribute("disabled")).toBe(false);

    fireEvent.click(screen.getByRole("tab", { name: "Monthly" }));
    expect(range()).toBe("Showing Dec 2025 – Jul 2026");
    expect(newer.hasAttribute("disabled")).toBe(true);
    fireEvent.click(older);
    expect(range()).toBe("Showing Oct 2025 – Nov 2025");
    fireEvent.click(newer);
    expect(range()).toBe("Showing Dec 2025 – Jul 2026");
    expect(newer.hasAttribute("disabled")).toBe(true);
  });

  it("separates the complete wrapping Daily header from its live status without changing notice or navigation", () => {
    const onSelectRange = vi.fn();
    const notice = "The selected range is outside loaded history.";
    render(
      <HealthDashboardView
        days={[day("2026-07-21"), day("2026-07-07")]}
        rangeEnd="2026-07-14"
        onSelectRange={onSelectRange}
        notice={notice}
      />,
    );
    const header = screen.getByLabelText("Browse seven-day comparisons");
    const status = screen.getByRole("status");
    expect(header.nextElementSibling).toBe(status);
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toBe(
      `${notice} Showing ${screen.getByRole("heading", { level: 2 }).textContent}.`,
    );
    expect(status.nextElementSibling?.textContent).toContain(
      "No imported records in this range",
    );
    expect(screen.getByText(/Seven daily source values/).id).toBe(
      "health-daily-help",
    );
    fireEvent.click(
      within(header).getByRole("button", { name: /Next 7 days/ }),
    );
    expect(onSelectRange).toHaveBeenCalledWith("2026-07-21");
    fireEvent.click(
      within(header).getByRole("button", { name: /Latest 7 days/ }),
    );
    expect(onSelectRange).toHaveBeenCalledWith("2026-07-21");

    const browserRule = appStyleRule(".health-daily-browser");
    expect(browserRule).toContain("margin-bottom: 16px;");
    expect(appStyleRule(".health-daily-actions")).toContain("flex-wrap: wrap;");
    fireEvent.click(screen.getByRole("tab", { name: "Weekly" }));
    expect(screen.queryByLabelText("Browse seven-day comparisons")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("Weekly Health rollups")).toBeTruthy();
  });

  it("contains Daily chart and source-detail widths without a wide matrix", () => {
    const comparison = appStyleRule(".health-daily-comparison");
    expect(comparison).toContain("min-width: 0;");
    expect(comparison).toContain("max-width: 100%;");
    expect(appStyleRule(".health-daily-coverage ul")).toContain(
      "minmax(min(220px, 100%), 1fr)",
    );
    expect(appStyles).not.toContain(".health-daily-matrix");
  });

  it("keeps weekly and monthly rollup chart CSS contained at responsive card widths", () => {
    const gridRule = appStyleRule(".health-rollup-grid");
    const chartRule = appStyleRule(".health-rollup-chart");
    const plotRule = appStyleRule(".health-rollup-plot");
    const valueRule = appStyleRule(".health-rollup-values button");

    expect(gridRule).toContain("minmax(min(380px, 100%), 1fr)");
    expect(chartRule).toContain("max-width: 100%;");
    expect(chartRule).toContain("overflow: hidden;");
    expect(plotRule).toContain("min-width: 0;");
    expect(plotRule).toContain("max-width: 100%;");
    expect(plotRule).toContain("height: 200px;");
    expect(valueRule).toContain("min-width: 0;");
  });

  it("shows recorded sleep duration without stages and distinguishes unavailable rollup marks from zero", () => {
    const days = [
      ...healthDashboard().days,
      sourceUnavailableDay("2026-06-30"),
      day("2026-06-23", {
        steps: 1200,
        totalCalories: 1780,
        intensityMinutes: 0,
      }),
    ].map((item) => ({
      ...item,
      sleepScore: null,
      sleepDeepMinutes: null,
      sleepLightMinutes: null,
      sleepRemMinutes: null,
      sleepAwakeMinutes: null,
      sleepNapMinutes: null,
    }));
    render(
      <HealthDashboardView
        days={days}
        rangeEnd={null}
        onSelectRange={vi.fn()}
        notice=""
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Weekly" }));
    const panel = screen.getByRole("tabpanel");
    const duration = rollupChart(panel, "Sleep stages");
    expect(duration.classList.contains("empty-state")).toBe(false);
    expect(duration.querySelector(".health-rollup-plot")).toBeNull();
    expect(
      within(duration).getByRole("button", {
        name: /Recorded duration: 6 h 57 m\/day/,
      }),
    ).toBeTruthy();
    expect(duration.textContent).toContain("No complete stage breakdowns");
    expectRollupEmptyState(panel, "Sleep score avg");
    expect(panel.textContent).not.toMatch(/(Awake|Nap) sleep daily avg/);

    for (const title of ["Steps", "Total calories", "Intensity minutes"]) {
      const chart = rollupChart(panel, title);
      expect(chart.querySelector(".health-rollup-plot")).toBeTruthy();
      expect(
        within(chart).getByLabelText(`${title} period values`),
      ).toBeTruthy();
      expect(
        chart.querySelector('[data-chart-state="available"]'),
      ).toBeTruthy();
      expect(
        chart.querySelector('[data-chart-state="unavailable"]'),
      ).toBeTruthy();
    }
    const chart = rollupChart(panel, "Intensity minutes");
    const zero = within(chart).getByRole("button", {
      name: "Week of June 22, 2026: 0 min",
    });
    const gap = within(chart).getByRole("button", {
      name: "Week of June 29, 2026: unavailable",
    });
    fireEvent.pointerEnter(zero);
    expect(chart.querySelector(".health-rollup-readout")?.textContent).toBe(
      "Week of June 22, 2026: 0 min",
    );
    fireEvent.focus(gap);
    expect(chart.querySelector(".health-rollup-readout")?.textContent).toBe(
      "Week of June 29, 2026: Unavailable",
    );
  });

  it("shows a truthful error state when the health dashboard request fails", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/chat")) return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile());
      if (url === "/api/health-dashboard")
        return jsonResponse({ error: "boom" }, { status: 500 });
      return jsonResponse({ ok: true });
    });
    renderDashboard(fetchMock);

    await openHealthDashboard();

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Health dashboard failed");
    expect(alert.textContent).toContain("boom");
  });
});
