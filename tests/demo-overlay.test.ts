import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { build } from "../scripts/demo/build";
import { FixtureError, loadDataset } from "../scripts/demo/load";
import { readOverlays } from "../scripts/demo/overlay";
import { loadScene } from "../scripts/demo/scene";

const repository = resolve(import.meta.dirname, "..");
const ANCHOR = "2026-11-30";

function directory(prefix: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  chmodSync(root, 0o700);
  return root;
}

/** Writes an overlay file and returns its path. */
function overlay(value: unknown, name = "mock.json") {
  const path = join(directory("demo-overlay-"), name);
  writeFileSync(
    path,
    typeof value === "string" ? value : JSON.stringify(value),
  );
  return path;
}

const base = { schemaVersion: 1 };

function load(value: unknown, dataset = "outbeat-demo") {
  const file = overlay(value);
  return loadDataset(repository, dataset, ANCHOR, readOverlays([{ file }]));
}

function refusal(action: () => unknown): FixtureError {
  try {
    action();
  } catch (error) {
    if (error instanceof FixtureError) return error;
    throw error;
  }
  throw new Error("expected a fixture refusal");
}

function built(
  overlays: string[],
  dataset = "outbeat-demo",
  sceneFile?: string,
) {
  return build({
    repositoryRoot: repository,
    dataset,
    scratch: directory("demo-overlay-build-"),
    anchor: ANCHOR,
    overlays,
    sceneFile,
  });
}

const synthetic = {
  ...base,
  base: null,
  dataset: {
    requires: ["profile", "activities", "health", "sleep", "conversations"],
  },
  profile: { goals: ["Stay consistent"], sports: ["walking"] },
  generate: {
    activities: [
      {
        seed: 7,
        from: -27,
        to: 0,
        perWeek: 3,
        sports: [
          {
            sport: "walking",
            durationMin: [30, 60],
            distanceKm: [2, 5],
            avgHeartRate: [95, 115],
          },
        ],
      },
    ],
    health: [{ seed: 3, from: -13, to: 0 }],
  },
  conversations: {
    hello: {
      title: "Hello",
      createdAt: { dayOffset: -1 },
      messages: [
        { id: "m1", role: "user", content: "Hi", at: { dayOffset: -1 } },
        {
          id: "m2",
          role: "assistant",
          content: "Hello",
          at: { dayOffset: -1, time: "12:01" },
        },
      ],
    },
  },
  chat: {
    turns: [
      {
        id: "table",
        match: { contains: "table" },
        steps: [{ text: "| A | B |\n| --- | --- |\n| 1 | 2 |" }],
      },
    ],
  },
};

