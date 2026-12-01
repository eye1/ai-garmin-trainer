import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { beforeAll, describe, expect, it } from "vitest";
import { build } from "../scripts/demo/build";
import { loadDataset } from "../scripts/demo/load";
import { migrateDatabase } from "../src/lib/db/migrations";
import {
  buildFixtures,
  checkFixturesAwayFromHome,
  listCandidates,
  selectionSchema,
  writeFixtures,
} from "../scripts/demo/real_import";
import { loadHome, type Home } from "../scripts/demo/real_home";
import {
  assertSourceUnchanged,
  backupSource,
} from "../scripts/demo/real_source";

const repository = resolve(import.meta.dirname, "..");
// Fabricated place and a fabricated "home" 1 km from it: no real location.
const HOME: Home = { lat: 47.0, lon: 8.0, radiusMeters: 1000 };
const DAY = 86_400_000;
const T0 = Date.parse("2026-03-10T00:00:00Z");

function scratch() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "demo-real-test-")));
  chmodSync(root, 0o700);
  return root;
}

/** A straight fabricated route from `start`, moving north by `step` degrees. */
function route(startLat: number, startLon: number, points = 40, step = 0.001) {
  return Array.from({ length: points }, (_, index) => ({
    lat: startLat + index * step,
    lon: startLon,
  }));
}

type Fake = {
  id: string;
  sport?: string;
  day: number;
  points?: { lat: number; lon: number }[];
  extra?: boolean;
};

const FAKES: Fake[] = [
  { id: "REAL-ID-FAR", day: 0, points: route(46.5, 8.5), extra: true },
  { id: "REAL-ID-HOME-START", day: 1, points: route(47.0, 8.0) },
  {
    id: "REAL-ID-HOME-END",
    day: 2,
    points: route(46.97, 8.0, 40, 0.001).concat([{ lat: 47.0, lon: 8.0 }]),
  },
  // Passes within the radius mid-route, but starts and ends far away.
  {
    id: "REAL-ID-PASS",
    day: 3,
    points: [
      { lat: 46.9, lon: 8.0 },
      { lat: 47.0005, lon: 8.0 },
      { lat: 47.1, lon: 8.0 },
    ],
  },
  { id: "REAL-ID-INDOOR", sport: "strength_training", day: 4 },
];

function fabricate(path: string) {
  const db = new Database(path);
  migrateDatabase(db);
  const activity = db.prepare(
    "insert into activity (id, garmin_id, name, sport, started_at, duration_sec, distance_meters, avg_heart_rate, max_heart_rate, training_effect_label) values (?,?,?,?,?,?,?,?,?,?)",
  );
  const point = db.prepare(
    "insert into activity_stream_point (garmin_id, elapsed_sec, timestamp, distance_meters, heart_rate, speed_mps, altitude_meters, lat, lon) values (?,?,?,?,?,?,?,?,?)",
  );
  for (const fake of FAKES) {
    activity.run(
      `garmin-${fake.id}`,
      fake.id,
      `Real name for ${fake.id} near Home Street 12`,
      fake.sport ?? "hiking",
      T0 + fake.day * DAY + 8 * 3_600_000,
      3600,
      5000,
      0, // zero means missing
      150,
      fake.day === 0 ? "AEROBIC_BASE" : "Real free text label",
    );
    (fake.points ?? []).forEach((p, index) =>
      point.run(
        fake.id,
        index * 10,
        "2026-03-10 08:00:00",
        index * 25,
        index % 7 === 0 ? 0 : 120 + (index % 9),
        1.5,
        900 + index,
        p.lat,
        p.lon,
      ),
    );
  }
  // Private columns that must never reach a fixture.
  db.prepare(
    "insert into activity_lap (garmin_id, lap_number, start_time, duration_sec, distance_meters) values (?,?,?,?,?)",
  ).run("REAL-ID-FAR", 1, "2026-03-10T08:00:00.000Z", 1800, 2500);
  db.prepare(
    "insert into activity_hr_zone_time (garmin_id, zone, fetched_at, source, status, seconds, source_lower_bpm, source_total_seconds) values (?,?,?,?,?,?,?,?)",
  ).run(
    "REAL-ID-FAR",
    2,
    T0,
    "garmin_official_fit",
    "available",
    900,
    110,
    900,
  );
  db.prepare(
    "insert into garmin_raw_payload (id, source_tool, subject_type, subject_id, fetched_at, content_type, payload_json, sha256, redaction_version) values ('raw1','tool','activity','REAL-ID-FAR',?,'application/json','{\"owner\":\"Jane Real\"}','abc',1)",
  ).run(T0);
  for (let day = 0; day < 3; day += 1) {
    const date = new Date(T0 + day * DAY).toISOString().slice(0, 10);
    db.prepare(
      "insert into daily_health (date, sleep_minutes, resting_heart_rate, steps, availability) values (?,?,?,?,?)",
    ).run(date, 420 + day, 55, 9000, "complete");
  }
  db.close();
}

