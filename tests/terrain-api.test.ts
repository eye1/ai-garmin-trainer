import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { testTempDirectory } from "./temp-directory";
let openedDatabase: Database.Database | undefined;
import {
  TERRAIN_TUNING_DEFAULTS,
  TERRAIN_TUNING_RANGES,
} from "../src/lib/analytics/terrain-tuning";
import { GET as getTuning, PUT } from "../src/app/api/terrain-tuning/route";

const putTuning = (body: unknown) =>
  PUT(
    new Request("http://localhost/api/terrain-tuning", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  );

afterEach(async () => {
  if (openedDatabase?.open) openedDatabase.close();
  openedDatabase = undefined;
  await putTuning({ reset: true });
  vi.unstubAllEnvs();
});

it("exposes the defaults and strictly rejects invalid writes without touching current tuning", async () => {
  expect(await getTuning().json()).toEqual({
    current: TERRAIN_TUNING_DEFAULTS,
    defaults: TERRAIN_TUNING_DEFAULTS,
    ranges: TERRAIN_TUNING_RANGES,
  });
  const valid = { minimumSectionMeters: 100, gradeChangeSplitPct: 1.5 };
  expect(await (await putTuning(valid)).json()).toEqual(valid);
  for (const body of [
    { ...valid, minimumSectionMeters: 50 },
    { ...valid, minimumSectionMeters: 1050 },
    { ...valid, minimumSectionMeters: 110 },
    { ...valid, minimumSectionMeters: "100" },
    { ...valid, gradeChangeSplitPct: 0.5 },
    { ...valid, gradeChangeSplitPct: 10.5 },
    { ...valid, gradeChangeSplitPct: 1.1 },
    { minimumSectionMeters: 100 },
    { ...valid, reset: true },
    { reset: false },
    { reset: true, extra: 1 },
    null,
    [],
  ]) {
    expect((await putTuning(body)).status).toBe(400);
  }
  expect(
    (
      await PUT(
        new Request("http://localhost/api/terrain-tuning", {
          method: "PUT",
          body: "{",
        }),
      )
    ).status,
  ).toBe(400);
  expect((await getTuning().json()).current).toEqual(valid);
  vi.resetModules();
  const otherRouteBundle = await import("../src/app/api/terrain-tuning/route");
  expect((await otherRouteBundle.GET().json()).current).toEqual(valid);
  expect(await (await putTuning({ reset: true })).json()).toEqual(
    TERRAIN_TUNING_DEFAULTS,
  );
});

it("projects equal canonical values through normalized storage, API and production tool, and recomputes on changes", async () => {
  vi.stubEnv(
    "DATABASE_PATH",
    join(testTempDirectory("terrain-api-"), "test.sqlite"),
  );
  vi.resetModules();
  const { getDatabase } = await import("../src/lib/db/connection");
  const db = getDatabase();
  openedDatabase = db;
  db.prepare(
    "insert into activity (id,garmin_id,sport,started_at,duration_sec,distance_meters) values ('synthetic','synthetic','walking',1,1000,1000)",
  ).run();
  const insert = db.prepare(
    "insert into activity_stream_point (garmin_id,elapsed_sec,timestamp,distance_meters,altitude_meters,heart_rate) values ('synthetic',?,?,?,?,?)",
  );
  for (let i = 0; i <= 100; i++)
    insert.run(
      i,
      new Date(Date.UTC(2026, 0, 1) + i * 10000).toISOString(),
      i * 10,
      i,
      120,
    );
  const { analyzeActivityTerrain } =
    await import("../src/lib/local-data/composition");
  const { GET } =
    await import("../src/app/api/activities/[garminId]/dashboard/route");
  const { GET: terrainRead } =
    await import("../src/app/api/activities/[garminId]/terrain/route");
  const readDashboard = () =>
    GET(new Request("http://localhost/api/activities/synthetic/dashboard"), {
      params: { garminId: "synthetic" },
    });
  const readTerrain = (garminId = "synthetic") =>
    terrainRead(
      new Request("http://localhost/api/activities/synthetic/terrain"),
      {
        params: Promise.resolve({ garminId }),
      },
    );
  const response = await readDashboard();
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.terrainSections).toEqual(analyzeActivityTerrain("synthetic"));
  const { executeTrainerTool } = await import("../src/lib/ai/tool-composition");
  const { TrainerToolExecutionContext } =
    await import("../src/lib/ai/tool-execution-context");
  const context = new TrainerToolExecutionContext();
  const runTerrainTool = () =>
    executeTrainerTool({
      toolName: "analyzeActivityTerrain",
      input: { garminId: "synthetic", maxRows: 20 },
      index: 1,
      context,
    });
  const result = (await runTerrainTool()).result as {
    rows: unknown[];
    analysis: Record<string, unknown>;
  };
  expect(result.rows).toEqual(body.terrainSections.sections);
  expect({ ...result.analysis, sections: result.rows }).toEqual(
    body.terrainSections,
  );
  expect(JSON.stringify(result)).not.toMatch(
    /"lat"|"lon"|sessionJson|raw_payload|DATABASE_PATH/,
  );
  db.prepare(
    "update activity_stream_point set altitude_meters = altitude_meters*2",
  ).run();
  expect(analyzeActivityTerrain("synthetic").ascentMeters).toBe(200);
  expect(analyzeActivityTerrain("missing").reason).toBe("unknown_activity");
  expect((await readTerrain("missing")).status).toBe(404);
  expect((await readTerrain("invalid/id")).status).toBe(400);

  db.prepare(
    "update activity_stream_point set altitude_meters = case when elapsed_sec <= 50 then elapsed_sec * 0.5 else 25 + (elapsed_sec - 50) * 1.5 end",
  ).run();
  expect((await (await readTerrain()).json()).sectionCount).toBe(2);
  const tuning = { minimumSectionMeters: 600, gradeChangeSplitPct: 2 };
  expect(await (await putTuning(tuning)).json()).toEqual(tuning);
  const changed = await (await readTerrain()).json();
  expect(changed).toMatchObject({ parameters: tuning, sectionCount: 1 });
  expect((await (await readDashboard()).json()).terrainSections).toEqual(
    changed,
  );
  expect((await runTerrainTool()).result).toMatchObject({
    rows: changed.sections,
    analysis: { parameters: tuning },
  });
  await putTuning({ reset: true });
  expect(await (await readTerrain()).json()).toMatchObject({
    parameters: TERRAIN_TUNING_DEFAULTS,
    sectionCount: 2,
  });
  expect((await runTerrainTool()).result).toMatchObject({
    analysis: { parameters: TERRAIN_TUNING_DEFAULTS, sectionCount: 2 },
  });
  context.dispose();
  db.close();
});
