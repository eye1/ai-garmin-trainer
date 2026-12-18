// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  WeeklyKpiScorecard,
  kpiValue,
} from "../src/app/dashboard/weekly-kpi-scorecard";
import { applyKpiChange, projectKpis } from "../src/lib/weekly/kpis";
import { WeeklyPlanView } from "../src/app/dashboard/weekly-plan-view";
import { useWeeklyFeature } from "../src/app/dashboard/use-weekly";
import type { KpiRead } from "../src/lib/weekly/kpi-contracts";

const sample: KpiRead = {
  weekStart: "2026-11-09",
  revision: "state",
  timeZone: "UTC",
  originalId: "original",
  latestId: "original",
  reviewDefinedId: null,
  complete: true,
  availableSets: [
    { id: "original", origin: "planned", savedAt: "2026-11-08T12:00:00Z" },
  ],
  sets: [
    {
      id: "original",
      origin: "planned",
      savedAt: "2026-11-08T12:00:00Z",
      provenance: "Authored synthetic agreement",
      items: [
        {
          id: "compound",
          conceptId: "sessions",
          label: "Qualifying sessions",
          definition: "Count and duration of the same selected sessions",
          selection: "Exclude repeated references",
          evidenceRequired: "Reported source",
          scoring: "Per-measurement allocations, no automatic attainment",
          tracks: [
            {
              key: "count",
              kind: "numeric",
              unit: "sessions",
              meaning: "Selected session count",
              target: { comparator: "at-least", value: 2 },
              availablePoints: 60,
            },
            {
              key: "time",
              kind: "numeric",
              unit: "minutes",
              meaning: "Selected session duration",
              target: null,
              availablePoints: 40,
            },
          ],
        },
      ],
    },
  ],
  assessments: [
    {
      setId: "original",
      revision: "assessment",
      savedAt: "2026-11-10T10:00:00Z",
      asOf: "2026-11-10T09:00:00Z",
      status: "provisional",
      totalPoints: 112.5,
      explanation: "Model-explained extra credit, not automatic bonus",
      extras: [],
      items: [
        {
          itemId: "compound",
          actuals: [
            { trackKey: "count", value: 0, awardedPoints: 0 },
            { trackKey: "time", value: null, awardedPoints: 0 },
          ],
          explanation: "Remaining commitment disclosed",
          status: "provisional",
          evidence: {
            origin: "user-report",
            references: ["Synthetic user report"],
            qualification: "Qualification provisional",
            limitations: "Missing duration, not zero",
          },
        },
      ],
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function pointsFill(text: string) {
  return screen
    .getByText(text)
    .closest(".weekly-kpi-points-bar")
    ?.querySelector<HTMLElement>(".weekly-kpi-points-fill");
}
it("shows custom, hidden and default suffixes without changing scorecard evidence or points", () => {
  const read = structuredClone(sample);
  const [prototype] = read.sets[0].items;
  const evidence = read.assessments[0].items[0].evidence;
  const goals = [
    {
      id: "weekly",
      label: "Weekly ascent credit",
      unit: "m",
      target: { comparator: "at-least", value: 1000 },
      actual: 685.38,
      points: 34.27,
    },
    {
      id: "longest",
      label: "Ascent on longest outing",
      unit: "m",
      target: { comparator: "range", value: 500, upper: 800 },
      actual: 400.05,
      points: 20,
    },
    {
      id: "distance",
      label: "Weekly distance credit",
      unit: "km",
      target: { comparator: "at-most", value: 30 },
      actual: 23.5,
      points: null,
    },
    {
      id: "metres",
      label: "Real ascent",
      unit: "m",
      target: { comparator: "equal", value: 120 },
      actual: 100,
      points: null,
    },
    {
      id: "empty",
      label: "No target yet",
      unit: "m",
      target: null,
      actual: 0,
      points: null,
    },
    {
      id: "unknown",
      label: "No value yet",
      unit: "m",
      target: null,
      actual: null,
      points: null,
    },
    {
      id: "zones",
      label: "Z1+Z2",
      unit: "s",
      target: null,
      actual: null,
      points: null,
    },
  ] as const;
  read.sets[0].items = goals.map(({ id, label, unit, target, points }) => ({
    id,
    conceptId: id,
    label,
    tracks: [
      {
        ...prototype.tracks[0],
        unit,
        target,
        availablePoints: points === null ? null : 50,
      },
    ],
  }));
  read.assessments[0].items = goals.map(({ id, actual, points }) => ({
    itemId: id,
    status: "supported",
    evidence,
    actuals: [{ trackKey: "count", value: actual, awardedPoints: points }],
  }));
  read.measured = {
    weekStart: read.weekStart,
    revision: "measured",
    timeZone: "UTC",
    concepts: {
      zones: {
        success: {
          values: { count: 2954 },
          status: "incomplete",
          signatures: {
            count: JSON.stringify([
              "numeric",
              "s",
              prototype.tracks[0].meaning,
            ]),
          },
          recipeVersion: 1,
          measuredAt: read.assessments[0].asOf,
          asOf: read.assessments[0].asOf,
          basis: "authored",
        },
      },
    },
  };
  const explanation =
    "1 m climbed = 1 credit; 1 km recorded snowboard descent = 150 credits.";
  const { rerender } = render(
    <WeeklyKpiScorecard kpis={read} loadSet={vi.fn()} />,
  );
  const before = [...document.querySelectorAll(".weekly-kpi-points-bar")].map(
    (el) => el.outerHTML,
  );
  read.presentation = {
    setId: "original",
    tracks: ["weekly", "longest", "empty", "unknown", "distance", "zones"].map(
      (id) => ({
        itemId: id,
        conceptId: id,
        trackKey: "count",
        unitLabel:
          id === "distance"
            ? "credits"
            : id === "zones"
              ? "min"
              : "ascent credits",
        ...(id === "weekly" ? { explanation } : {}),
      }),
    ),
  };
  rerender(<WeeklyKpiScorecard kpis={read} loadSet={vi.fn()} />);
  const row = (name: RegExp) =>
    within(screen.getByRole("rowheader", { name }).closest("tr")!);
  expect(
    row(/^Weekly ascent credit/).getByText("≥ 1,000 ascent credits"),
  ).toBeTruthy();
  expect(
    row(/^Weekly ascent credit/).getByText("685.38 ascent credits"),
  ).toBeTruthy();
  expect(
    within(
      screen.getByRole("rowheader", {
        name: /Weekly ascent credit.*recorded snowboard descent/,
      }),
    ).getByText(explanation),
  ).toBeTruthy();
  expect(
    row(/^Ascent on longest outing/).getByText(
      "500 ascent credits – 800 ascent credits",
    ),
  ).toBeTruthy();
  expect(
    row(/^Ascent on longest outing/).getByText("400.05 ascent credits"),
  ).toBeTruthy();
  expect(row(/^Real ascent/).getByText("100 m")).toBeTruthy();
  expect(row(/^Real ascent/).getByText("Monitoring")).toBeTruthy();
  expect(row(/^No target yet/).getAllByRole("cell")[0].textContent).toBe("—");
  expect(row(/^No target yet/).getByText("0 ascent credits")).toBeTruthy();
  expect(row(/^No value yet/).getByText("Unknown")).toBeTruthy();
  expect(row(/^Z1\+Z2/).getByText("2,954 min")).toBeTruthy();
  expect(row(/^Z1\+Z2/).getByText("Incomplete")).toBeTruthy();
  const distance = () => row(/^Weekly distance credit/).getAllByRole("cell");
  const distanceValues = () => {
    const [target, actual] = distance();
    return [target.textContent, actual.firstElementChild?.textContent];
  };
  expect(distanceValues()).toEqual(["≤ 30 credits", "23.5 credits"]);
  expect(row(/^Weekly distance credit/).getByText("Evidence")).toBeTruthy();
  const hidden = {
    ...read.presentation,
    tracks: read.presentation.tracks.map((track) =>
      track.itemId === "distance"
        ? { ...track, unitLabel: false as const }
        : track,
    ),
  };
  rerender(
    <WeeklyKpiScorecard
      kpis={{ ...read, presentation: hidden }}
      loadSet={vi.fn()}
    />,
  );
  expect(distanceValues()).toEqual(["≤ 30", "23.5"]);
  expect(
    [...document.querySelectorAll(".weekly-kpi-points-bar")].map(
      (el) => el.outerHTML,
    ),
  ).toEqual(before);
  rerender(
    <WeeklyKpiScorecard
      kpis={{
        ...read,
        presentation: { ...read.presentation, setId: "other-set" },
      }}
      loadSet={vi.fn()}
    />,
  );
  expect(screen.queryByText(explanation)).toBeNull();
  expect(row(/^Weekly ascent credit/).getByText("685.38 m")).toBeTruthy();
  expect(row(/^Z1\+Z2/).getByText("49 min 14 s")).toBeTruthy();
  expect(distance()[0].textContent).toBe("≤ 30 km");
});

it("does not attribute targets, user-reported actuals or incomplete reads to Garmin", () => {
  const { rerender } = render(
    <WeeklyKpiScorecard kpis={sample} loadSet={vi.fn()} />,
  );
  expect(screen.queryByText("Measured actuals: Garmin")).toBeNull();
  rerender(<WeeklyKpiScorecard kpis={null} loadSet={vi.fn()} />);
  expect(screen.queryByText("Measured actuals: Garmin")).toBeNull();
  rerender(
    <WeeklyKpiScorecard
      kpis={{ ...sample, complete: false }}
      loadSet={vi.fn()}
    />,
  );
  expect(screen.queryByText("Measured actuals: Garmin")).toBeNull();
});
it("renders shared automatic points compactly beside reviewed zero, with pending qualification and exact cutoff", () => {
  const read = structuredClone(sample);
  const item = read.sets[0].items[0];
  item.tracks[1].pointsRule = { kind: "perUnit", points: 1, cap: 40 };
  item.tracks[1].requiresCondition = "qualified";
  item.tracks.push({
    key: "qualified",
    kind: "qualifying",
    unit: "boolean",
    meaning: "Reviewed eligibility",
    target: { comparator: "equal", value: true },
  });
  read.assessments[0].items[0].actuals[1].awardedPoints = null;
  read.measured = {
    weekStart: read.weekStart,
    timeZone: "UTC",
    revision: "m",
    concepts: {
      sessions: {
        success: {
          recipeVersion: 1,
          status: "measured",
          values: { time: 12.5 },
          signatures: {
            time: JSON.stringify([
              "numeric",
              "minutes",
              "Selected session duration",
            ]),
          },
          measuredAt: "2026-11-10T12:00:00Z",
          asOf: "2026-11-10T11:00:00Z",
          basis: "authored",
        },
      },
    },
  };
  const { rerender } = render(
    <WeeklyKpiScorecard kpis={read} loadSet={vi.fn()} />,
  );
  expect(screen.getByText("Measured actuals: Garmin")).toBeTruthy();
  expect(screen.getByText("0 / 60")).toBeTruthy();
  expect(screen.getByText("Auto · Pending")).toBeTruthy();
  expect(screen.getByText("12.5 / 100 points · 12.5%")).toBeTruthy();
  expect(
    screen.getByLabelText(/automatic points; Qualification pending; as of/),
  ).toBeTruthy();
  expect(screen.queryByText("Points not assessed")).toBeNull();
  expect(screen.getAllByRole("columnheader")).toHaveLength(4);
  expect(screen.queryByRole("button")).toBeNull();
  read.measured.concepts.sessions.failure = {
    recipeVersion: 1,
    reason: "failure",
    at: "2026-11-10T13:00:00Z",
  };
  rerender(<WeeklyKpiScorecard kpis={read} loadSet={vi.fn()} />);
  expect(screen.queryByText("Auto · Pending")).toBeNull();
  expect(screen.getByText("Overall score unavailable")).toBeTruthy();
});

it("formats duration fractions and finite display values without changing stored precision", () => {
  expect(kpiValue(74.125, "min")).toBe("1 h 14 min 7.5 s");
  expect(kpiValue(15.25, "sec")).toBe("15.25 s");
  expect(kpiValue(180.7666666667, "min")).toBe("3 h 0 min 46 s");
  expect(kpiValue(180, "min")).toBe("3 h");
  expect(kpiValue(3605, "s")).toBe("1 h 0 min 5 s");
  expect(kpiValue(0, "minutes")).toBe("0 min");
  expect(kpiValue(7.333333333333, "m")).toBe("7.33 m");
  expect(kpiValue(Number.POSITIVE_INFINITY, "m", "credits")).toBe("Unknown");
  expect(kpiValue(3605, "s", false)).toBe("3,605");
  expect(kpiValue(75, "km", "min")).toBe("75 min");
});

it("renders one numeric measurement per row with its own points, zero/unknown and the unchanged saved total", () => {
  render(<WeeklyKpiScorecard kpis={sample} loadSet={vi.fn()} />);
  const table = screen.getByRole("table") as HTMLTableElement;
  expect(table.tBodies[0].rows).toHaveLength(2);
  expect(
    within(table)
      .getAllByRole("rowheader")
      .map((row) => row.textContent),
  ).toEqual([
    "Qualifying sessions · sessions",
    "Qualifying sessions · minutes",
    "Total",
  ]);
  expect(
    [...table.tBodies[0].rows].map((row) => row.cells[3].textContent),
  ).toEqual(["0 / 60", "0 / 40"]);
  expect(table.querySelector("[rowspan]")).toBeNull();
  expect(screen.queryByText("Shared")).toBeNull();
  expect(
    screen.getAllByRole("columnheader").map((value) => value.textContent),
  ).toEqual(["Goal", "Target", "Actual", "Points"]);
  expect(screen.getByText("112.5 / 100 points · 112.5%")).toBeTruthy();
  expect(screen.queryByText("Original commitment")).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByText(/0 sessions/)).toBeTruthy();
  expect(screen.getByText("Unknown")).toBeTruthy();
  expect(screen.queryByText("Scoring and evidence")).toBeNull();
  expect(screen.getByText(/Missing duration, not zero/)).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(
    screen.queryByRole("button", { name: /Discuss|assess.*chat/ }),
  ).toBeNull();
});
it("keeps boolean conditions out of normal target/actual rows without modifying saved evidence or points", () => {
  const data = structuredClone(sample);
  data.sets[0].items[0].tracks.push({
    key: "condition",
    kind: "qualifying",
    unit: "qualification",
    meaning: "Authored saved condition, not a numeric measurement.",
    target: { comparator: "equal", value: true },
  });
  data.assessments[0].items[0].actuals.push({
    trackKey: "condition",
    value: true,
  });
  const original = JSON.stringify(data);
  render(<WeeklyKpiScorecard kpis={data} loadSet={vi.fn()} />);
  const table = screen.getByRole("table") as HTMLTableElement;
  expect(table.tBodies[0].rows).toHaveLength(2);
  expect(within(table).queryByText(/^(Yes|No)$/)).toBeNull();
  expect(
    within(table).queryByRole("rowheader", { name: /qualification/i }),
  ).toBeNull();
  expect(screen.getByText("0 / 60")).toBeTruthy();
  expect(screen.queryByText("Scoring and evidence")).toBeNull();
  expect(data.sets[0].items[0].tracks.at(-1)?.meaning).toBe(
    "Authored saved condition, not a numeric measurement.",
  );
  expect(JSON.stringify(data)).toBe(original);
});
it("retains condition-only legacy allocations in a concise summary and total, not as boolean KPI rows", () => {
  const data = structuredClone(sample);
  const item = data.sets[0].items[0];
  item.label = "Recorded condition";
  item.availablePoints = 100;
  item.tracks = [
    {
      key: "condition",
      kind: "qualifying",
      unit: "qualification",
      meaning: "Preserved recorded condition.",
      target: { comparator: "equal", value: true },
    },
  ];
  const assessment = data.assessments[0];
  assessment.items[0].actuals = [{ trackKey: "condition", value: true }];
  assessment.items[0].awardedPoints = 100;
  assessment.totalPoints = 100;
  const original = JSON.stringify(data);
  render(<WeeklyKpiScorecard kpis={data} loadSet={vi.fn()} />);
  const table = screen.getByRole("table") as HTMLTableElement;
  expect(table.tBodies[0].rows).toHaveLength(0);
  expect(within(table).queryByText(/^(Yes|No)$/)).toBeNull();
  expect(within(table).getByText("100 / 100 points · 100%")).toBeTruthy();
  expect(
    screen.getByText("Recorded condition: 100 / 100 conditional points.", {
      exact: false,
    }),
  ).toBeTruthy();
  expect(screen.queryByText("Scoring and evidence")).toBeNull();
  expect(JSON.stringify(data)).toBe(original);
});
it("keeps scored rows including zero allocation before monitoring, preserving each group's stored order", () => {
  const data = structuredClone(sample);
  const compound = data.sets[0].items[0];
  const item = (id: string, availablePoints: number | null) => ({
    ...structuredClone(compound),
    id,
    conceptId: id,
    label: id,
    tracks: [{ ...structuredClone(compound.tracks[0]), availablePoints }],
  });
  data.sets[0].items = [
    item("Monitor first", null),
    item("Zero allocation", 0),
    compound,
    item("Monitor last", null),
  ];
  data.assessments = [];
  const original = JSON.stringify(data);
  render(<WeeklyKpiScorecard kpis={data} loadSet={vi.fn()} />);
  expect(
    within(screen.getByRole("table"))
      .getAllByRole("rowheader")
      .map((row) => row.textContent),
  ).toEqual([
    "Zero allocation",
    "Qualifying sessions · sessions",
    "Qualifying sessions · minutes",
    "Monitor firstMonitoring",
    "Monitor lastMonitoring",
    "Total",
  ]);
  expect(JSON.stringify(data)).toBe(original);
});
it("orders a monitoring measurement of a scored KPI after scored rows and shows no points for it", () => {
  const data = structuredClone(sample);
  delete data.sets[0].items[0].tracks[1].availablePoints;
  delete data.assessments[0].items[0].actuals[1].awardedPoints;
  data.assessments[0].extras = [
    {
      label: "Authored extra",
      points: 5,
      explanation: "Relevant extra",
      evidence: data.assessments[0].items[0].evidence,
    },
  ];
  render(<WeeklyKpiScorecard kpis={data} loadSet={vi.fn()} />);
  const table = screen.getByRole("table") as HTMLTableElement;
  expect(
    [...table.tBodies[0].rows].map((row) => [
      row.cells[0].textContent,
      row.cells.length === 4
        ? row.cells[3].textContent
        : row.cells[2].textContent,
    ]),
  ).toEqual([
    ["Qualifying sessions · sessions", "0 / 60"],
    ["Authored extra", "+5"],
    ["Qualifying sessions · minutesMonitoring", "—"],
  ]);
  expect(screen.getByText("112.5 / 60 points · 187.5%")).toBeTruthy();
  expect(pointsFill("112.5 / 60 points · 187.5%")?.style.width).toBe("100%");
  for (const row of [...table.tBodies[0].rows].slice(1)) {
    expect(row.querySelector(".weekly-kpi-points-bar")).toBeNull();
  }
});
it("shows an unmapped legacy multi-measurement pool once as combined points, not split or Shared", () => {
  const data = structuredClone(sample);
  const item = data.sets[0].items[0];
  for (const track of item.tracks) delete track.availablePoints;
  item.availablePoints = 100;
  const result = data.assessments[0].items[0];
  for (const actual of result.actuals) delete actual.awardedPoints;
  result.awardedPoints = 0;
  const { rerender } = render(
    <WeeklyKpiScorecard kpis={data} loadSet={vi.fn()} />,
  );
  const table = screen.getByRole("table") as HTMLTableElement;
  expect(
    [...table.tBodies[0].rows].map((row) => row.cells[0].textContent),
  ).toEqual([
    "Qualifying sessions · sessions",
    "Qualifying sessions · minutes",
    "Qualifying sessions · combined points",
  ]);
  expect(screen.getAllByText("0 / 100")).toHaveLength(1);
  expect(screen.getAllByText("—")).toHaveLength(3);
  expect(screen.getByText("Saved before per-measurement points")).toBeTruthy();
  expect(screen.queryByText("Shared")).toBeNull();
  expect(table.querySelector("[rowspan]")).toBeNull();
  expect(screen.getByText("112.5 / 100 points · 112.5%")).toBeTruthy();
  result.awardedPoints = 25;
  rerender(<WeeklyKpiScorecard kpis={data} loadSet={vi.fn()} />);
  expect(pointsFill("25 / 100")?.style.width).toBe("25%");
  result.awardedPoints = -5;
  rerender(<WeeklyKpiScorecard kpis={data} loadSet={vi.fn()} />);
  expect(pointsFill("-5 / 100")?.style.width).toBe("0%");
});
it("distinguishes empty, unassessed and incomplete latest-plan reads without obsolete fallback", () => {
  const { rerender } = render(
    <WeeklyKpiScorecard kpis={null} loadSet={vi.fn()} />,
  );
  expect(screen.getByText(/No goals saved for this plan/)).toBeTruthy();
  rerender(
    <WeeklyKpiScorecard
      kpis={{ ...sample, assessments: [] }}
      loadSet={vi.fn()}
    />,
  );
  expect(screen.getByText(/Not assessed — not a zero/)).toBeTruthy();
  rerender(
    <WeeklyKpiScorecard
      kpis={{ ...sample, complete: false, sets: [], assessments: [] }}
      loadSet={vi.fn()}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("complete read");
  rerender(
    <WeeklyKpiScorecard
      kpis={{ ...sample, latestId: "missing-new-targets" }}
      loadSet={vi.fn()}
    />,
  );
  expect(screen.queryByText(/112.5/)).toBeNull();
  expect(screen.getByText(/No goals saved for this plan/)).toBeTruthy();
});
it("automatically narrows incomplete latest reads and refreshes new targets rather than pinning an obsolete selection", async () => {
  let latest = "first-latest";
  const requests: URLSearchParams[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const query = new URL(url, "http://localhost").searchParams;
      if (query.get("view") !== "upcoming") requests.push(query);
      return Response.json({
        record: null,
        kpis: query.get("setId")
          ? {
              ...sample,
              latestId: latest,
              latestPlanSetId: latest,
              sets: [{ ...sample.sets[0], id: latest }],
              assessments: [],
            }
          : {
              ...sample,
              latestId: latest,
              latestPlanSetId: latest,
              complete: false,
              sets: [],
              assessments: [],
            },
      });
    }),
  );
  const { result } = renderHook(useWeeklyFeature);
  await act(() => result.current.load("current"));
  expect(result.current.kpis).toMatchObject({
    complete: true,
    latestPlanSetId: latest,
  });
  latest = "newer-latest";
  await act(() => result.current.refresh());
  expect(result.current.kpis?.sets[0].id).toBe(latest);
  expect(requests.map((query) => query.get("setId"))).toEqual([
    null,
    "first-latest",
    null,
    "newer-latest",
  ]);
});

it("rejects a late automatic narrowing response after a newer selected week", async () => {
  let finish!: (value: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const query = new URL(url, "http://localhost").searchParams;
      if (query.has("setId"))
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      if (query.get("weekStart") === "2026-10-26")
        return Response.json({
          record: { revision: "selected" },
          kpis: sample,
        });
      return Response.json({
        record: null,
        kpis: {
          ...sample,
          latestPlanSetId: "narrow",
          complete: false,
          sets: [],
        },
      });
    }),
  );
  const { result } = renderHook(useWeeklyFeature);
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.load("current");
  });
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  await act(() => result.current.load("history", "2026-10-26"));
  await act(async () => {
    finish(Response.json({ record: { revision: "obsolete" }, kpis: sample }));
    await pending;
  });
  expect(result.current.week).toBe("2026-10-26");
  expect(result.current.record?.revision).toBe("selected");
});

