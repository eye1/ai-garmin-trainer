// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WeeklyKpiProgress } from "../src/app/dashboard/weekly-kpi-progress";
import { useWeeklyFeature } from "../src/app/dashboard/use-weekly";
import { applyKpiChange, projectKpis } from "../src/lib/weekly/kpis";
import { authoredWeeklyKpis } from "./kpi-fixture";
import type { KpiProgress, KpiRead } from "../src/lib/weekly/kpi-contracts";
import { addDays } from "../src/lib/weekly/calendar";
import { WeeklyPlanView } from "../src/app/dashboard/weekly-plan-view";

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  LineChart: ({
    children,
    data,
  }: {
    children: React.ReactNode;
    data: unknown;
  }) => (
    <div data-testid="saved-chart" data-values={JSON.stringify(data)}>
      {children}
    </div>
  ),
  Line: ({ dataKey, name }: { dataKey: string; name: string }) => (
    <span data-testid="chart-line" data-key={dataKey}>
      {name}
    </span>
  ),
  CartesianGrid: () => null,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: ({ domain }: { domain: unknown }) => (
    <span data-testid="chart-axis" data-domain={JSON.stringify(domain)} />
  ),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const now = new Date("2026-11-11T12:00:00Z");
function progress(): KpiProgress {
  const old = authoredWeeklyKpis(now);
  old.latestId = old.originalId;
  const latest = authoredWeeklyKpis(now);
  latest.sets[0].items[0].conceptId = "obsolete-only";
  latest.sets[0].items[0].label = "Historical-only option";
  return {
    from: "2026-10-26",
    through: "2026-11-09",
    weeks: [
      { weekStart: "2026-10-26", kpis: projectKpis("2026-10-26", old) },
      { weekStart: "2026-11-02", kpis: projectKpis("2026-11-02", null) },
      { weekStart: "2026-11-09", kpis: projectKpis("2026-11-09", latest) },
    ],
    latestPlan: projectKpis("2026-11-16", latest),
  };
}
function setup(
  get: () => KpiProgress,
  compare?: (init: RequestInit) => Promise<Response>,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" && compare) {
        expect(url).toBe("/api/weekly/comparison");
        return compare(init);
      }
      expect(init?.method ?? "GET").toBe("GET");
      return Response.json(get());
    }),
  );
  function View() {
    const weekly = useWeeklyFeature();
    const run = (work: Promise<unknown>) => {
      work.catch(() => {
        throw new Error("Unexpected read failure");
      });
    };
    return (
      <>
        <button onClick={() => run(weekly.loadProgress("2m"))}>
          Read progress
        </button>
        <WeeklyKpiProgress weekly={weekly} run={run} />
      </>
    );
  }
  render(<View />);
  fireEvent.click(screen.getByRole("button", { name: "Read progress" }));
}
function runRefresh(work: Promise<unknown>) {
  work.catch(() => {
    throw new Error("Unexpected refresh failure");
  });
}
const series = (chart: HTMLElement) =>
  JSON.parse(chart.getAttribute("data-values")!);