function writeHome(root: string, home: Home = HOME) {
  const folder = join(root, "private");
  mkdirSync(folder, { mode: 0o700 });
  const path = join(folder, "home.json");
  writeFileSync(path, JSON.stringify(home), { mode: 0o600 });
  return path;
}

describe("real-data import helper (fabricated database)", () => {
  let source: string;
  let temp: string;
  let before: Awaited<ReturnType<typeof backupSource>>["original"];
  let backup: Awaited<ReturnType<typeof backupSource>>;

  beforeAll(async () => {
    temp = scratch();
    source = join(temp, "source.sqlite");
    fabricate(source);
    backup = await backupSource(source, scratch());
    before = backup.original;
  });

  const ref = (id: string) => {
    const list = listCandidates(backup.db, HOME);
    return list.candidates.find((c) => c.startedAt === startOf(id))!.ref;
  };
  const startOf = (id: string) =>
    T0 + FAKES.find((f) => f.id === id)!.day * DAY + 8 * 3_600_000;

  it("backs up read-only and leaves the original identical", async () => {
    expect(backup.original).toEqual(before);
    await assertSourceUnchanged(source, before);
    expect(statSync(backup.path).mode & 0o777).toBe(0o600);
    expect(() => backup.db.prepare("delete from activity").run()).toThrow(
      /readonly/i,
    );
  });

  it("detects a changed original", async () => {
    const copy = join(scratch(), "other.sqlite");
    fabricate(copy);
    const copyBackup = await backupSource(copy, scratch());
    copyBackup.db.close();
    const print = copyBackup.original;
    const db = new Database(copy);
    db.prepare("update activity set name = 'x'").run();
    db.close();
    await expect(assertSourceUnchanged(copy, print)).rejects.toThrow(
      /changed during the import/,
    );
  });

  it("refuses a missing source and an out-of-date schema", async () => {
    await expect(
      backupSource(join(temp, "absent.sqlite"), scratch()),
    ).rejects.toThrow(/does not exist/);
    const old = join(scratch(), "old.sqlite");
    fabricate(old);
    const db = new Database(old);
    db.prepare(
      "update app_metadata set value = '3' where key = 'schema_version'",
    ).run();
    db.close();
    await expect(backupSource(old, scratch())).rejects.toThrow(
      /current schema only/,
    );
  });

  it("excludes activities that start or end near home and flags pass-through", () => {
    const list = listCandidates(backup.db, HOME);
    expect(list.excludedNearHome).toBe(2);
    const sports = list.candidates.map((c) => [c.sport, c.passesNearHome]);
    expect(list.candidates).toHaveLength(3);
    expect(sports).toContainEqual(["strength_training", false]);
    expect(list.candidates.filter((c) => c.passesNearHome)).toHaveLength(1);
    // Private ids, names and the home itself never appear in the list.
    const text = JSON.stringify(list);
    expect(text).not.toMatch(/REAL-ID|Home Street|radius/i);
    // No candidate sits within the home radius, even by its rounded start area.
    expect(text).not.toContain("47.0,");
    expect(list.candidates.find((c) => c.hasRoute)!.startArea).toMatch(
      /^\d+\.\d, \d+\.\d$/,
    );
  });

  it("refuses to import an activity that starts or ends at home", () => {
    const real = new Database(backup.path, { readonly: true });
    try {
      // Same derivation as the importer: the handle is a hash of the id.
      const sha = (id: string) =>
        createHash("sha256").update(`ref:${id}`).digest("hex").slice(0, 10);
      const selection = selectionSchema.parse({
        dataset: "real-test",
        activities: [{ ref: sha("REAL-ID-HOME-START"), name: "Morning walk" }],
      });
      expect(() => buildFixtures(real, HOME, selection)).toThrow(
        /inside the home radius/,
      );
    } finally {
      real.close();
    }
  });

  describe("approved selection", () => {
    let files: ReturnType<typeof buildFixtures>;
    beforeAll(() => {
      files = buildFixtures(
        backup.db,
        HOME,
        selectionSchema.parse({
          dataset: "real-test",
          activities: [
            { ref: ref("REAL-ID-FAR"), name: "Ridge loop" },
            { ref: ref("REAL-ID-PASS"), name: "Valley walk" },
            { ref: ref("REAL-ID-INDOOR"), name: "Strength session" },
          ],
        }),
        { streamCap: 12 },
      );
    });

    it("renames neutrally, remaps ids and thins streams to the cap", () => {
      expect([...files.files.keys()].sort()).toEqual([
        "activities/ridge-loop.json",
        "activities/strength-session.json",
        "activities/valley-walk.json",
        "health/d-02.json",
        "health/d-03.json",
        "health/d-04.json",
        "streams/ridge-loop.json",
        "streams/valley-walk.json",
      ]);
      const stream = files.files.get("streams/ridge-loop.json") as {
        rows: unknown[][];
      };
      expect(stream.rows).toHaveLength(12);
      expect(files.summary.passThrough).toEqual(["valley-walk"]);
      expect(files.summary.excludedNearHome).toBe(2);
      expect(files.summary.activities.map((a) => a.name)).toEqual([
        "Ridge loop",
        "Valley walk",
        "Strength session",
      ]);
    });

    it("carries no identifier, raw payload, free text or calendar date", () => {
      const text = JSON.stringify([...files.files.values()]);
      expect(text).not.toMatch(
        /REAL-ID|Jane|Real name|Real free text|Home Street|owner|payload|garmin|2026-03/i,
      );
    });

    it("keeps Garmin-style codes and drops free-text labels", () => {
      const label = (id: string) =>
        (
          files.files.get(`activities/${id}.json`) as {
            trainingEffectLabel?: string;
          }
        ).trainingEffectLabel;
      expect(label("ridge-loop")).toBe("AEROBIC_BASE");
      expect(label("valley-walk")).toBeUndefined();
    });

    it("omits zero heart rates and keeps the real values it maps", () => {
      const activity = files.files.get("activities/ridge-loop.json") as {
        avgHeartRate?: number;
        maxHeartRate?: number;
      };
      expect(activity.avgHeartRate).toBeUndefined();
      expect(activity.maxHeartRate).toBe(150);
      const stream = files.files.get("streams/ridge-loop.json") as {
        columns: string[];
        rows: (number | null)[][];
      };
      const hr = stream.columns.indexOf("heartRate");
      expect(stream.rows.every((row) => row[hr] !== 0)).toBe(true);
    });

    it("writes files the T0405 loader and builder accept, and the home check passes", () => {
      const root = scratch();
      const dataset = join(root, "demo-fixtures/datasets/real-test");
      mkdirSync(dataset, { recursive: true });
      // The fabricated dataset has none of the committed script's activities.
      mkdirSync(join(root, "demo-fixtures/chat"), { recursive: true });
      writeFileSync(
        join(root, "demo-fixtures/chat/outbeat-demo.json"),
        JSON.stringify({
          schemaVersion: 1,
          name: "outbeat-demo",
          turns: [
            {
              id: "hello",
              match: { contains: "hello" },
              steps: [{ text: "Hello from the scripted demo." }],
            },
          ],
        }),
      );
      writeFileSync(
        join(dataset, "dataset.json"),
        JSON.stringify({
          schemaVersion: 1,
          name: "real-test",
          description: "Fabricated import test",
          dates: "relative",
          timeZone: "UTC",
          model: { modelId: "outbeat-demo-script" },
          chatScript: "outbeat-demo",
          requires: ["profile", "activities", "routes", "health"],
        }),
      );
      writeFileSync(
        join(dataset, "profile.json"),
        JSON.stringify({
          schemaVersion: 1,
          goals: [],
          sports: [],
          constraints: [],
          preferences: {},
          updatedAt: { dayOffset: 0 },
        }),
      );
      writeFixtures(dataset, files.files);
      expect(() => writeFixtures(dataset, files.files)).toThrow(
        /already exists/,
      );
      const loaded = loadDataset(root, "real-test", "2026-11-30");
      expect(loaded.activities).toHaveLength(3);
      expect(loaded.healthDays).toHaveLength(3);
      const built = build({
        repositoryRoot: root,
        dataset: "real-test",
        scratch: scratch(),
        anchor: "2026-11-30",
      });
      expect(built.coverage).toMatchObject({ activities: 3, routes: 2 });
      expect(checkFixturesAwayFromHome(dataset, HOME)).toEqual({
        routes: 2,
        excluded: 0,
        passThrough: 1,
      });
      // The same files fail the check against a home that sits on a route start.
      expect(
        checkFixturesAwayFromHome(dataset, {
          lat: 46.5,
          lon: 8.5,
          radiusMeters: 1000,
        }).excluded,
      ).toBe(1);
      expect(existsSync(join(dataset, "streams"))).toBe(true);
      expect(readdirSync(join(dataset, "streams"))).toHaveLength(2);
    });
  });
});