it("reads progress/weekly selection without writes, retains range and ignores stale selected-week responses", async () => {
  const requests: string[] = [];
  let resolveOld: (response: Response) => void = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      expect(init?.method ?? "GET").toBe("GET");
      requests.push(url);
      const query = new URL(url, "http://localhost").searchParams;
      if (query.get("weekStart") === "2026-10-26")
        return new Promise<Response>((resolve) => {
          resolveOld = resolve;
        });
      return Promise.resolve(
        Response.json(
          query.get("view") === "progress"
            ? { from: "2026-11-02", through: "2026-11-09", weeks: [] }
            : { record: null, kpis: sample },
        ),
      );
    }),
  );
  function Test() {
    const weekly = useWeeklyFeature();
    const run = (work: Promise<unknown>) => {
      work.catch(() => {
        throw new Error("Unexpected test action failure");
      });
    };
    return (
      <>
        <button onClick={() => run(weekly.load("history", "2026-10-26"))}>
          Old
        </button>
        <button onClick={() => run(weekly.load("history", "2026-11-09"))}>
          New
        </button>
        <button onClick={() => run(weekly.loadProgress("1m"))}>Range</button>
        <WeeklyPlanView
          weekly={weekly}
          openGeneral={async () => {}}
          close={() => {}}
          closeRef={{ current: null }}
          run={run}
        >
          {null}
        </WeeklyPlanView>
      </>
    );
  }
  render(<Test />);
  fireEvent.click(screen.getByText("Old"));
  fireEvent.click(screen.getByText("New"));
  await screen.findByText(/2026-11-09 –/);
  resolveOld(Response.json({ record: null, kpis: { ...sample, sets: [] } }));
  await waitFor(() => expect(screen.getByText(/2026-11-09 –/)).toBeTruthy());
  fireEvent.click(screen.getByText("Range"));
  await screen.findByRole("heading", { name: "Weekly achievement" });
  expect(screen.getByRole("combobox", { name: "Period" })).toHaveProperty(
    "value",
    "1m",
  );
  expect(
    screen.queryByRole("button", { name: /Reload|Load range/ }),
  ).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "Period" }), {
    target: { value: "12m" },
  });
  await waitFor(() =>
    expect(requests.filter((r) => r.includes("view=progress"))).toHaveLength(2),
  );
  expect(screen.getByRole("combobox", { name: "Period" })).toHaveProperty(
    "value",
    "12m",
  );
});
it("shows stored measured actuals in the grid with compact stale/incomplete state while points and total stay reviewed", () => {
  const data = structuredClone(sample);
  data.measured = {
    weekStart: "2026-11-09",
    timeZone: "UTC",
    revision: "m",
    concepts: {
      sessions: {
        success: {
          recipeVersion: 1,
          status: "incomplete",
          values: { count: 3, time: 125 },
          signatures: {
            count: JSON.stringify([
              "numeric",
              "sessions",
              "Selected session count",
            ]),
            time: JSON.stringify([
              "numeric",
              "minutes",
              "Selected session duration",
            ]),
          },
          measuredAt: "2026-11-11T08:00:00Z",
          asOf: "2026-11-11T08:00:00Z",
          basis: "b",
        },
      },
    },
  };
  render(<WeeklyKpiScorecard kpis={data} loadSet={vi.fn()} />);
  const table = screen.getByRole("table") as HTMLTableElement;
  expect(
    [...table.tBodies[0].rows].map(
      (row) => row.cells[2].firstElementChild?.textContent,
    ),
  ).toEqual(["3 sessionsIncomplete", "2 h 5 minIncomplete"]);
  expect(
    [...table.tBodies[0].rows].map((row) => row.cells[3].textContent),
  ).toEqual(["0 / 60", "0 / 40"]);
  expect(screen.getByText("112.5 / 100 points · 112.5%")).toBeTruthy();
  expect(document.querySelector(".training-plan-meta")?.textContent).toMatch(
    /^Actuals measured .+ · Points as of .+ · Provisional$/,
  );
  data.sets[0].items[0].tracks[0].meaning = "Different meaning";
  cleanup();
  render(<WeeklyKpiScorecard kpis={data} loadSet={vi.fn()} />);
  expect(
    (screen.getByRole("table") as HTMLTableElement).tBodies[0].rows[0].cells[2]
      .firstElementChild?.textContent,
  ).toBe("0 sessions");
});