it("opens all latest-plan numeric charts, independently of range, with achievement gaps and chart-local exact keyboard values", async () => {
  setup(progress);
  await screen.findByRole("figure", {
    name: /T0319 authored sessions · sessions/,
  });
  const charts = screen.getAllByTestId("saved-chart");
  expect(charts).toHaveLength(3);
  expect(
    series(charts[0]).map(
      (value: { percentage: number | null }) => value.percentage,
    ),
  ).toEqual([112.5, null, null]);
  const achievement = screen.getByRole("figure", {
    name: "Weekly goal achievement (%)",
  });
  expect(achievement.tabIndex).toBe(0);
  expect(
    document.getElementById(achievement.getAttribute("aria-describedby")!)
      ?.textContent,
  ).toContain("112.5 / 100 points, 112.5%");
  expect(screen.getByText("Individual goals").closest("details")?.open).toBe(
    true,
  );
  expect(screen.getByRole("combobox", { name: "Period" })).toHaveProperty(
    "value",
    "2m",
  );
  expect(
    screen.getAllByRole("option").map((option) => option.textContent),
  ).toEqual([
    "Last 1 month",
    "Last 2 months",
    "Last 3 months",
    "Last 6 months",
    "Last 12 months",
  ]);
  expect(document.querySelector("input[type='date']")).toBeNull();
  expect(screen.queryByRole("button", { name: /Load range|Apply/ })).toBeNull();
  expect(
    screen.queryByText(
      /Week details|Choose a saved week|Saved measurement values|Historical-only option/,
    ),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Open weekly report" }),
  ).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
});
it("keeps distinct same-unit meanings and condition-only exclusion; refresh changes membership without stale selector state or mutation", async () => {
  let data = progress();
  const set = data.latestPlan!.sets[1];
  const qualifier = {
    key: "eligibility",
    kind: "qualifying" as const,
    unit: "qualification",
    meaning: "Recorded eligibility",
    target: { comparator: "equal" as const, value: true },
  };
  set.items[0].tracks.push(qualifier);
  set.items.push({
    ...set.items[0],
    id: "condition",
    conceptId: "condition-only",
    label: "Condition only",
    tracks: [qualifier],
    availablePoints: null,
  });
  set.items.push({
    ...set.items[0],
    id: "different",
    conceptId: "different",
    label: "Separate counts",
    tracks: [
      {
        ...set.items[0].tracks[0],
        key: "first",
        meaning: "One independent selection",
      },
      {
        ...set.items[0].tracks[0],
        key: "second",
        meaning: "Another independent selection",
      },
    ],
  });
  const original = JSON.stringify(data);
  setup(() => data);
  await screen.findByRole("figure", { name: /Separate counts · first/ });
  expect(screen.getAllByTestId("saved-chart")).toHaveLength(5);
  expect(
    screen.getByRole("figure", { name: /Separate counts · second/ }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("figure", { name: /Condition only|qualification/ }),
  ).toBeNull();
  expect(JSON.stringify(data)).toBe(original);
  data = { ...data, latestPlan: projectKpis("2026-11-16", null) };
  fireEvent.click(screen.getByRole("button", { name: "Read progress" }));
  await screen.findByText(/No goals in the latest established plan/);
  expect(screen.getAllByTestId("saved-chart")).toHaveLength(1);
});
it("plots only target and actual from zero; preserves exact range bounds, unknown/zero and qualification in each accessible figure", async () => {
  const data = progress();
  data.weeks[0].kpis.sets[0].items[0].tracks[0].target = {
    comparator: "range",
    value: 2,
    upper: 6,
  };
  setup(() => data);
  const figure = await screen.findByRole("figure", {
    name: /T0319 authored sessions · sessions/,
  });
  expect(
    within(figure)
      .getAllByTestId("chart-line")
      .map((line) => line.getAttribute("data-key")),
  ).toEqual(["target", "actual"]);
  expect(
    within(figure).getByTestId("chart-axis").getAttribute("data-domain"),
  ).toBe('[0,"auto"]');
  const values = series(within(figure).getByTestId("saved-chart"));
  expect(values[0].target).toBe(2);
  expect(values[0].upper).toBeUndefined();
  expect(figure.textContent).toContain("target 2 sessions – 6 sessions");
  expect(figure.textContent).toContain("Unknown");
});
it("joins weeks on concept, key, kind and unit, so a redefined meaning keeps one series with each week's own target and actual", async () => {
  const data = progress();
  const measured = (weekStart: string, meaning: string, count: number) => ({
    weekStart,
    timeZone: "UTC",
    revision: `m-${weekStart}`,
    concepts: {
      "authored-sessions": {
        success: {
          recipeVersion: 1,
          status: "measured" as const,
          values: { count },
          signatures: {
            count: JSON.stringify(["numeric", "sessions", meaning]),
          },
          measuredAt: now.toISOString(),
          asOf: now.toISOString(),
          basis: "b",
        },
      },
    },
  });
  const older = authoredWeeklyKpis(now);
  older.latestId = older.originalId;
  older.assessments = [];
  const olderTrack = older.sets[0].items[0];
  olderTrack.tracks[0].meaning = "Gated selected session count";
  olderTrack.tracks[0].target = { comparator: "at-least", value: 2 };
  data.weeks[0] = {
    weekStart: "2026-10-26",
    kpis: {
      ...projectKpis("2026-10-26", older),
      measured: measured("2026-10-26", "Gated selected session count", 4),
    },
  };
  const otherUnit = structuredClone(older);
  otherUnit.sets[0].items[0].tracks[0].unit = "outings";
  data.weeks[1] = {
    weekStart: "2026-11-02",
    kpis: projectKpis("2026-11-02", otherUnit),
  };
  data.weeks[2].kpis = {
    ...data.weeks[2].kpis,
    measured: measured("2026-11-09", "Selected session count", 6),
  };
  setup(() => data);
  const figure = await screen.findByRole("figure", {
    name: /T0319 authored sessions · sessions/,
  });
  const values = series(within(figure).getByTestId("saved-chart"));
  expect(
    values.map((v: { target: number | null; actual: number | null }) => [
      v.target,
      v.actual,
    ]),
  ).toEqual([
    [2, 4],
    [null, null],
    [5, 6],
  ]);
});
it("keeps achievement for KPI-free latest plan and offers failure-only incomplete read recovery", async () => {
  const data = progress();
  data.latestPlan = { ...projectKpis("2026-11-16", null), complete: false };
  setup(() => data);
  await screen.findByRole("button", { name: "Retry latest goals" });
  expect(screen.getAllByTestId("saved-chart")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Retry latest goals" }));
  const spy = vi.mocked(fetch);
  await waitFor(() =>
    expect(
      spy.mock.calls.filter(([url]) => !String(url).includes("view=upcoming")),
    ).toHaveLength(2),
  );
});

function ProgressView() {
  const weekly = useWeeklyFeature();
  return (
    <WeeklyPlanView
      weekly={weekly}
      close={() => {}}
      closeRef={{ current: null }}
      openGeneral={async () => {}}
      run={(work) => {
        work.catch(() => {
          throw new Error("Unexpected Progress test action failure");
        });
      }}
    >
      {null}
    </WeeklyPlanView>
  );
}
function rangedProgress(from: string, through: string): KpiProgress {
  const data = progress();
  const weeks: KpiProgress["weeks"] = [];
  for (let week = from; week <= through; week = addDays(week, 7))
    weeks.push({ weekStart: week, kpis: data.weeks[0].kpis });
  return { ...data, from, through, weeks };
}

it("immediately reloads all charts, keeps the select while loading and ignores superseded responses", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const pending: {
    from: string;
    through: string;
    resolve: (value: Response) => void;
  }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      expect(init?.method ?? "GET").toBe("GET");
      const query = new URL(url, "http://localhost").searchParams;
      if (query.get("view") !== "progress")
        return Promise.resolve(Response.json({ record: null }));
      const from = query.get("from")!;
      const through = query.get("through")!;
      return new Promise<Response>((resolve) =>
        pending.push({ from, through, resolve }),
      );
    }),
  );
  render(<ProgressView />);
  fireEvent.click(screen.getByRole("button", { name: "Charts" }));
  expect(pending[0]).toMatchObject({
    from: "2026-09-07",
    through: "2026-11-09",
  });
  await act(async () =>
    pending[0].resolve(
      Response.json(rangedProgress(pending[0].from, pending[0].through)),
    ),
  );
  expect(screen.getAllByTestId("saved-chart")).toHaveLength(3);
  fireEvent.change(screen.getByRole("combobox", { name: "Period" }), {
    target: { value: "1m" },
  });
  expect(screen.getByRole("status").textContent).toContain(
    "Loading saved progress",
  );
  expect(screen.getByRole("combobox", { name: "Period" })).toHaveProperty(
    "value",
    "1m",
  );
  expect(pending[1]).toMatchObject({
    from: "2026-10-05",
    through: "2026-11-09",
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Period" }), {
    target: { value: "3m" },
  });
  expect(pending[2]).toMatchObject({
    from: "2026-08-03",
    through: "2026-11-09",
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Period" }), {
    target: { value: "12m" },
  });
  expect(pending[3]).toMatchObject({
    from: "2025-11-03",
    through: "2026-11-09",
  });
  await act(async () =>
    pending[3].resolve(
      Response.json(rangedProgress(pending[3].from, pending[3].through)),
    ),
  );
  expect(
    screen.getAllByTestId("saved-chart").map((chart) => series(chart).length),
  ).toEqual([54, 54, 54]);
  await act(async () =>
    pending[1].resolve(
      Response.json(rangedProgress(pending[1].from, pending[1].through)),
    ),
  );
  expect(screen.getByRole("combobox", { name: "Period" })).toHaveProperty(
    "value",
    "12m",
  );
  expect(
    screen.getAllByTestId("saved-chart").map((chart) => series(chart).length),
  ).toEqual([54, 54, 54]);
  fireEvent.click(screen.getByRole("button", { name: "Current week" }));
  await screen.findByText(/No goals saved for this plan/);
  vi.setSystemTime(new Date("2026-11-18T12:00:00Z"));
  fireEvent.click(screen.getByRole("button", { name: "Charts" }));
  expect(pending[4]).toMatchObject({
    from: "2025-11-10",
    through: "2026-11-16",
  });
  expect(screen.getByRole("combobox", { name: "Period" })).toHaveProperty(
    "value",
    "12m",
  );
  await act(async () =>
    pending[4].resolve(
      Response.json(rangedProgress(pending[4].from, pending[4].through)),
    ),
  );
});

