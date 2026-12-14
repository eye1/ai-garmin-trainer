import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../scripts/demo/load", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../scripts/demo/load")>();
  const cache = new Map<string, ReturnType<typeof actual.loadDataset>>();
  return {
    ...actual,
    loadDataset: (...args: Parameters<typeof actual.loadDataset>) => {
      const [root, dataset, anchor, overlays] = args;
      if (root !== resolve(import.meta.dirname, "..") || overlays?.length)
        return actual.loadDataset(...args);
      const key = JSON.stringify([dataset, anchor]);
      if (!cache.has(key)) cache.set(key, actual.loadDataset(...args));
      return cache.get(key)!;
    },
  };
});
import { loadScene } from "../scripts/demo/scene";

const repo = resolve(import.meta.dirname, "..");
const still = { type: "capture", name: "shot", kind: "still" };
const scene = {
  schemaVersion: 1,
  dataset: "outbeat-demo",
  viewport: "wide",
  steps: [still],
};
const real = { ...scene, dataset: "outbeat-real-demo", anchor: "2026-11-30" };
const plan = { type: "navigate", view: "training-plan" };
const tab = (value: string) => ({ type: "plan-tab", tab: value });

function check(value: unknown, only?: string) {
  const root = mkdtempSync(join(tmpdir(), "demo-scenes-"));
  const file = join(root, "unit-scene.json");
  try {
    writeFileSync(file, JSON.stringify(value));
    return loadScene(repo, file, only);
  } finally {
    rmSync(root, { recursive: true });
  }
}

