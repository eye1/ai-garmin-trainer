import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadScene } from "../scripts/demo/scene";

const repo = resolve(import.meta.dirname, "..");
const still = { type: "capture", name: "shot", kind: "still" };
const scene = {
  schemaVersion: 1,
  dataset: "outbeat-demo",
  viewport: "wide",
  steps: [still],
};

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

  it.each(["missing", ""])(
    "refuses an unknown capture selection (%s)",
    (only) => {
      expect(() => check(scene, only)).toThrow(/unit-scene\.json.*--only/);
    },
  );
});