it("keeps the chosen period and failure-only retry after a failed reload", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  let failed = true;
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (!url.includes("view=upcoming")) urls.push(url);
      if (failed)
        return Response.json({ error: "Unavailable" }, { status: 500 });
      const q = new URL(url, "http://localhost").searchParams;
      return Response.json(rangedProgress(q.get("from")!, q.get("through")!));
    }),
  );
  render(<ProgressView />);
  fireEvent.click(screen.getByRole("button", { name: "Charts" }));
  await screen.findByRole("alert");
  fireEvent.change(screen.getByRole("combobox", { name: "Period" }), {
    target: { value: "6m" },
  });
  await screen.findByRole("alert");
  expect(screen.getByRole("combobox", { name: "Period" })).toHaveProperty(
    "value",
    "6m",
  );
  failed = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findAllByTestId("saved-chart");
  expect(urls[1]).toBe(urls[2]);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});
it("requests the default Refresh, keeps the period, shows measured actuals and leaves reviewed points unchanged", async () => {
  const measured = progress();
  measured.recipes = [
    {
      conceptId: "authored-sessions",
      version: 1,
      sql: "select 1",
      tracks: [],
      savedAt: now.toISOString(),
    },
  ];
  let refreshed = false;
  const after = () => {
    const data = structuredClone(measured);
    if (refreshed)
      data.weeks[2].kpis.measured = {
        weekStart: "2026-11-09",
        timeZone: "UTC",
        revision: "r",
        concepts: {
          "authored-sessions": {
            success: {
              recipeVersion: 1,
              status: "measured",
              values: { count: 7 },
              signatures: {
                count: JSON.stringify([
                  "numeric",
                  "sessions",
                  "Selected session count",
                ]),
              },
              measuredAt: now.toISOString(),
              asOf: now.toISOString(),
              basis: "b",
            },
          },
        },
      };
    return data;
  };
  const posts: unknown[] = [];
  let release: () => void = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        await new Promise<void>((resolve) => (release = resolve));
        refreshed = true;
        return Response.json({
          weekStart: "2026-11-09",
          status: "refreshed",
          previous: { status: "refreshed" },
          failed: 0,
        });
      }
      return Response.json(after());
    }),
  );
  function View() {
    const weekly = useWeeklyFeature();
    const run = runRefresh;
    return (
      <>
        <button onClick={() => run(weekly.loadProgress("6m"))}>
          Read progress
        </button>
        <WeeklyKpiProgress weekly={weekly} run={run} />
      </>
    );
  }
  render(<View />);
  fireEvent.click(screen.getByRole("button", { name: "Read progress" }));
  const refresh = await screen.findByRole("button", {
    name: "Refresh this and last week",
  });
  expect(refresh.textContent).toBe("Refresh");
  expect(refresh.getAttribute("title")).toBe("Refresh this and last week");
  expect(screen.queryByText("Measured actuals: Garmin")).toBeNull();
  const achievementBefore = series(screen.getAllByTestId("saved-chart")[0]);
  fireEvent.click(refresh);
  await waitFor(() => expect(refresh).toHaveProperty("disabled", true));
  expect(refresh.getAttribute("aria-busy")).toBe("true");
  await act(async () => release());
  const figure = await screen.findByRole("figure", {
    name: /T0319 authored sessions · sessions/,
  });
  await waitFor(() =>
    expect(
      series(within(figure).getByTestId("saved-chart")).at(-1).actual,
    ).toBe(7),
  );
  expect(posts).toEqual([
    {
      action: "refresh-current-week",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  ]);
  expect(figure.textContent).toContain("Measured");
  expect(screen.getAllByText("Measured actuals: Garmin")).toHaveLength(1);
  expect(screen.getByRole("combobox", { name: "Period" })).toHaveProperty(
    "value",
    "6m",
  );
  expect(series(screen.getAllByTestId("saved-chart")[0])).toEqual(
    achievementBefore,
  );
  expect(refresh).toHaveProperty("disabled", false);
});
it.each([
  ["no_plan", "no_plan", 0, "No plan for this week"],
  ["no_plan", "no_recipes", 0, "No plan for this week"],
  ["no_plan", "superseded", 0, "No plan for this week"],
  ["no_plan", "refreshed", 0, null],
  ["no_recipes", "no_plan", 0, null],
  ["refreshed", "no_plan", 0, null],
  ["no_plan", "failed", 1, "Some measurements failed; last values kept."],
])(
  "shows only the applicable compact status for %s / %s, and clears it on refresh",
  async (status, previous, failed, expected) => {
    const data = progress();
    data.recipes = [
      {
        conceptId: "authored-sessions",
        version: 1,
        sql: "select 1",
        tracks: [],
        savedAt: now.toISOString(),
      },
    ];
    let resolve!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? new Promise<Response>((done) => {
              resolve = done;
            })
          : Response.json(data),
      ),
    );
    function View() {
      const weekly = useWeeklyFeature();
      const run = runRefresh;
      return (
        <>
          <button onClick={() => run(weekly.loadProgress("2m"))}>
            Read progress
          </button>
          <WeeklyKpiProgress weekly={weekly} run={run} />
        </>
      );
    }
    render(<View />);
    fireEvent.click(screen.getByRole("button", { name: "Read progress" }));
    const button = await screen.findByRole("button", {
      name: "Refresh this and last week",
    });
    fireEvent.click(button);
    await act(async () =>
      resolve(
        Response.json({ status, previous: { status: previous }, failed }),
      ),
    );
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    const messages = screen.queryAllByRole("status");
    expect(messages.map((message) => message.textContent)).toEqual(
      expected ? [expected] : [],
    );
    fireEvent.click(button);
    expect(screen.queryByText("No plan for this week")).toBeNull();
    expect(
      screen.queryByText("Some measurements failed; last values kept."),
    ).toBeNull();
    await act(async () =>
      resolve(
        Response.json({
          status: "refreshed",
          previous: { status: "refreshed" },
          failed: 0,
        }),
      ),
    );
  },
);