describe("overlay merge", () => {
  it("adds a complete item, merges a patch into an existing one and removes another", () => {
    const loaded = load({
      ...base,
      activities: {
        "extra-walk": {
          name: "Extra walk",
          sport: "walking",
          startedAt: { dayOffset: -2, time: "07:00" },
          durationSec: 1800,
        },
        "tempo-run": { name: "Renamed run" },
        "easy-spin": null,
      },
    });
    const ids = loaded.activities.map((activity) => activity.id);
    expect(ids).toContain("extra-walk");
    expect(ids).not.toContain("easy-spin");
    const patched = loaded.activities.find((a) => a.id === "tempo-run")!;
    expect(patched.name).toBe("Renamed run");
    // Untouched fields, including the stream, survive a shallow merge.
    expect(patched.sport).toBe("running");
    expect(patched.stream).not.toBeNull();
  });

  it("removes an activity together with its stream", () => {
    const loaded = load({ ...base, activities: { "tempo-run": null } });
    expect(loaded.activities.some((a) => a.id === "tempo-run")).toBe(false);
  });

  it("adds a health day by offset or ISO date and patches an existing day", () => {
    const loaded = load({
      ...base,
      health: {
        "-40": { availability: "complete", sleepMinutes: 450 },
        "2026-11-29": { sleepScore: 91 },
      },
    });
    expect(loaded.healthDays.some((d) => d.day === "2026-10-21")).toBe(true);
    const patched = loaded.healthDays.find((d) => d.day === "2026-11-29")!;
    expect(patched.sleepScore).toBe(91);
    expect(patched.restingHeartRate).toBeDefined();
  });

  it("starts from an empty base with only what the overlay supplies", () => {
    const loaded = load(synthetic);
    expect(loaded.emptyBase).toBe(true);
    expect(loaded.conversations.map((c) => c.id)).toEqual(["hello"]);
    expect(loaded.activities.length).toBeGreaterThan(5);
    expect(loaded.healthDays).toHaveLength(14);
    expect(loaded.dataset.dates).toBe("relative");
  });

  it("builds a verified database from an empty base", () => {
    const result = built([overlay(synthetic)]);
    const db = new Database(result.database, { readonly: true });
    try {
      expect(
        (db.prepare("select count(*) n from activity").get() as { n: number })
          .n,
      ).toBeGreaterThan(5);
      expect(
        (
          db
            .prepare(
              "select count(*) n from daily_health where sleep_minutes is not null",
            )
            .get() as { n: number }
        ).n,
      ).toBe(14);
    } finally {
      db.close();
    }
    expect(result.coverage).toMatchObject({ health: 14, conversations: 1 });
  });

  it("applies several overlays in order, the later one winning", () => {
    const first = overlay(
      { ...base, activities: { "tempo-run": { name: "One" } } },
      "a.json",
    );
    const second = overlay(
      { ...base, activities: { "tempo-run": { name: "Two" } } },
      "b.json",
    );
    const loaded = loadDataset(
      repository,
      "outbeat-demo",
      ANCHOR,
      readOverlays([{ file: first }, { file: second }]),
    );
    expect(loaded.activities.find((a) => a.id === "tempo-run")!.name).toBe(
      "Two",
    );
  });
});

describe("overlay generators", () => {
  const activities = (seed: number) =>
    load({
      ...base,
      generate: {
        activities: [
          {
            seed,
            from: -20,
            to: -1,
            weekdays: [0, 2, 5],
            sports: [
              { sport: "walking", weight: 3, durationMin: [30, 50] },
              { sport: "hiking", durationMin: [90, 150], distanceKm: [8, 14] },
            ],
          },
        ],
      },
    }).activities.filter((a) => a.id.startsWith("gen-"));

  it("is deterministic for a seed and different for another", () => {
    const strip = (items: { id: string; startedAt: number; sport: string }[]) =>
      items.map(({ id, startedAt, sport }) => [id, startedAt, sport]);
    expect(strip(activities(5))).toEqual(strip(activities(5)));
    expect(strip(activities(5))).not.toEqual(strip(activities(6)));
  });

  it("gives distinct generated ids that never collide with fixture ids", () => {
    const loaded = load({
      ...base,
      generate: {
        activities: [
          {
            seed: 1,
            from: -10,
            to: -1,
            perWeek: 7,
            sports: [{ sport: "walking", durationMin: [20, 30] }],
          },
          {
            seed: 2,
            from: -10,
            to: -1,
            perWeek: 7,
            sports: [{ sport: "walking", durationMin: [20, 30] }],
          },
        ],
      },
    });
    const ids = loaded.activities.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => id.startsWith("gen-")).length).toBe(20);
  });

  it("lets an authored item win over a generated one with the same day", () => {
    const loaded = load({
      ...base,
      health: { "-3": { sleepMinutes: 111 } },
      generate: { health: [{ seed: 4, from: -5, to: -1 }] },
    });
    expect(
      loaded.healthDays.find((d) => d.day === "2026-11-27")!.sleepMinutes,
    ).toBe(111);
  });

  it("generates plausible health days with a sleep night", () => {
    const loaded = load(synthetic);
    for (const day of loaded.healthDays) {
      expect(day.sleepMinutes).toBeGreaterThan(300);
      expect(
        (day.sleepDeepMinutes ?? 0) +
          (day.sleepLightMinutes ?? 0) +
          (day.sleepRemMinutes ?? 0),
      ).toBe(day.sleepMinutes);
    }
  });

  it("expands a weekly series like a committed weekly-series file", () => {
    const loaded = load({
      ...base,
      generate: {
        weekly: {
          schemaVersion: 1,
          weeks: { from: -80, to: -70 },
          seed: 1,
          achievement: [0.8],
          spread: 0.1,
          kpis: [
            {
              id: "walks",
              conceptId: "walks",
              label: "Walks",
              unit: "sessions",
              trackKey: "sessions",
              meaning: "Walks",
              target: 3,
              availablePoints: 10,
            },
          ],
          themes: ["Base"],
          plan: { title: "Plan {week}", body: "Walk. {theme}" },
          review: { title: "Review {week}", body: "{percent} percent." },
        },
      },
    });
    expect(loaded.weeklyPlans.length).toBeGreaterThanOrEqual(11);
  });
});