function autoWeek(): KpiRead {
  const track = (key: string, unit: string, meaning: string) => ({
    key,
    kind: "numeric" as const,
    unit,
    meaning,
    target: { comparator: "at-least" as const, value: 10 },
    availablePoints: 10,
    pointsRule: { kind: "proportional" as const },
  });
  const ascent = track("metres", "m", "Authored ascent");
  const outing = track("minutes", "min", "Authored longest outing");
  const measure = (
    key: string,
    value: number | null,
    track_: typeof ascent,
  ) => ({
    success: {
      recipeVersion: 1,
      status: "measured" as const,
      values: { [key]: value },
      signatures: {
        [key]: JSON.stringify([track_.kind, track_.unit, track_.meaning]),
      },
      measuredAt: "2026-11-10T12:00:00Z",
      asOf: "2026-11-10T11:00:00Z",
      basis: "authored",
    },
  });
  return {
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
          {
            id: "a",
            conceptId: "ascent",
            label: "Weekly ascent",
            tracks: [ascent],
          },
          {
            id: "o",
            conceptId: "outing",
            label: "Longest outing",
            tracks: [outing],
          },
        ],
      },
    ],
    assessments: [],
    measured: {
      weekStart: "2026-11-09",
      timeZone: "UTC",
      revision: "m",
      concepts: {
        ascent: measure("metres", 5, ascent),
        outing: measure("minutes", null, outing),
      },
    },
  };
}