describe("demo scene preflight", () => {
  it("resolves a real fixture id and terrain section, and defaults frame size and rate", () => {
    const parsed = check({
      ...scene,
      steps: [
        { type: "navigate", view: "activities" },
        { type: "activity", id: "alpine-ridge-hike" },
        { type: "terrain", section: 1 },
        { type: "capture", kind: "frames", durationMs: 125, name: "clip" },
      ],
    });
    expect(parsed.steps[3]).toMatchObject({ fps: 24, width: 2120 });
  });

  it.each([
    [{ ...scene, unknown: true }, /unknown/],
    [{ ...scene, anchor: "2026-02-31" }, /anchor/],
    [{ ...scene, dataset: "missing-dataset" }, /dataset/],
    [{ ...scene, viewport: { width: 2000, height: 850 } }, /viewport/],
    [{ ...scene, steps: [{ ...still, selector: "body" }] }, /steps.*selector/],
    [{ ...scene, steps: [still, still] }, /steps\[1\]\.name/],
    [
      {
        ...scene,
        steps: [{ type: "activity", id: "missing-activity" }, still],
      },
      /steps\[0\]\.id/,
    ],
    [
      { ...scene, steps: [{ type: "terrain", section: 100 }, still] },
      /steps\[0\]\.section/,
    ],
    [
      { ...scene, steps: [{ ...still, kind: "frames", durationMs: 1 }] },
      /durationMs/,
    ],
    [
      {
        ...scene,
        steps: [{ ...still, kind: "frames", durationMs: 60_000, fps: 60 }],
      },
      /durationMs/,
    ],
    [
      {
        ...scene,
        steps: [{ type: "chat-text", text: "a".repeat(513) }, still],
      },
      /text/,
    ],
    [
      {
        ...scene,
        steps: [{ ...still, kind: "recording", durationMs: 60_001 }],
      },
      /durationMs/,
    ],
    [{ ...scene, steps: [{ ...still, kind: "window-still", pid: 7 }] }, /pid/],
  ])(
    "rejects invalid scene and names its file and field (%#)",
    (value, field) => {
      expect(() => check(value)).toThrow(/unit-scene\.json/);
      expect(() => check(value)).toThrow(field);
    },
  );

  it("parses both native capture kinds without target arguments", () => {
    const steps = [
      { ...still, kind: "window-still" },
      { ...still, name: "movie", kind: "recording", durationMs: 2000 },
    ];
    expect(check({ ...scene, steps }).steps).toEqual(steps);
  });

  it("accepts an enlarge step for each widget and its close, and refuses an unknown widget", () => {
    const steps = [
      { type: "navigate", view: "activities" },
      { type: "activity", id: "alpine-ridge-hike" },
      { type: "viewport", width: 420, height: 800 },
      ...(
        ["heart-rate", "elevation", "speed", "route", "zones"] as const
      ).flatMap((widget) => [
        { type: "enlarge", widget },
        { type: "enlarge-close" },
      ]),
      still,
    ];
    expect(check({ ...scene, steps }).steps.length).toBe(steps.length);
    expect(() =>
      check({
        ...scene,
        steps: [{ type: "enlarge", widget: "terrain-table" }, still],
      }),
    ).toThrow(/steps\[0\]/);
  });

  it("accepts route colour steps only while the route map is enlarged", () => {
    const steps = [
      { type: "navigate", view: "activities" },
      { type: "activity", id: "alpine-ridge-hike" },
      { type: "enlarge", widget: "route" },
      ...(["grade", "hr-zone", "speed", "plain"] as const).map((metric) => ({
        type: "route-metric",
        metric,
      })),
      still,
    ];
    expect(check({ ...scene, steps }).steps.length).toBe(steps.length);
    for (const before of [
      [],
      [{ type: "enlarge", widget: "speed" }],
      [{ type: "enlarge", widget: "route" }, { type: "enlarge-close" }],
    ])
      expect(() =>
        check({
          ...scene,
          steps: [...before, { type: "route-metric", metric: "grade" }, still],
        }),
      ).toThrow(/route-metric|steps\[\d\]\.metric/);
    expect(() =>
      check({
        ...scene,
        steps: [
          { type: "enlarge", widget: "route" },
          { type: "route-metric", metric: "power" },
          still,
        ],
      }),
    ).toThrow(/steps\[1\]/);
    const mapSteps = [
      { type: "navigate", view: "activities" },
      { type: "activity", id: "alpine-ridge-hike" },
      { type: "enlarge", widget: "route" },
      { type: "map-state", expect: "mapbox" },
      { type: "map-control", control: "two-d" },
      { type: "map-control", control: "three-d" },
      { type: "map-control", control: "rotate" },
      { type: "map-control", control: "north" },
      { type: "map-control", control: "fit" },
      { type: "map-state", expect: "fallback" },
      { type: "map-state", expect: "standard" },
      still,
    ];
    expect(check({ ...scene, steps: mapSteps }).steps.length).toBe(
      mapSteps.length,
    );
    for (const step of [
      { type: "map-state", expect: "mapbox" },
      { type: "map-control", control: "two-d" },
    ])
      expect(() => check({ ...scene, steps: [step, still] })).toThrow(
        /steps\[0\]/,
      );
    for (const control of [
      "outdoors",
      "standard",
      "satellite",
      "dark",
      "light",
    ])
      expect(() =>
        check({
          ...scene,
          steps: [
            ...mapSteps.slice(0, 4),
            { type: "map-control", control },
            still,
          ],
        }),
      ).toThrow(/steps\[4\]/);
  });

  it("accepts each new step in a valid order and resolves the numeric id", () => {
    const parsed = check({
      ...real,
      steps: [
        plan,
        tab("history"),
        { type: "history-week", index: 2 },
        { type: "cell-mark", row: 1, column: 3 },
        { type: "total-mark" },
        tab("progress"),
        { type: "progress-period", period: "6m" },
        { type: "readout", chart: "achievement", point: 4 },
        { type: "readout-clear" },
        { type: "navigate", view: "health" },
        { type: "health-period", period: "monthly" },
        { type: "navigate", view: "activities" },
        { type: "activity-search", text: "snow" },
        { type: "activity", id: "resort-snowboard-day" },
        {
          ...still,
          name: "typed",
          kind: "frames",
          durationMs: 500,
          pace: { kind: "activity-search", text: "snow" },
        },
        { type: "navigate", view: "trainer" },
        { type: "chat-text", text: "How consistent was I?" },
        { type: "chat-submit", until: "pending" },
        { ...still, name: "pending" },
        { type: "chat-answer" },
      ],
    });
    const submit = parsed.steps.find((step) => step.type === "chat-submit");
    expect(submit).toMatchObject({ until: "pending" });
    const found = parsed.steps.find((step) => step.type === "activity");
    expect(found).toMatchObject({
      garminId: expect.stringMatching(/^\d{11}$/),
    });
    expect(parsed).toMatchObject({
      timeZone: "UTC",
      modelLabel: "Outbeat coach",
    });
  });

  it("defaults chat-submit to waiting for the answer", () => {
    const parsed = check({
      ...scene,
      steps: [{ type: "chat-submit" }, still],
    });
    expect(parsed.steps[0]).toMatchObject({ until: "answer" });
  });

  it.each([
    [[tab("history"), still], /steps\[0\]\.tab.*Plan view/],
    [[plan, tab("settings"), still], /steps\[1\]/],
    [
      [plan, { type: "history-week", index: 1 }, still],
      /steps\[1\]\.index.*history/,
    ],
    [
      [plan, tab("history"), { type: "history-week", index: 13 }, still],
      /steps\[2\]\.index/,
    ],
    [
      [plan, tab("history"), { type: "history-week", index: 0 }, still],
      /steps\[2\]\.index/,
    ],
    [
      [plan, { type: "progress-period", period: "6m" }, still],
      /steps\[1\]\.period.*progress/,
    ],
    [
      [
        plan,
        tab("progress"),
        { type: "progress-period", period: "24m" },
        still,
      ],
      /steps\[2\]/,
    ],
    [
      [plan, { type: "readout", chart: "achievement", point: 1 }, still],
      /steps\[1\]\.chart/,
    ],
    [
      [
        plan,
        tab("progress"),
        { type: "readout", chart: "sleep", point: 1 },
        still,
      ],
      /steps\[2\]/,
    ],
    [
      [
        plan,
        tab("progress"),
        { type: "readout", chart: "achievement", point: 101 },
        still,
      ],
      /steps\[2\]/,
    ],
    [
      [{ type: "health-period", period: "monthly" }, still],
      /steps\[0\]\.period.*health/,
    ],
    [
      [
        { type: "navigate", view: "health" },
        { type: "health-period", period: "yearly" },
        still,
      ],
      /steps\[1\]/,
    ],
    [
      [{ type: "activity-search", text: "snow" }, still],
      /steps\[0\]\.text.*activities/,
    ],
    [
      [
        { type: "navigate", view: "activities" },
        { type: "activity-search", text: "x".repeat(101) },
        still,
      ],
      /steps\[1\]/,
    ],
    [
      [plan, tab("progress"), { type: "cell-mark", row: 1, column: 1 }, still],
      /steps\[2\]/,
    ],
    [[plan, tab("general"), { type: "total-mark" }, still], /steps\[2\]/],
    [[plan, { type: "cell-mark", row: 0, column: 1 }, still], /steps\[1\]/],
    [[{ type: "chat-submit", until: "never" }, still], /steps\[0\]/],
    [
      [
        {
          ...still,
          kind: "frames",
          durationMs: 500,
          pace: { kind: "activity-search", text: "snow" },
        },
      ],
      /steps\[0\]\.pace.*activities/,
    ],
    [[{ type: "chat-answer", until: "x" }, still], /steps\[0\]/],
  ])(
    "refuses a misplaced or malformed new step with file and field (%#)",
    (steps, field) => {
      const value = { ...real, steps };
      expect(() => check(value)).toThrow(/unit-scene\.json/);
      expect(() => check(value)).toThrow(field);
    },
  );

  it("refuses a History week the dataset does not have", () => {
    expect(() =>
      check({
        ...scene,
        steps: [
          plan,
          tab("history"),
          { type: "history-week", index: 12 },
          still,
        ],
      }),
    ).toThrow(/History has \d+ weeks?, fewer than 12/);
  });

  it.each(["missing", ""])(
    "refuses an unknown capture selection (%s)",
    (only) => {
      expect(() => check(scene, only)).toThrow(/unit-scene\.json.*--only/);
    },
  );
});

describe("committed example scenes", () => {
  const folder = join(repo, "demo-fixtures/scenes");
  const files = readdirSync(folder).filter((name) => name.endsWith(".json"));

  it.each(files)("%s passes preflight", (name) => {
    expect(() => loadScene(repo, join(folder, name))).not.toThrow();
  });

  it("covers every promo shot type on the real-data dataset", () => {
    const real = files
      .map((name) => loadScene(repo, join(folder, name)))
      .filter((loaded) => loaded.dataset === "outbeat-real-demo");
    const types = new Set(
      real.flatMap((loaded) => loaded.steps.map((step) => step.type)),
    );
    for (const type of [
      "plan-tab",
      "history-week",
      "health-period",
      "progress-period",
      "activity-search",
      "cell-mark",
      "total-mark",
      "readout",
      "table",
      "terrain",
      "activity",
      "chat-submit",
      "chat-answer",
    ])
      expect(types, type).toContain(type);
    const submits = real.flatMap((loaded) =>
      loaded.steps.filter((step) => step.type === "chat-submit"),
    );
    expect(submits.some((step) => step.until === "pending")).toBe(true);
  });
});