describe("overlay refusals name the overlay file and field", () => {
  const cases: [string, unknown, string, RegExp][] = [
    [
      "an unknown top-level key",
      { ...base, activites: {} },
      "",
      /unknown key "activites"/,
    ],
    [
      "a denylisted key in an added item",
      {
        ...base,
        activities: { x: { name: "x", sport: "walking", deviceId: "1" } },
      },
      "activities.x.deviceId",
      /denylist/,
    ],
    [
      "a denylisted key in generated-section data",
      { ...base, profile: { preferences: { accessToken: "a" } } },
      "profile.preferences.accessToken",
      /denylist/,
    ],
    [
      "an incomplete new item",
      { ...base, activities: { "new-one": { name: "No sport or time" } } },
      "activities.new-one.sport",
      /./,
    ],
    [
      "removing a missing id",
      { ...base, activities: { missing: null } },
      "activities.missing",
      /cannot remove/,
    ],
    [
      "a bad item key",
      { ...base, activities: { "Bad Key": { name: "x" } } },
      "activities.Bad Key",
      /slug/,
    ],
    [
      "an empty base without requires",
      { ...base, base: null, profile: { goals: [] } },
      "dataset.requires",
      /must declare/,
    ],
    [
      "a requirement the overlay does not satisfy",
      {
        ...base,
        base: null,
        dataset: { requires: ["sleep"] },
        profile: {},
        chat: {
          turns: [
            { id: "t", match: { contains: "x" }, steps: [{ text: "y" }] },
          ],
        },
      },
      "dataset.requires",
      /"sleep" is required/,
    ],
    [
      "a stream over the point cap",
      {
        ...base,
        activities: { "tempo-run": { name: "x" } },
        streams: {
          "tempo-run": {
            columns: ["elapsedSec"],
            rows: Array.from({ length: 1501 }, (_, i) => [i]),
          },
        },
      },
      "streams.tempo-run.rows",
      /exceed the cap/,
    ],
    [
      "a stream for an activity that does not exist",
      { ...base, streams: { ghost: { columns: ["elapsedSec"], rows: [[0]] } } },
      "streams.ghost.activity",
      /dangling/,
    ],
    [
      "an offset on an absolute-looking key",
      { ...base, health: { yesterday: { sleepMinutes: 1 } } },
      "health.yesterday",
      /offset such as -3/,
    ],
    [
      "a generator range that is too long",
      {
        ...base,
        generate: {
          activities: [
            {
              seed: 1,
              from: -900,
              to: 0,
              perWeek: 1,
              sports: [{ sport: "walking", durationMin: [1, 2] }],
            },
          ],
        },
      },
      "generate.activities[0].to",
      /at most 400/,
    ],
    [
      "a generator with both perWeek and weekdays",
      {
        ...base,
        generate: {
          activities: [
            {
              seed: 1,
              from: -9,
              to: 0,
              perWeek: 2,
              weekdays: [1],
              sports: [{ sport: "walking", durationMin: [1, 2] }],
            },
          ],
        },
      },
      "generate.activities[0].perWeek",
      /exactly one/,
    ],
    [
      "a renamed dataset header on a base overlay",
      { ...base, dataset: { name: "other" } },
      "dataset.name",
      /empty-base/,
    ],
    [
      "an anchor inside the overlay",
      { ...base, dataset: { anchor: "2026-01-01" } },
      "dataset.anchor",
      /--anchor/,
    ],
    [
      "a bad regex in an overlay chat turn",
      {
        ...base,
        chat: {
          turns: [{ id: "bad", match: { regex: "(" }, steps: [{ text: "x" }] }],
        },
      },
      "chat.turns[0].match.regex",
      /regular expression/,
    ],
  ];

  it.each(cases)("refuses %s", (_name, value, field, message) => {
    const file = overlay(value, "named-mock.json");
    // `build` also runs the coverage and chat-script checks.
    const error = refusal(() => built([file]));
    expect(error.file).toBe(file);
    expect(error.field).toBe(field);
    expect(error.message).toMatch(message);
  });

  it("names the overlay for a duplicate key and for invalid JSON", () => {
    const duplicate = overlay('{"schemaVersion":1,"schemaVersion":1}');
    expect(refusal(() => readOverlays([{ file: duplicate }])).field).toBe(
      "schemaVersion",
    );
    const broken = overlay("{");
    const error = refusal(() => readOverlays([{ file: broken }]));
    expect(error.file).toBe(broken);
    expect(error.message).toMatch(/not valid JSON/);
  });

  it("refuses an overlay that is a link, missing or too large", () => {
    const target = overlay(base);
    const link = join(directory("demo-overlay-link-"), "link.json");
    symlinkSync(target, link);
    expect(refusal(() => readOverlays([{ file: link }])).message).toMatch(
      /not a link/,
    );
    expect(
      refusal(() => readOverlays([{ file: `${target}.missing` }])).message,
    ).toMatch(/does not exist/);
    const large = overlay(
      JSON.stringify({ ...base, description: "x" }) +
        " ".repeat(4 * 1024 * 1024),
    );
    expect(refusal(() => readOverlays([{ file: large }])).message).toMatch(
      /4 MiB/,
    );
  });

  it("refuses a second overlay that names another base", () => {
    const first = overlay(base, "first.json");
    const second = overlay({ ...base, base: "outbeat-demo" }, "second.json");
    const error = refusal(() =>
      loadDataset(
        repository,
        "outbeat-demo",
        ANCHOR,
        readOverlays([{ file: first }, { file: second }]),
      ),
    );
    expect(error).toMatchObject({ file: second, field: "base" });
  });

  it("refuses an overlay for a dataset folder that does not exist", () => {
    const file = overlay({ ...base, base: "missing-dataset" });
    expect(
      refusal(() =>
        loadDataset(
          repository,
          "outbeat-demo",
          ANCHOR,
          readOverlays([{ file }]),
        ),
      ).message,
    ).toMatch(/does not exist/);
  });

  it("refuses an item that breaks a cross-check, naming the overlay item", () => {
    const file = overlay({
      ...base,
      memory: {
        orphan: {
          kind: "temporary",
          text: "x",
          source: "mock",
          sourceConversation: "nope",
          createdAt: { dayOffset: -1 },
        },
      },
    });
    const error = refusal(() =>
      loadDataset(repository, "outbeat-demo", ANCHOR, readOverlays([{ file }])),
    );
    expect(error).toMatchObject({
      file,
      field: "memory.orphan.sourceConversation",
    });
  });
});