it("shows a complete empty outing measurement as 0 with numeric points and a full total", () => {
  render(<WeeklyKpiScorecard kpis={autoWeek()} loadSet={vi.fn()} />);
  const rows = [
    ...(screen.getByRole("table") as HTMLTableElement).tBodies[0].rows,
  ];
  expect(rows[1].cells[2].textContent).toBe("0 min");
  expect(rows[1].cells[3].textContent).toContain("0 / 10");
  expect(screen.getByText("5 / 20 points · 25%")).toBeTruthy();
  expect(pointsFill("5 / 10")?.style.width).toBe("50%");
  expect(pointsFill("0 / 10")?.style.width).toBe("0%");
  expect(pointsFill("5 / 20 points · 25%")?.style.width).toBe("25%");
  expect(pointsFill("5 / 10")?.getAttribute("aria-hidden")).toBe("true");
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.queryByText(/Partial/)).toBeNull();
});

it("shows a Partial total naming the Unknown KPIs when an actual is genuinely unknown", () => {
  const read = autoWeek();
  read.measured!.concepts.outing.success!.status = "incomplete";
  read.measured!.concepts.outing.success!.values.minutes = null;
  render(<WeeklyKpiScorecard kpis={read} loadSet={vi.fn()} />);
  expect(screen.getByText(/5 \/ 20 points · 25% · Partial/)).toBeTruthy();
  expect(pointsFill("— / 10")?.style.width).toBe("0%");
  const unknownNote = "Unknown, counted as 0: Longest outing";
  const hidden = screen.getByText(unknownNote);
  expect(hidden.classList.contains("visually-hidden")).toBe(true);
  expect(hidden.closest("td")?.getAttribute("title")).toBe(unknownNote);
  expect(screen.queryByText("Overall score unavailable")).toBeNull();
  read.measured!.concepts.ascent.success!.values.metres = null;
  read.measured!.concepts.ascent.success!.status = "incomplete";
  read.measured!.concepts.ascent.failure = {
    recipeVersion: 1,
    reason: "failed",
    at: "2026-11-10T13:00:00Z",
  };
  read.measured!.concepts.outing.failure =
    read.measured!.concepts.ascent.failure;
  cleanup();
  render(<WeeklyKpiScorecard kpis={read} loadSet={vi.fn()} />);
  expect(screen.getByText("Not assessed")).toBeTruthy();
  expect(pointsFill("Not assessed")).toBeUndefined();
  expect(screen.queryByText(/Partial/)).toBeNull();
});

