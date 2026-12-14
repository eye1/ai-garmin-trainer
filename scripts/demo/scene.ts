import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  analyzeTerrainSections,
  type TerrainPoint,
} from "../../src/lib/analytics/terrain-sections";
import { storedTime } from "./insert";
import { garminIdFor } from "./ids";
import { FixtureError, loadDataset, parseFile } from "./load";
import {
  overlayRecords,
  readOverlays,
  sceneOverlayInput,
  type OverlayInput,
} from "./overlay";
import { slug } from "./schema";

const int = (min: number, max: number) => z.number().int().min(min).max(max);
const fraction = z.number().min(0).max(1);
const region = z.enum(["chat", "activity", "plan", "health"]);
const chatText = z.string().max(512);
const searchText = z.string().max(100);
const planTab = z.enum(["current", "next", "general", "history", "progress"]);
const table = z.enum(["chat-answer", "weekly-points"]);
const viewport = z.union([
  z.enum(["wide", "medium", "narrow", "wide-short", "narrow-short"]),
  z.strictObject({ width: int(420, 1440), height: int(600, 960) }),
]);
const capture = { type: z.literal("capture"), name: slug };
const step = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("navigate"),
    view: z.enum([
      "trainer",
      "activities",
      "health",
      "sleep",
      "training-plan",
      "progress",
    ]),
  }),
  z.strictObject({ type: z.literal("activity"), id: slug.max(59) }),
  z.strictObject({ type: z.literal("terrain"), section: int(1, 100) }),
  z.strictObject({
    type: z.literal("enlarge"),
    widget: z.enum(["heart-rate", "elevation", "speed", "route", "zones"]),
  }),
  z.strictObject({ type: z.literal("enlarge-close") }),
  z.strictObject({
    type: z.literal("route-metric"),
    metric: z.enum(["grade", "hr-zone", "speed", "plain"]),
  }),
  z.strictObject({
    type: z.literal("map-control"),
    control: z.enum([
      "two-d",
      "three-d",
      "rotate",
      "north",
      "fit",
      "outdoors",
      "standard",
      "satellite",
      "dark",
      "light",
    ]),
  }),
  z.strictObject({
    type: z.literal("map-state"),
    expect: z.enum(["mapbox", "fallback", "standard"]),
  }),
  z.strictObject({
    type: z.literal("viewport"),
    width: int(420, 1440),
    height: int(600, 960),
  }),
  z.strictObject({
    type: z.literal("table"),
    table,
    axis: z.enum(["row", "column"]),
    index: int(1, 100),
  }),
  z.strictObject({ type: z.literal("scroll"), region, position: fraction }),
  z.strictObject({ type: z.literal("plan-tab"), tab: planTab }),
  z.strictObject({ type: z.literal("history-week"), index: int(1, 12) }),
  z.strictObject({
    type: z.literal("health-period"),
    period: z.enum(["daily", "weekly", "monthly"]),
  }),
  z.strictObject({
    type: z.literal("progress-period"),
    period: z.enum(["1m", "2m", "3m", "6m", "12m"]),
  }),
  z.strictObject({ type: z.literal("activity-search"), text: searchText }),
  z.strictObject({
    type: z.literal("cell-mark"),
    row: int(1, 100),
    column: int(1, 100),
  }),
  z.strictObject({ type: z.literal("total-mark") }),
  z.strictObject({
    type: z.literal("readout"),
    chart: z.literal("achievement"),
    point: int(1, 100),
  }),
  z.strictObject({ type: z.literal("readout-clear") }),
  z.strictObject({ type: z.literal("chat-text"), text: chatText }),
  z.strictObject({
    type: z.literal("chat-submit"),
    until: z.enum(["answer", "pending"]).default("answer"),
  }),
  z.strictObject({ type: z.literal("chat-answer") }),
  z.strictObject({ type: z.literal("settle"), durationMs: int(0, 5000) }),
  z.discriminatedUnion("kind", [
    z.strictObject({ ...capture, kind: z.enum(["still", "window-still"]) }),
    z.strictObject({
      ...capture,
      kind: z.literal("recording"),
      durationMs: int(500, 60_000),
    }),
    z.strictObject({
      ...capture,
      kind: z.literal("frames"),
      fps: int(1, 60).default(24),
      durationMs: int(1, 60_000),
      width: int(320, 4096).default(2120),
      pace: z
        .discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("typing"), text: chatText.min(1) }),
          z.strictObject({
            kind: z.literal("activity-search"),
            text: searchText.min(1),
          }),
          z.strictObject({
            kind: z.literal("scroll"),
            region,
            from: fraction,
            to: fraction,
          }),
        ])
        .optional(),
    }),
  ]),
]);
const schema = z.strictObject({
  schemaVersion: z.literal(1),
  dataset: slug,
  anchor: z.iso.date().optional(),
  mapboxToken: z.literal("synthetic-invalid").optional(),
  overlay: z.record(z.string(), z.unknown()).optional(),
  viewport,
  steps: z.array(step).min(1).max(100),
});