it("shows no Refresh without recipes and a compact status when a measurement fails", async () => {
  setup(progress);
  await screen.findByRole("figure", {
    name: /T0319 authored sessions · sessions/,
  });
  expect(
    screen.queryByRole("button", { name: "Refresh this and last week" }),
  ).toBeNull();
  cleanup();
  const data = progress();
  data.recipes = [
    {
      conceptId: "authored-sessions",
      version: 1,
      sql: "select 1",
      tracks: [],
      savedAt: now.toISOString(),
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({ weekStart: "2026-11-09", failed: 1 })
        : Response.json(data),
    ),
  );
  const failures: unknown[] = [];
  function View() {
    const weekly = useWeeklyFeature();
    const run = (work: Promise<unknown>) => {
      work.catch((error: unknown) => failures.push(error));
    };
    return (
      <>
        <button onClick={() => run(weekly.loadProgress("2m"))}>
          Read progress
        </button>
        <WeeklyKpiProgress weekly={weekly} run={run} />
      </>
    );
  }
  render(<View />);
  fireEvent.click(screen.getByRole("button", { name: "Read progress" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Refresh this and last week" }),
  );
  expect(
    await screen.findByText("Some measurements failed; last values kept."),
  ).toBeTruthy();
  expect(failures).toEqual([]);
});

it("plots a Partial week and says Partial with the Unknown KPI in the accessible achievement text", async () => {
  const track = (key: string, meaning: string) => ({
    key,
    kind: "numeric" as const,
    unit: "m",
    meaning,
    target: { comparator: "at-least" as const, value: 10 },
    availablePoints: 10,
    pointsRule: { kind: "proportional" as const },
  });
  const known = track("known", "Known ascent");
  const gap = track("gap", "Unmeasured outing");
  const partial = (): KpiRead => ({
    weekStart: "2026-11-09",
    revision: "r",
    timeZone: "UTC",
    originalId: "s",
    latestId: "s",
    reviewDefinedId: null,
    complete: true,
    availableSets: [],
    sets: [
      {
        id: "s",
        origin: "planned",
        savedAt: "2026-11-08T12:00:00Z",
        items: [
          { id: "k", conceptId: "known", label: "Known", tracks: [known] },
          { id: "g", conceptId: "gap", label: "Outing", tracks: [gap] },
        ],
      },
    ],
    assessments: [],
    measured: {
      weekStart: "2026-11-09",
      timeZone: "UTC",
      revision: "m",
      concepts: {
        known: {
          success: {
            recipeVersion: 1,
            status: "measured",
            values: { known: 5 },
            signatures: {
              known: JSON.stringify([known.kind, known.unit, known.meaning]),
            },
            measuredAt: "2026-11-10T12:00:00Z",
            asOf: "2026-11-10T11:00:00Z",
            basis: "authored",
          },
        },
      },
    },
  });
  setup(() => ({
    from: "2026-11-09",
    through: "2026-11-09",
    weeks: [{ weekStart: "2026-11-09", kpis: partial() }],
    latestPlan: partial(),
  }));
  const achievement = await screen.findByRole("figure", {
    name: "Weekly goal achievement (%)",
  });
  expect(
    series(screen.getAllByTestId("saved-chart")[0]).map(
      (value: { percentage: number | null }) => value.percentage,
    ),
  ).toEqual([25]);
  const text = document.getElementById(
    achievement.getAttribute("aria-describedby")!,
  )?.textContent;
  expect(text).toContain("5 / 20 points, 25%");
  expect(text).toContain("Partial (Unknown, counted as 0: Outing)");
});

const comparedWeeks = () =>
  Response.json({
    status: "compared",
    baseline: {
      weekStart: "2026-11-09",
      revision: "authored-rev",
      setId: "authored",
      savedAt: now.toISOString(),
    },
    available: 80,
    weeks: [
      {
        weekStart: "2026-10-26",
        total: null,
        percentage: null,
        status: "unknown",
        gaps: [],
        timeZoneFallback: false,
      },
      {
        weekStart: "2026-11-02",
        total: 25,
        percentage: 31.25,
        status: "partial",
        gaps: [{ label: "Manual goal", track: null, reason: "review_only" }],
        timeZoneFallback: true,
      },
    ],
  });

it("runs only on explicit action and plots the counterfactual beside the unchanged saved line, including weeks without a saved score", async () => {
  vi.setSystemTime(now);
  const post = vi.fn(async (_init: RequestInit) => comparedWeeks());
  setup(progress, post);
  const open = await screen.findByRole("button", {
    name: "Compare using today’s rules",
  });
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(open);
  expect(screen.getByText("2026-10-26 through 2026-11-08")).toBeTruthy();
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Run comparison" }));
  expect(
    await screen.findByRole("list", { name: "Achievement series" }),
  ).toBeTruthy();
  expect(JSON.parse(post.mock.calls[0][0].body as string)).toMatchObject({
    from: "2026-10-26",
    through: "2026-11-02",
    period: "2m",
  });
  const chart = screen.getByRole("figure", {
    name: "Weekly goal achievement (%)",
  });
  expect(
    series(within(chart).getByTestId("saved-chart")).map(
      ({
        percentage,
        comparison,
      }: {
        percentage: number | null;
        comparison: number | null;
      }) => [percentage, comparison],
    ),
  ).toEqual([
    [112.5, null],
    [null, 31.25],
    [null, null],
  ]);
  expect(chart.textContent).toContain(
    "Today’s plan (comparison): 25 / 80 points · 31.25% · Partial",
  );
  expect(screen.getByRole("status").textContent).toContain(
    "1 partial · 1 unknown",
  );
  expect(
    screen.getByText("Comparison week details").closest("details")?.textContent,
  ).toContain("Manual goal: Needs review");
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(document.activeElement).toBe(open);
  expect(screen.queryByRole("list", { name: "Achievement series" })).toBeNull();
  expect(within(chart).getAllByTestId("chart-line")).toHaveLength(1);
});

it("aborts and rejects delayed responses after changing the picker or viewing period; errors leave the saved chart usable", async () => {
  vi.setSystemTime(now);
  let resolveOld!: (value: Response) => void;
  let resolveLater!: (value: Response) => void;
  const old = new Promise<Response>((resolve) => {
    resolveOld = resolve;
  });
  const later = new Promise<Response>((resolve) => {
    resolveLater = resolve;
  });
  const post = vi
    .fn<(init: RequestInit) => Promise<Response>>()
    .mockReturnValueOnce(old)
    .mockReturnValueOnce(later)
    .mockResolvedValueOnce(
      Response.json({ error: "authored failure" }, { status: 503 }),
    );
  setup(progress, post);
  fireEvent.click(
    await screen.findByRole("button", { name: "Compare using today’s rules" }),
  );
  const apply = () =>
    fireEvent.click(screen.getByRole("button", { name: "Run comparison" }));
  apply();
  fireEvent.change(screen.getByRole("combobox", { name: "Last week of" }), {
    target: { value: "2026-10-26" },
  });
  expect(post.mock.calls[0][0].signal?.aborted).toBe(true);
  apply();
  await act(async () => resolveOld(comparedWeeks()));
  expect(screen.getByRole("status").textContent).toBe(
    "Comparing completed weeks…",
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Period" }), {
    target: { value: "1m" },
  });
  expect(post.mock.calls[1][0].signal?.aborted).toBe(true);
  await act(async () => resolveLater(comparedWeeks()));
  expect(screen.queryByRole("list", { name: "Achievement series" })).toBeNull();
  expect(post).toHaveBeenCalledTimes(2);
  fireEvent.click(
    await screen.findByRole("button", { name: "Compare using today’s rules" }),
  );
  apply();
  expect(
    await screen.findByText(
      "Could not compare these weeks. Saved scores are unchanged.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByRole("figure", { name: "Weekly goal achievement (%)" }),
  ).toBeTruthy();
});

it("requires explicit dates for longer periods instead of silently cropping, and limits the chosen window", async () => {
  vi.setSystemTime(now);
  const post = vi.fn(async (_init: RequestInit) =>
    Response.json({ status: "no_plan" }),
  );
  setup(
    () => ({
      ...progress(),
      weeks: Array.from({ length: 20 }, (_, i) => {
        const weekStart = addDays("2026-11-09", (i - 19) * 7);
        return { weekStart, kpis: projectKpis(weekStart, null) };
      }),
    }),
    post,
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Period" }), {
    target: { value: "6m" },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Compare using today’s rules" }),
  );
  const first = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "First week of",
  });
  const last = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Last week of",
  });
  const run = screen.getByRole<HTMLButtonElement>("button", {
    name: "Run comparison",
  });
  expect(first.value).toBe("");
  expect(last.disabled).toBe(true);
  expect(run.disabled).toBe(true);
  fireEvent.change(first, { target: { value: "2026-06-29" } });
  expect(last.options).toHaveLength(13);
  expect(last.value).toBe("");
  expect(post).not.toHaveBeenCalled();
  fireEvent.change(last, { target: { value: last.options[12].value } });
  fireEvent.click(run);
  expect(
    await screen.findByText("No saved KPI plan for this week."),
  ).toBeTruthy();
});

