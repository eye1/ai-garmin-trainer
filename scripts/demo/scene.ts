import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  analyzeTerrainSections,
  type TerrainPoint,
} from "../../src/lib/analytics/terrain-sections";
import { storedTime } from "./insert";
import { FixtureError, loadDataset, parseFile } from "./load";
import { slug } from "./schema";

const int = (min: number, max: number) => z.number().int().min(min).max(max);
const fraction = z.number().min(0).max(1);
const region = z.enum(["chat", "activity", "plan", "health"]);
const chatText = z.string().max(512);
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
    type: z.literal("table"),
    table,
    axis: z.enum(["row", "column"]),
    index: int(1, 100),
  }),
  z.strictObject({ type: z.literal("scroll"), region, position: fraction }),
  z.strictObject({ type: z.literal("chat-text"), text: chatText }),
  z.strictObject({ type: z.literal("chat-submit") }),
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
  viewport,
  steps: z.array(step).min(1).max(100),
});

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

export function loadScene(repositoryRoot: string, file: string, only?: string) {
  const scene = parseFile(schema, file, file);
  const dataset = (() => {
    try {
      return loadDataset(repositoryRoot, scene.dataset, scene.anchor);
    } catch (error) {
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
  for (const [index, action] of scene.steps.entries()) {
    const path = `steps[${index}]`;
    if (action.type === "navigate" && action.view !== "activities")
      activity = undefined;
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
    if (action.type !== "capture") continue;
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
    if (
      (only === undefined || action.name === only) &&
      (action.kind === "window-still" || action.kind === "recording")
    ) {
      throw new FixtureError(
        file,
        `${path}.kind`,
        "native window capture is not available",
      );
    }
  }
  if (!names.size)
    throw new FixtureError(file, "steps", "at least one capture required");
  if (only !== undefined && !names.has(only))
    throw new FixtureError(file, "--only", "capture not found");
  return { ...scene, anchor: dataset.dataset.anchor };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const [file, only] = process.argv.slice(2);
    if (!file) throw new Error("Scene path required");
    console.log(JSON.stringify(loadScene(process.cwd(), file, only)));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