it("renders carried-forward suffixes and single-row subtitle updates on an adapted set while keeping the original set presentation intact", () => {
  const now = new Date("2026-11-10T12:00:00Z");
  const turn = {
    conversationId: "ui",
    turnId: "t1",
    previousAssistantId: null,
    timeZone: "UTC",
  };
  let seq = 0;
  const nextId = () => `set-${++seq}`;
  const initialState = applyKpiChange(
    {
      weekStart: "2026-11-09",
      commitment: {
        origin: "planned",
        items: [
          {
            id: "ascent-v1",
            conceptId: "weekly-ascent",
            label: "Weekly ascent credit",
            tracks: [
              {
                key: "gain",
                kind: "numeric",
                unit: "m",
                meaning: "Blended ascent",
                target: { comparator: "at-least", value: 1000 },
                availablePoints: 60,
                pointsRule: { kind: "proportional" },
              },
            ],
          },
          {
            id: "longest-v1",
            conceptId: "longest-ascent",
            label: "Ascent on longest outing",
            tracks: [
              {
                key: "gain",
                kind: "numeric",
                unit: "m",
                meaning: "Longest outing ascent",
                target: { comparator: "at-least", value: 500 },
                availablePoints: 40,
                pointsRule: { kind: "proportional" },
              },
            ],
          },
          {
            id: "real-v1",
            conceptId: "real-ascent",
            label: "Real ascent",
            tracks: [
              {
                key: "metres",
                kind: "numeric",
                unit: "m",
                meaning: "Unweighted metres climbed",
                target: { comparator: "at-least", value: 120 },
                availablePoints: null,
              },
            ],
          },
        ],
      },
      presentation: {
        setId: "new",
        tracks: [
          {
            itemId: "ascent-v1",
            conceptId: "weekly-ascent",
            trackKey: "gain",
            unitLabel: "ascent credits",
            explanation: "1 m climbed = 1 credit; snowboard counts.",
          },
          {
            itemId: "longest-v1",
            conceptId: "longest-ascent",
            trackKey: "gain",
            unitLabel: "ascent credits",
            explanation: "Outdated longest-outing note.",
          },
          {
            itemId: "real-v1",
            conceptId: "real-ascent",
            trackKey: "metres",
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
  const originalId = initialState.originalId!;
  const initialRead: KpiRead = {
    ...projectKpis("2026-11-09", initialState),
    presentation: initialState.presentations?.find(
      (entry) => entry.setId === originalId,
    ),
  };
  const adaptedState = applyKpiChange(
    {
      weekStart: "2026-11-09",
      commitment: {
        origin: "adaptation",
        items: [
          {
            ...initialState.sets[0].items[0],
            id: "ascent-v2",
          },
          {
            ...initialState.sets[0].items[1],
            id: "longest-v2",
            tracks: [
              {
                ...initialState.sets[0].items[1].tracks[0],
                target: { comparator: "at-least", value: 600 },
              },
            ],
          },
          initialState.sets[0].items[2],
        ],
      },
      presentation: {
        setId: "new",
        tracks: [
          {
            itemId: "longest-v2",
            conceptId: "longest-ascent",
            trackKey: "gain",
            explanation: null,
          },
        ],
      },
    },
    initialState,
    null,
    turn,
    [initialRead],
    now,
    nextId,
    () => {},
  );
  const adaptedRead: KpiRead = {
    ...projectKpis("2026-11-09", adaptedState),
    presentation: adaptedState.presentations?.find(
      (entry) => entry.setId === adaptedState.latestId,
    ),
  };
  const { rerender } = render(
    <WeeklyKpiScorecard kpis={adaptedRead} loadSet={vi.fn()} />,
  );
  const row = (name: RegExp) =>
    within(screen.getByRole("rowheader", { name }).closest("tr")!);
  expect(
    row(/^Weekly ascent credit/).getByText("≥ 1,000 ascent credits"),
  ).toBeTruthy();
  expect(
    screen.getByText("1 m climbed = 1 credit; snowboard counts."),
  ).toBeTruthy();
  expect(
    row(/^Ascent on longest outing/).getByText("≥ 600 ascent credits"),
  ).toBeTruthy();
  expect(screen.queryByText("Outdated longest-outing note.")).toBeNull();
  expect(row(/^Real ascent/).getByText("≥ 120")).toBeTruthy();

  const historicalRead: KpiRead = {
    ...projectKpis("2026-11-09", adaptedState, originalId),
    latestPlanSetId: originalId,
    presentation: adaptedState.presentations?.find(
      (entry) => entry.setId === originalId,
    ),
  };
  rerender(<WeeklyKpiScorecard kpis={historicalRead} loadSet={vi.fn()} />);
  expect(
    row(/^Ascent on longest outing/).getByText("≥ 500 ascent credits"),
  ).toBeTruthy();
  expect(screen.getByText("Outdated longest-outing note.")).toBeTruthy();
});