describe("private home file", () => {
  it("blocks the import when the file is missing", () => {
    expect(() => loadHome(join(scratch(), "none.json"), repository)).toThrow(
      /Home file missing/,
    );
  });

  it("requires an absolute path, owner-only mode and a location outside the repository", () => {
    expect(() => loadHome("home.json", repository)).toThrow(/absolute/);
    const path = writeHome(scratch());
    chmodSync(path, 0o644);
    expect(() => loadHome(path, repository)).toThrow(/owner-only/);
    chmodSync(path, 0o600);
    expect(loadHome(path, repository)).toEqual(HOME);
    const root = scratch();
    const inside = writeHome(root);
    expect(() => loadHome(inside, root)).toThrow(/outside the repository/);
  });

  it("rejects an invalid shape without echoing the content", () => {
    const root = scratch();
    const path = writeHome(root, { lat: 99, lon: 8, radiusMeters: 5 });
    try {
      loadHome(path, repository);
      throw new Error("expected a refusal");
    } catch (error) {
      expect((error as Error).message).toMatch(/radius of 200 to 50000/);
      expect((error as Error).message).not.toMatch(/99/);
    }
    expect(readFileSync(path, "utf8")).toContain("99");
  });
});

describe("committed sanitized real-data dataset", () => {
  const folder = join(repository, "demo-fixtures/datasets/outbeat-real-demo");

  it("builds and verifies with the approved shape", () => {
    const built = build({
      repositoryRoot: repository,
      dataset: "outbeat-real-demo",
      scratch: scratch(),
      anchor: "2026-11-30",
    });
    // 36 imported activities plus 31 generated outings (generated.json).
    expect(built.coverage).toMatchObject({
      activities: 67,
      routes: 34,
      snowRuns: 67,
      health: 120,
      sleep: 120,
    });
  });

  it("keeps every stream within the cap and carries no absolute date", () => {
    const loaded = loadDataset(repository, "outbeat-real-demo", "2026-11-30");
    expect(loaded.activities).toHaveLength(67);
    expect(
      loaded.activities.filter((activity) => !activity.id.startsWith("gen-")),
    ).toHaveLength(36);
    for (const activity of loaded.activities)
      expect(activity.stream?.rows.length ?? 0).toBeLessThanOrEqual(1500);
    for (const part of ["activities", "streams", "health"])
      for (const file of readdirSync(join(folder, part)))
        expect(readFileSync(join(folder, part, file), "utf8")).not.toMatch(
          /20\d\d-\d\d-\d\d/,
        );
  });

  it("holds only neutral slug ids, names and Garmin-style codes", () => {
    for (const file of readdirSync(join(folder, "activities"))) {
      const activity = JSON.parse(
        readFileSync(join(folder, "activities", file), "utf8"),
      ) as { id: string; name: string; trainingEffectLabel?: string };
      expect(activity.id).toMatch(/^[a-z0-9-]+$/);
      expect(activity.name).toMatch(/^[A-Z][A-Za-z ]+$/);
      if (activity.trainingEffectLabel)
        expect(activity.trainingEffectLabel).toMatch(/^[A-Z][A-Z0-9_]*$/);
    }
  });
});