describe("overlay chat turns", () => {
  const scriptOf = (path: string) =>
    JSON.parse(readFileSync(built([path]).script, "utf8")) as {
      turns: { id: string; steps: { text?: string }[] }[];
    };

  it("prepends a new turn and replaces an existing turn by id in place", () => {
    const script = scriptOf(
      overlay({
        ...base,
        chat: {
          turns: [
            {
              id: "first-win",
              match: { contains: "anything" },
              steps: [{ text: "mock" }],
            },
            {
              id: "sleep-trend",
              match: { contains: "sleep" },
              steps: [{ text: "replaced" }],
            },
          ],
        },
      }),
    );
    expect(script.turns[0]!.id).toBe("first-win");
    const replaced = script.turns.filter((t) => t.id === "sleep-trend");
    expect(replaced).toHaveLength(1);
    expect(replaced[0]!.steps[0]!.text).toBe("replaced");
    expect(script.turns.at(-1)!.id).toBe("sleep-trend");
  });

  it("uses only the overlay turns with chat.base null", () => {
    const script = scriptOf(
      overlay({
        ...base,
        chat: {
          base: null,
          turns: [
            { id: "only", match: { contains: "x" }, steps: [{ text: "y" }] },
          ],
        },
      }),
    );
    expect(script.turns.map((t) => t.id)).toEqual(["only"]);
  });

  it("answers an inline Markdown table from an empty base", () => {
    const script = scriptOf(overlay(synthetic));
    expect(script.turns.map((t) => t.id)).toEqual(["table"]);
    expect(script.turns[0]!.steps[0]!.text).toMatch(/\| --- \|/);
  });

  it("resolves a generated activity id in an overlay turn's tool call, or refuses naming the overlay", () => {
    const turn = (garminId: string) => ({
      id: "generated",
      match: { contains: "generated" },
      steps: [
        {
          toolCalls: [{ name: "getActivityDetails", arguments: { garminId } }],
        },
        { text: "done" },
      ],
    });
    const good = overlay({
      ...synthetic,
      chat: { turns: [turn("demo-gen-o0-0-001")] },
    });
    expect(JSON.stringify(scriptOf(good))).toMatch(/"garminId":"\d{11}"/);
    const bad = overlay({
      ...synthetic,
      chat: { turns: [turn("demo-missing")] },
    });
    const error = refusal(() => built([bad]));
    expect(error.file).toBe(bad);
    expect(error.field).toBe(
      "chat.turns[0].steps[0].toolCalls[0].arguments.garminId",
    );
  });
});

