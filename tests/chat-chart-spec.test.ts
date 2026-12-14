import { describe, expect, it } from "vitest";
import { parseChartSpec } from "../src/app/dashboard/chat-chart-spec";

const CHART_LIMITS = {
  sourceCharacters: 8_000,
  categories: 60,
  series: 6,
  textCharacters: 200,
};

const parse = (value: unknown) => parseChartSpec(JSON.stringify(value));

const cartesian = (overrides: Record<string, unknown> = {}) => ({
  type: "bar",
  title: "Weekly ascent",
  unit: "m",
  categories: ["Mon", "Tue", "Wed"],
  series: [{ name: "Ascent", values: [120, null, 151.6] }],
  ...overrides,
});

function reason(value: unknown) {
  const result = parse(value);
  expect(result.ok).toBe(false);
  return result.ok ? "" : result.reason;
}

describe("chat chart spec", () => {
  it.each(["bar", "line", "area"] as const)(
    "accepts a %s chart and keeps null as unknown",
    (type) => {
      const result = parse(cartesian({ type, yLabel: "Ascent", note: "n" }));
      expect(result).toEqual({
        ok: true,
        spec: {
          type,
          title: "Weekly ascent",
          unit: "m",
          yLabel: "Ascent",
          note: "n",
          stacked: false,
          categories: ["Mon", "Tue", "Wed"],
          series: [
            { name: "Ascent", unit: undefined, values: [120, null, 151.6] },
          ],
        },
      });
    },
  );

  it("accepts grouped and stacked series with per-series units", () => {
    const series = [
      { name: "Easy", unit: "min", values: [30, 40, 0] },
      { name: "Hard", values: [10, null, 5] },
    ];
    for (const stacked of [false, true]) {
      const result = parse(cartesian({ series, stacked }));
      expect(result.ok && result.spec.type === "bar" && result.spec).toEqual(
        expect.objectContaining({
          stacked,
          series: [
            { name: "Easy", unit: "min", values: [30, 40, 0] },
            { name: "Hard", unit: undefined, values: [10, null, 5] },
          ],
        }),
      );
    }
    expect(parse(cartesian({ type: "area", series, stacked: true })).ok).toBe(
      true,
    );
  });

  it("accepts progress rows, including unknown actuals and missing targets", () => {
    const result = parse({
      type: "progress",
      title: "This week",
      unit: "min",
      rows: [
        { label: "Longest outing", actual: 68.1, target: 150 },
        { label: "Strength", actual: null, target: 2, unit: "sessions" },
        { label: "Ascent", actual: 900, note: "No goal set" },
      ],
    });
    expect(result).toEqual({
      ok: true,
      spec: {
        type: "progress",
        title: "This week",
        unit: "min",
        note: undefined,
        rows: [
          {
            label: "Longest outing",
            actual: 68.1,
            target: 150,
            unit: undefined,
            note: undefined,
          },
          {
            label: "Strength",
            actual: null,
            target: 2,
            unit: "sessions",
            note: undefined,
          },
          {
            label: "Ascent",
            actual: 900,
            target: null,
            unit: undefined,
            note: "No goal set",
          },
        ],
      },
    });
  });

  it("ignores unknown keys and allows negative values in plain bar and line charts", () => {
    for (const type of ["bar", "line"]) {
      expect(
        parse(
          cartesian({
            type,
            color: "red",
            html: "<b>x</b>",
            series: [{ name: "Delta", values: [-5, 0, 3], style: "x" }],
          }),
        ).ok,
      ).toBe(true);
    }
  });

  it.each([
    ["broken JSON", "{", "not valid JSON"],
    ["a JSON array", "[]", "must be a JSON object"],
  ])("rejects %s", (_name, source, message) => {
    const result = parseChartSpec(source);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain(message);
  });

  it.each([
    ["unknown type", cartesian({ type: "pie" }), "unknown chart type"],
    ["missing title", cartesian({ title: " " }), "title is required"],
    ["missing categories", cartesian({ categories: [] }), "categories"],
    [
      "mismatched lengths",
      cartesian({ series: [{ name: "A", values: [1, 2] }] }),
      "one value per category",
    ],
    [
      "non-numeric value",
      cartesian({ series: [{ name: "A", values: [1, "2", 3] }] }),
      "finite number or null",
    ],
    [
      "boolean value",
      cartesian({ series: [{ name: "A", values: [1, true, 3] }] }),
      "finite number or null",
    ],
    [
      "negative stacked value",
      cartesian({
        stacked: true,
        series: [{ name: "A", values: [1, -2, 3] }],
      }),
      "must not be negative",
    ],
    ["stacked line", cartesian({ type: "line", stacked: true }), "line"],
    ["non-boolean stacked", cartesian({ stacked: "yes" }), "stacked"],
    [
      "negative progress",
      { type: "progress", title: "t", rows: [{ label: "a", actual: -1 }] },
      "must not be negative",
    ],
    ["progress without rows", { type: "progress", title: "t" }, "rows"],
    ["unsupported version", cartesian({ version: 2 }), "version"],
    ["non-text label", cartesian({ categories: [1, 2, 3] }), "must be text"],
  ])("rejects %s", (_name, spec, message) => {
    expect(reason(spec)).toContain(message);
  });

  it("enforces the size, category, series and label limits", () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => `C${index}`);
    expect(
      parse(
        cartesian({
          categories: many(CHART_LIMITS.categories),
          series: [
            { name: "A", values: many(CHART_LIMITS.categories).map(() => 1) },
          ],
        }),
      ).ok,
    ).toBe(true);
    expect(
      reason(
        cartesian({
          categories: many(CHART_LIMITS.categories + 1),
          series: [
            {
              name: "A",
              values: many(CHART_LIMITS.categories + 1).map(() => 1),
            },
          ],
        }),
      ),
    ).toContain("more than");
    expect(
      reason(
        cartesian({
          series: many(CHART_LIMITS.series + 1).map((name) => ({
            name,
            values: [1, 2, 3],
          })),
        }),
      ),
    ).toContain("more than");
    expect(
      reason(cartesian({ title: "x".repeat(CHART_LIMITS.textCharacters + 1) })),
    ).toContain("too long");
    expect(
      parseChartSpec(" ".repeat(CHART_LIMITS.sourceCharacters + 1)),
    ).toEqual({ ok: false, reason: "chart is too large" });
  });
});
