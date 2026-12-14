/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AssistantContent } from "../src/app/dashboard/markdown";
import { stubJsdomChartSize } from "./jsdom-chart-size";

let measureCharts: () => void;
beforeEach(() => {
  measureCharts = stubJsdomChartSize();
});
afterEach(cleanup);

const fence = (spec: unknown) =>
  ["```chart", JSON.stringify(spec, null, 2), "```"].join("\n");

const grouped = {
  type: "bar",
  title: "Weekly minutes",
  unit: "min",
  categories: ["Mon", "Tue", "Wed"],
  series: [
    { name: "Easy", values: [30, null, 45] },
    { name: "Hard", values: [10, 20, 0] },
  ],
};

function renderChat(content: string) {
  const view = render(<AssistantContent content={content} charts />);
  act(measureCharts);
  return view;
}

it("renders a chart block between prose in chat mode with a text alternative", () => {
  const { container } = renderChat(
    `Here is your week.\n\n${fence(grouped)}\n\nTuesday easy time is unknown.`,
  );
  const chart = screen.getByRole("figure", { name: "Weekly minutes chart" });
  expect(chart.dataset.chartType).toBe("bar");
  expect(within(chart).getByText("min")).toBeTruthy();
  const summary = document.getElementById(
    chart.getAttribute("aria-describedby")!,
  )!;
  expect(
    within(summary)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Mon: Easy 30 min, Hard 10 min",
    "Tue: Easy unknown, Hard 20 min",
    "Wed: Easy 45 min, Hard 0 min",
  ]);
  expect(
    within(chart).getByText("No data (not zero): Tue (Easy)"),
  ).toBeTruthy();
  expect(within(chart).getByText("Easy")).toBeTruthy();
  expect(container.querySelectorAll(".recharts-bar-rectangle").length).toBe(4);
  expect(screen.getByText("Here is your week.")).toBeTruthy();
  expect(screen.getByText("Tuesday easy time is unknown.")).toBeTruthy();
  expect(container.querySelector("pre")).toBeNull();
});

it("renders single-series line and area charts without a legend and leaves gaps", () => {
  const { container } = renderChat(
    [
      fence({ ...grouped, type: "line", series: [grouped.series[0]] }),
      fence({ ...grouped, type: "area", stacked: true, title: "Load" }),
    ].join("\n\n"),
  );
  const [line, area] = screen.getAllByRole("figure");
  expect(line.dataset.chartType).toBe("line");
  expect(line.querySelector(".chat-chart-legend")).toBeNull();
  expect(area.dataset.chartType).toBe("area");
  expect(area.querySelector(".chat-chart-legend")).not.toBeNull();
  expect(container.querySelectorAll(".recharts-line-curve").length).toBe(1);
  expect(
    container.querySelectorAll(".recharts-area-area").length,
  ).toBeGreaterThan(0);
});

it("draws progress rows capped at full width while keeping real values and unknowns as text", () => {
  renderChat(
    fence({
      type: "progress",
      title: "This week",
      unit: "min",
      rows: [
        { label: "Longest outing", actual: 68.1, target: 150 },
        { label: "Total time", actual: 400, target: 300 },
        { label: "Strength", actual: null, target: 2, unit: "sessions" },
        { label: "Ascent", actual: 900, unit: "m" },
      ],
    }),
  );
  const chart = screen.getByRole("figure", { name: "This week chart" });
  const rows = chart.querySelectorAll(".chat-chart-progress > li");
  expect(
    [...rows].map((row) => row.querySelector("strong")!.textContent),
  ).toEqual([
    "68.1 / 150 min · 45%",
    "400 / 300 min · 133%",
    "unknown / 2 sessions",
    "900 m",
  ]);
  const fills = [...rows].map(
    (row) =>
      (row.querySelector(".chat-chart-progress-bar > div") as HTMLElement)
        ?.style.width,
  );
  expect(fills).toEqual([`${(68.1 / 150) * 100}%`, "100%", "0%", undefined]);
  expect(
    rows[2]
      .querySelector(".chat-chart-progress-bar")!
      .getAttribute("data-state"),
  ).toBe("unknown");
  const summary = document.getElementById(
    chart.getAttribute("aria-describedby")!,
  )!;
  expect(summary.textContent).toContain("Ascent: 900 m, no target");
});