describe("overlay provenance", () => {
  it("records each overlay's source and a stable SHA-256 of its canonical content", () => {
    const first = overlay({
      ...base,
      activities: { "tempo-run": { name: "One" } },
    });
    // Same content, different key order and whitespace: same hash.
    const reordered = overlay(
      '{ "activities": { "tempo-run": { "name": "One" } }, "schemaVersion": 1 }',
      "reordered.json",
    );
    const read = (path: string) =>
      JSON.parse(readFileSync(built([path]).provenance, "utf8")) as {
        overlays: { source: string; sha256: string }[];
      };
    const a = read(first).overlays;
    expect(a).toHaveLength(1);
    expect(a[0]!.source).toBe(first);
    expect(a[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(read(first).overlays[0]!.sha256).toBe(a[0]!.sha256);
    expect(read(reordered).overlays[0]!.sha256).toBe(a[0]!.sha256);
    const other = overlay({
      ...base,
      activities: { "tempo-run": { name: "Two" } },
    });
    expect(read(other).overlays[0]!.sha256).not.toBe(a[0]!.sha256);
  });

  it("builds identically without an overlay and with a no-op overlay, and adds no key without one", () => {
    const plain = built([]);
    const noop = built([overlay(base)]);
    const bytes = (path: string) => readFileSync(path);
    expect(bytes(noop.database).equals(bytes(plain.database))).toBe(true);
    expect(bytes(noop.script).equals(bytes(plain.script))).toBe(true);
    const provenance = (path: string) =>
      JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    expect(provenance(plain.provenance)).not.toHaveProperty("overlays");
    const { overlays, ...rest } = provenance(noop.provenance);
    expect(overlays).toHaveLength(1);
    expect(rest).toEqual(provenance(plain.provenance));
  });
});

describe("scene overlays", () => {
  const scene = (extra: Record<string, unknown>) => ({
    schemaVersion: 1,
    dataset: "outbeat-demo",
    anchor: ANCHOR,
    viewport: "wide",
    steps: [{ type: "capture", name: "shot", kind: "still" }],
    ...extra,
  });
  const sceneFile = (value: unknown) => {
    const path = join(directory("demo-overlay-scene-"), "scene.json");
    writeFileSync(path, JSON.stringify(value));
    return path;
  };

  it("loads an inline overlay and records it as scene-inline", () => {
    const parsed = loadScene(
      repository,
      sceneFile(
        scene({ overlay: { ...base, activities: { "tempo-run": null } } }),
      ),
    );
    expect(parsed.overlays).toEqual([
      {
        source: "scene-inline",
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ]);
  });

  it("lets a scene step name an activity that only an overlay adds", () => {
    const parsed = loadScene(
      repository,
      sceneFile(
        scene({
          overlay: {
            ...base,
            activities: {
              "mock-walk": {
                name: "Mock walk",
                sport: "walking",
                startedAt: { dayOffset: -1 },
              },
            },
          },
          steps: [
            { type: "navigate", view: "activities" },
            { type: "activity", id: "mock-walk" },
            { type: "capture", name: "shot", kind: "still" },
          ],
        }),
      ),
    );
    expect(parsed.steps[1]).toMatchObject({
      type: "activity",
      id: "mock-walk",
    });
  });

  it("loads a file overlay relative to the scene, then applies --overlay files after it", () => {
    const folder = directory("demo-overlay-scene-file-");
    writeFileSync(
      join(folder, "scene-overlay.json"),
      JSON.stringify({
        ...base,
        activities: { "tempo-run": { name: "From scene" } },
      }),
    );
    const scenePath = join(folder, "scene.json");
    writeFileSync(
      scenePath,
      JSON.stringify(scene({ overlay: { file: "scene-overlay.json" } })),
    );
    const cli = overlay({
      ...base,
      activities: { "tempo-run": { name: "From CLI" } },
    });
    const parsed = loadScene(repository, scenePath, undefined, [cli]);
    expect(parsed.overlays.map((o) => o.source)).toEqual([
      join(folder, "scene-overlay.json"),
      cli,
    ]);
    // The sceneFile build path resolves the same order.
    const result = built([cli], "outbeat-demo", scenePath);
    const db = new Database(result.database, { readonly: true });
    try {
      expect(
        (
          db
            .prepare("select name from activity where name like 'From %'")
            .all() as { name: string }[]
        ).map((r) => r.name),
      ).toEqual(["From CLI"]);
    } finally {
      db.close();
    }
  });

  it("refuses a bad scene overlay naming the scene file and the overlay field", () => {
    const path = sceneFile(
      scene({ overlay: { ...base, activities: { missing: null } } }),
    );
    const error = refusal(() => loadScene(repository, path));
    expect(error).toMatchObject({
      file: path,
      field: "overlay.activities.missing",
    });
    const unknown = sceneFile(scene({ overlay: { ...base, bogus: 1 } }));
    expect(refusal(() => loadScene(repository, unknown))).toMatchObject({
      file: unknown,
      field: "overlay",
    });
  });
});

describe("committed example overlays", () => {
  const folder = join(repository, "demo-fixtures/overlays/examples");
  const example = (name: string) => join(folder, name);

  it("builds the empty-base synthetic example without any fixture dataset", () => {
    const result = built([example("synthetic-week.json")], "synthetic-demo");
    expect(result.coverage).toMatchObject({
      sleep: 28,
      weeklyPlans: 4,
      kpis: 4,
      conversations: 1,
    });
    const script = JSON.parse(readFileSync(result.script, "utf8")) as {
      turns: { id: string }[];
    };
    expect(script.turns.map((turn) => turn.id)).toEqual(["week-table"]);
  });

  it("applies the night-and-answer example to outbeat-real-demo", () => {
    const result = built(
      [example("extra-night-and-answer.json")],
      "outbeat-real-demo",
    );
    const script = JSON.parse(readFileSync(result.script, "utf8")) as {
      turns: { id: string; steps: { text?: string }[] }[];
    };
    const sleep = script.turns.filter((turn) => turn.id === "sleep-trend");
    expect(sleep).toHaveLength(1);
    expect(sleep[0]!.steps[0]!.text).toMatch(/7 hours 30 minutes/);
    const db = new Database(result.database, { readonly: true });
    try {
      expect(
        db
          .prepare(
            "select count(*) n from activity where name = 'Mock lakeside walk'",
          )
          .get(),
      ).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });

  it("adds older weeks to outbeat-real-demo without touching the committed ones", () => {
    const plain = loadDataset(repository, "outbeat-real-demo", ANCHOR);
    const loaded = loadDataset(
      repository,
      "outbeat-real-demo",
      ANCHOR,
      readOverlays([{ file: example("more-weeks.json") }]),
    );
    expect(loaded.weeklyPlans.length).toBe(plain.weeklyPlans.length + 8);
    const committed = new Set(plain.weeklyPlans.map((plan) => plan.week));
    for (const week of committed)
      expect(loaded.weeklyPlans.some((plan) => plan.week === week)).toBe(true);
  });

  it("applies an example overlay to a promo scene by --overlay", () => {
    const parsed = loadScene(
      repository,
      join(repository, "demo-fixtures/scenes/promo-rest-health.json"),
      undefined,
      [example("extra-night-and-answer.json")],
    );
    expect(parsed.overlays).toHaveLength(1);
  });
});