it("keeps Progress chart labels and accessible values in saved measurement units when an adapted set carries forward custom or hidden suffixes", async () => {
  const turn = {
    conversationId: "progress-ui",
    turnId: "t1",
    previousAssistantId: null,
    timeZone: "UTC",
  };
  let seq = 0;
  const nextId = () => `prog-${++seq}`;
  const v1 = applyKpiChange(
    {
      weekStart: "2026-11-09",
      commitment: {
        origin: "planned",
        items: [
          {
            id: "sessions-1",
            conceptId: "authored-sessions",
            label: "T0319 authored sessions",
            tracks: [
              {
                key: "count",
                kind: "numeric",
                unit: "sessions",
                meaning: "Selected session count",
                target: { comparator: "at-least", value: 3 },
                availablePoints: 60,
              },
              {
                key: "duration",
                kind: "numeric",
                unit: "minutes",
                meaning: "Selected session duration",
                target: { comparator: "at-least", value: 90 },
                availablePoints: 40,
              },
            ],
          },
        ],
      },
      presentation: {
        setId: "new",
        tracks: [
          {
            itemId: "sessions-1",
            conceptId: "authored-sessions",
            trackKey: "count",
            unitLabel: "credits",
            explanation: "Scorecard-only credits label.",
          },
          {
            itemId: "sessions-1",
            conceptId: "authored-sessions",
            trackKey: "duration",
            unitLabel: false,
          },
        ],
      },
    },
    null,
    null,
    turn,
    [projectKpis("2026-11-09", null)],
    now,
    nextId,
    () => {},
  );
  const v2 = applyKpiChange(
    {
      weekStart: "2026-11-09",
      commitment: {
        origin: "adaptation",
        items: [
          {
            ...v1.sets[0].items[0],
            id: "sessions-2",
            tracks: [
              {
                ...v1.sets[0].items[0].tracks[0],
                target: { comparator: "at-least", value: 4 },
              },
              v1.sets[0].items[0].tracks[1],
            ],
          },
        ],
      },
      presentation: {
        setId: "new",
        tracks: [
          {
            itemId: "sessions-2",
            conceptId: "authored-sessions",
            trackKey: "count",
            explanation: "Updated scorecard-only note.",
          },
        ],
      },
    },
    v1,
    null,
    turn,
    [projectKpis("2026-11-09", v1)],
    now,
    nextId,
    () => {},
  );
  expect(v2.presentations).toHaveLength(2);
  const latestRead = projectKpis("2026-11-09", v2, v2.latestId!);
  setup(() => ({
    from: "2026-11-09",
    through: "2026-11-09",
    weeks: [{ weekStart: "2026-11-09", kpis: latestRead }],
    latestPlan: latestRead,
  }));
  const countFigure = await screen.findByRole("figure", {
    name: "T0319 authored sessions · sessions",
  });
  const durationFigure = screen.getByRole("figure", {
    name: "T0319 authored sessions · minutes",
  });
  expect(countFigure.textContent).toContain("target ≥ 4 sessions");
  expect(countFigure.textContent).not.toContain("credits");
  expect(durationFigure.textContent).toContain("target ≥ 1 h 30 min");
});