export const DEFAULT_MODEL_LABEL = "Outbeat coach";

type Activity = ReturnType<typeof loadDataset>["activities"][number];

function terrainCount(activity: Activity) {
  const { stream } = activity;
  if (!stream) return 0;
  const fields = [
    "elapsedSec",
    "distanceMeters",
    "altitudeMeters",
    "heartRate",
  ] as const;
  const [elapsed, distance, altitude, heart] = fields.map((field) =>
    stream.columns.indexOf(field),
  );
  const points: TerrainPoint[] = [];
  for (const row of stream.rows) {
    const elapsedSec = row[elapsed];
    if (elapsedSec == null) return 0;
    points.push({
      elapsedSec,
      timestamp: storedTime(activity.startedAt + elapsedSec * 1000),
      distanceMeters: row[distance] ?? null,
      altitudeMeters: row[altitude] ?? null,
      heartRate: row[heart] ?? null,
    });
  }
  return analyzeTerrainSections(
    `demo-${activity.id}`,
    activity.sport,
    points,
    100,
  ).sections.length;
}

function historyWeeks(dataset: ReturnType<typeof loadDataset>) {
  const anchor = new Date(`${dataset.dataset.anchor}T12:00:00Z`);
  const monday = new Date(
    anchor.getTime() - ((anchor.getUTCDay() + 6) % 7) * 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  return Math.min(
    12,
    dataset.weeklyPlans.filter((plan) => plan.week < monday).length,
  );
}

export function loadScene(
  repositoryRoot: string,
  file: string,
  only?: string,
  overlayFiles: string[] = [],
) {
  const { overlay: _inline, ...scene } = parseFile(schema, file, file);
  const overlays = readOverlays([
    ...sceneOverlayInput(file, _inline),
    ...overlayFiles.map((path): OverlayInput => ({ file: path })),
  ]);
  const dataset = (() => {
    try {
      return loadDataset(repositoryRoot, scene.dataset, scene.anchor, overlays);
    } catch (error) {
      if (
        error instanceof FixtureError &&
        overlays.some((overlay) => overlay.shown === error.file)
      )
        throw error;
      const field =
        error instanceof FixtureError && error.file === "--anchor"
          ? "anchor"
          : "dataset";
      throw new FixtureError(file, field, (error as Error).message);
    }
  })();
  const names = new Set<string>();
  let activity: Activity | undefined;
  let frames = 0;
  let view = "trainer";
  let enlarged: string | undefined;
  let tab: z.infer<typeof planTab> | undefined;
  const weeksBefore = historyWeeks(dataset);
  const refuse = (index: number, field: string, message: string) => {
    throw new FixtureError(file, `steps[${index}].${field}`, message);
  };
  const requireState = (
    index: number,
    ok: boolean,
    field: string,
    message: string,
  ) => {
    if (!ok) refuse(index, field, message);
  };
  const steps = scene.steps.map((action, index) => {
    const path = `steps[${index}]`;
    if (action.type === "navigate") {
      view = action.view;
      tab =
        view === "training-plan"
          ? "current"
          : view === "progress"
            ? "progress"
            : undefined;
      if (action.view !== "activities") activity = undefined;
    }
    if (action.type === "plan-tab") {
      requireState(
        index,
        tab !== undefined,
        "tab",
        "needs a Plan view first (navigate to training-plan or progress)",
      );
      tab = action.tab;
    }
    if (action.type === "history-week") {
      requireState(
        index,
        tab === "history",
        "index",
        'needs plan-tab "history" first',
      );
      requireState(
        index,
        action.index <= weeksBefore,
        "index",
        `History has ${weeksBefore} week${weeksBefore === 1 ? "" : "s"}, fewer than ${action.index}`,
      );
    }
    if (action.type === "progress-period" || action.type === "readout")
      requireState(
        index,
        tab === "progress",
        action.type === "readout" ? "chart" : "period",
        'needs plan-tab "progress" or navigate "progress" first',
      );
    if (action.type === "health-period")
      requireState(
        index,
        view === "health" || view === "sleep",
        "period",
        'needs navigate "health" first',
      );
    if (action.type === "cell-mark" || action.type === "total-mark")
      requireState(
        index,
        tab === "current" || tab === "next" || tab === "history",
        "type",
        "needs a plan week with a points table (current, next or an open History week)",
      );
    if (action.type === "activity-search")
      requireState(
        index,
        view === "activities",
        "text",
        'needs navigate "activities" first',
      );
    if (
      action.type === "capture" &&
      action.kind === "frames" &&
      action.pace?.kind === "activity-search"
    )
      requireState(
        index,
        view === "activities",
        "pace",
        'needs navigate "activities" first',
      );
    if (action.type === "enlarge") enlarged = action.widget;
    if (action.type === "enlarge-close") enlarged = undefined;
    if (action.type === "map-control" || action.type === "map-state")
      requireState(
        index,
        enlarged === "route",
        action.type === "map-control" ? "control" : "expect",
        'needs enlarge "route" first',
      );
    if (action.type === "route-metric")
      requireState(
        index,
        enlarged === "route",
        "metric",
        'needs enlarge "route" first',
      );
    if (action.type === "activity") {
      activity = dataset.activities.find((item) => item.id === action.id);
      if (!activity)
        throw new FixtureError(file, `${path}.id`, "activity not in dataset");
    }
    if (
      action.type === "terrain" &&
      (!activity || action.section > terrainCount(activity))
    ) {
      throw new FixtureError(
        file,
        `${path}.section`,
        "section not present for the selected activity",
      );
    }
    if (action.type === "capture") {
      if (names.has(action.name))
        throw new FixtureError(file, `${path}.name`, "duplicate capture name");
      names.add(action.name);
      if (action.kind === "frames") {
        const count = Math.round((action.durationMs * action.fps) / 1000);
        if (!count || (frames += count) > 1200) {
          throw new FixtureError(
            file,
            `${path}.durationMs`,
            "requires at least one frame, and at most 1200 frames per scene",
          );
        }
      }
    }
    return action.type === "activity"
      ? { ...action, garminId: garminIdFor(action.id) }
      : action;
  });
  if (!names.size)
    throw new FixtureError(file, "steps", "at least one capture required");
  if (only !== undefined && !names.has(only))
    throw new FixtureError(file, "--only", "capture not found");
  return {
    ...scene,
    steps,
    anchor: dataset.dataset.anchor,
    overlays: overlayRecords(overlays),
    timeZone: dataset.dataset.timeZone,
    modelLabel: dataset.dataset.model.label ?? DEFAULT_MODEL_LABEL,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const args = process.argv.slice(2);
    const overlayFiles: string[] = [];
    const positional: string[] = [];
    for (let index = 0; index < args.length; index += 1)
      if (args[index] === "--overlay") {
        const value = args[(index += 1)];
        if (!value || value.startsWith("--"))
          throw new Error("Missing --overlay <file>.");
        overlayFiles.push(value);
      } else positional.push(args[index]!);
    const [file, only] = positional;
    if (!file) throw new Error("Scene path required");
    console.log(
      JSON.stringify(loadScene(process.cwd(), file, only, overlayFiles)),
    );
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