it("renders known shares, a grouped Other, and an ungrouped text alternative", () => {
  const { container } = renderChat(
    fence({
      type: "donut",
      title: "Calories by activity",
      unit: "kcal",
      slices: [
        { label: "Hiking", value: 75 },
        { label: "Snowboarding", value: 22.5 },
        { label: "Walking", value: 2 },
        { label: "Cycling", value: 0.5 },
        { label: "Swimming", value: 0 },
        { label: "Mountaineering", value: null },
      ],
      note: "One activity type has no calorie estimate.",
    }),
  );
  const chart = screen.getByRole("figure", {
    name: "Calories by activity chart",
  });
  const center = chart.querySelector(".chat-chart-donut-total")!;
  expect(center.textContent).toBe("100 kcaltotal");
  const rows = chart.querySelectorAll(".chat-chart-donut-legend li");
  expect(
    [...rows].map((row) => [
      row.querySelector("span")?.textContent,
      row.querySelector("strong")?.textContent,
    ]),
  ).toEqual([
    ["Hiking", "75 kcal · 75%"],
    ["Snowboarding", "22.5 kcal · 22.5%"],
    ["Other (2 types)", "2.5 kcal · 2.5%"],
    ["Swimming", "0 kcal · 0%"],
    ["Mountaineering", "unknown"],
  ]);
  expect(
    [...container.querySelectorAll(".recharts-pie-sector path")].map((path) =>
      path.getAttribute("fill"),
    ),
  ).toEqual(["var(--chart-1)", "var(--chart-2)", "var(--faint)"]);
  const summary = document.getElementById(
    chart.getAttribute("aria-describedby")!,
  )!;
  expect(
    within(summary)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "total: 100 kcal",
    "Hiking: 75 kcal · 75%",
    "Snowboarding: 22.5 kcal · 22.5%",
    "Walking: 2 kcal · 2%",
    "Cycling: 0.5 kcal · 0.5%",
    "Swimming: 0 kcal · 0%",
    "Mountaineering: unknown",
  ]);
  expect(
    within(chart).getByText("One activity type has no calorie estimate."),
  ).toBeTruthy();
});

it("keeps at most six donut segments even when all shares exceed 3%", () => {
  const { container } = renderChat(
    fence({
      type: "donut",
      title: "Even split",
      centerLabel: "recorded",
      slices: Array.from({ length: 8 }, (_, index) => ({
        label: `Type ${index + 1}`,
        value: 50,
      })),
    }),
  );
  expect(container.querySelectorAll(".recharts-pie-sector path")).toHaveLength(
    6,
  );
  const legend = container.querySelector(".chat-chart-donut-legend")!;
  expect(
    within(legend as HTMLElement).getByText("Other (3 types)"),
  ).toBeTruthy();
  expect(within(legend as HTMLElement).getByText("150 · 37.5%")).toBeTruthy();
  expect(screen.getByText("recorded", { exact: true })).toBeTruthy();
});

it.each([
  '{"type":"pie","title":"Nope"}',
  '{"type":"donut","title":"Nope","slices":[{"label":"Missing","value":null}]}',
])(
  "falls back to the code block with a short note for an invalid chart (%s)",
  (source) => {
    const { container } = renderChat(
      `Before\n\n\`\`\`chart\n${source}\n\`\`\`\n\nAfter`,
    );
    expect(screen.queryByRole("figure")).toBeNull();
    expect(screen.getByText("Chart unavailable")).toBeTruthy();
    expect(container.querySelector("pre code")!.textContent).toBe(source);
    expect(screen.getByText("Before")).toBeTruthy();
    expect(screen.getByText("After")).toBeTruthy();
  },
);

it("keeps an unfinished streaming chart fence as plain code", () => {
  const partial = '```chart\n{"type":"bar","title":"Weekly';
  const { container } = renderChat(`Intro\n\n${partial}`);
  expect(screen.queryByRole("figure")).toBeNull();
  expect(screen.queryByText("Chart unavailable")).toBeNull();
  expect(container.querySelector("pre code")!.textContent).toBe(
    '{"type":"bar","title":"Weekly',
  );
});

it("leaves chart fences as ordinary code outside chat and other languages as code", () => {
  const content = `${fence(grouped)}\n\n\`\`\`json\n{"a":1}\n\`\`\``;
  const plan = render(<AssistantContent content={content} />);
  const planHtml = plan.container.innerHTML;
  expect(plan.container.querySelectorAll("pre").length).toBe(2);
  expect(screen.queryByRole("figure")).toBeNull();
  cleanup();
  const chat = renderChat(content);
  expect(screen.getAllByRole("figure")).toHaveLength(1);
  expect(chat.container.querySelectorAll("pre").length).toBe(1);
  expect(planHtml).toContain(JSON.stringify(grouped, null, 2).split("\n")[1]);
});

it("keeps negative bar values below a zero baseline", () => {
  const { container } = renderChat(
    fence({
      type: "bar",
      title: "Change",
      categories: ["A", "B"],
      series: [{ name: "Delta", values: [-20, 40] }],
    }),
  );
  const ticks = [
    ...container.querySelectorAll(
      ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value",
    ),
  ].map((tick) => Number(tick.textContent));
  expect(Math.min(...ticks)).toBeLessThanOrEqual(-20);
  expect(Math.max(...ticks)).toBeGreaterThanOrEqual(40);
});
