import {
  chmodSync,
  cpSync,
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
import { validateSql } from "../src/lib/ai/analytics/policy";
import { decodeChoice } from "../src/lib/model-settings/policy";
import {
  FixtureError,
  loadChatScript,
  loadDataset,
  resolveScriptReferences,
} from "../scripts/demo/load";
import { garminIdFor, garminIds } from "../scripts/demo/ids";
import { storedTime } from "../scripts/demo/insert";
import {
  deriveSplitHeartRate,
  prepareHeartRateSamples,
} from "../src/lib/local-data/split-heart-rate";
import {
  expandWeeklySeries,
  weeklySeriesSchema,
} from "../scripts/demo/weekly_series";
import type { WeeklyKpis } from "../src/lib/weekly/kpi-contracts";
import {
  STREAM_POINT_CAP,
  createSchemas,
  type WeeklyPlanFixture,
} from "../scripts/demo/schema";

const repository = resolve(import.meta.dirname, "..");
const DATASET = "outbeat-demo";

function privateScratch() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "demo-fixtures-test-")));
  chmodSync(root, 0o700);
  return root;
}

/** A writable copy of the committed fixtures, so a test can break one file. */
function fixtureCopy() {
  const root = privateScratch();
  cpSync(join(repository, "demo-fixtures"), join(root, "demo-fixtures"), {
    recursive: true,
  });
  return root;
}

type Damage = (file: Record<string, unknown>) => void;

function edit(root: string, relative: string, damage: Damage) {
  const path = join(root, "demo-fixtures", relative);
  const value = JSON.parse(readFileSync(path, "utf8")) as Record<
    string,
    unknown
  >;
  damage(value);
  writeFileSync(path, JSON.stringify(value));
}
const rowsOf = (file: Record<string, unknown>) => file.rows as unknown[][];
const columnsOf = (file: Record<string, unknown>) => file.columns as string[];

function refusal(action: () => unknown): FixtureError {
  try {
    action();
  } catch (error) {
    if (error instanceof FixtureError) return error;
    throw error;
  }
  throw new Error("expected a fixture refusal");
}

describe("demo dataset builder", () => {
  let result: ReturnType<typeof build>;
  beforeAll(() => {
    result = build({
      repositoryRoot: repository,
      dataset: DATASET,
      scratch: privateScratch(),
      anchor: "2026-11-30",
    });
  });

  it("publishes a verified database, keyless settings and provenance with private modes", () => {
    for (const file of [result.database, result.settings, result.provenance])
      expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(result.directory).mode & 0o777).toBe(0o700);
    const db = new Database(result.database, { readonly: true });
    try {
      const count = (table: string) =>
        (
          db.prepare(`select count(*) as n from ${table}`).get() as {
            n: number;
          }
        ).n;
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(count("activity")).toBe(10);
      expect(count("daily_health")).toBe(28);
      expect(count("conversation")).toBe(3);
      expect(count("weekly_artifact")).toBe(3);
      expect(count("weekly_kpi")).toBe(2);
      expect(count("activity_snow_split")).toBe(14);
      expect(
        (
          db
            .prepare(
              "select count(distinct garmin_id) as n from activity_stream_point where lat is not null",
            )
            .get() as { n: number }
        ).n,
      ).toBe(5);
      expect(
        (
          db.prepare("select min(garmin_id) as id from activity").get() as {
            id: string;
          }
        ).id,
      ).toMatch(/^\d{11}$/);
      expect(result.coverage).toMatchObject({ activities: 10, snowRuns: 7 });
    } finally {
      db.close();
    }
  });

  it("saves the explicit model choice the app would otherwise leave unselected", () => {
    const db = new Database(result.database, { readonly: true });
    try {
      const row = db
        .prepare(
          "select value from app_metadata where key = 'ai.chat_model.choice'",
        )
        .get() as { value: string };
      const choice = decodeChoice(row.value);
      const settings = JSON.parse(readFileSync(result.settings, "utf8"));
      expect(choice).toEqual({
        version: 1,
        status: "selected",
        entryId: settings.chatCatalog.entries[0].id,
      });
    } finally {
      db.close();
    }
  });

  it("writes settings with no key, a replay base URL and the demo model entry", () => {
    const settings = JSON.parse(readFileSync(result.settings, "utf8"));
    expect(settings.keys).toEqual({});
    expect(settings.fields).toMatchObject({
      DATABASE_PATH: result.database,
      AI_PROVIDER: "ollama",
      MEMORY_ENABLED: "true",
      MEMORY_EMBEDDING_PROVIDER: "deterministic",
      MEMORY_EXTRACTION_MODE: "off",
    });
    expect(settings.fields.OLLAMA_BASE_URL).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/v1$/,
    );
    expect(settings.chatCatalog.defaultEntryId).toBe("entry_demo_scripted");
    expect(JSON.stringify(settings)).not.toMatch(
      /sk-|api[_-]?key"\s*:\s*"[^"]/i,
    );
  });

  it("configures Memory so the saved summary and preferences are shown", () => {
    const settings = JSON.parse(readFileSync(result.settings, "utf8"));
    expect(settings.fields).toMatchObject({
      SUMMARY_ENABLED: "true",
      SUMMARY_CONTRACT_VERSION: "2",
    });
    const selection = JSON.parse(settings.fields.SUMMARY_MODEL);
    expect(selection.entryId).toBe(settings.chatCatalog.entries[0].id);
    const db = new Database(result.database, { readonly: true });
    try {
      const preferences = db
        .prepare("select count(*) as n from summary_preference")
        .get() as { n: number };
      expect(preferences.n).toBe(3);
      const state = db
        .prepare("select published_at from summary_state where id = 1")
        .get() as { published_at: number | null };
      expect(state.published_at).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("resolves a relative dataset against its anchor, deterministically", () => {
    const again = build({
      repositoryRoot: repository,
      dataset: DATASET,
      scratch: privateScratch(),
      anchor: "2026-11-30",
    });
    const rows = (file: string) => {
      const db = new Database(file, { readonly: true });
      try {
        return [
          "activity",
          "daily_health",
          "message",
          "weekly_artifact",
          "weekly_kpi",
          "activity_stream_point",
          "activity_snow_split",
        ].map((table) =>
          db.prepare(`select * from ${table} order by 1, 2`).all(),
        );
      } finally {
        db.close();
      }
    };
    expect(rows(again.database)).toEqual(rows(result.database));
    const db = new Database(result.database, { readonly: true });
    try {
      expect(
        (
          db.prepare("select max(date) as d from daily_health").get() as {
            d: string;
          }
        ).d,
      ).toBe("2026-11-30");
      expect(
        (
          db
            .prepare("select min(week_start) as w from weekly_artifact")
            .get() as { w: string }
        ).w,
      ).toBe("2026-11-16");
    } finally {
      db.close();
    }
  });

  it("refuses an existing destination, a non-private scratch and a missing dataset", () => {
    const open = mkdtempSync(join(tmpdir(), "demo-open-"));
    chmodSync(open, 0o755);
    expect(() =>
      build({ repositoryRoot: repository, dataset: DATASET, scratch: open }),
    ).toThrow(/owner-private/);
    expect(() =>
      build({
        repositoryRoot: repository,
        dataset: "nope",
        scratch: privateScratch(),
      }),
    ).toThrow(/demo-fixtures\/datasets\/nope.*does not exist/);
  });
});

describe("fixture refusals name the file and the field", () => {
  const dataset = (root: string) => loadDataset(root, DATASET, "2026-11-30");
  const base = "datasets/outbeat-demo/";
  // [label, file to edit, edit, expected file, expected field, expected message]
  const cases: [string, string, Damage, string, string, RegExp][] = [
    [
      "an unknown key",
      "activities/tempo-run.json",
      (f) => (f.surprise = 1),
      "activities/tempo-run.json",
      "",
      /unknown key "surprise"/,
    ],
    [
      "a schema version mismatch",
      "profile.json",
      (f) => (f.schemaVersion = 2),
      "profile.json",
      "schemaVersion",
      /./,
    ],
    [
      "a heart rate of zero (zero versus null confusion)",
      "activities/tempo-run.json",
      (f) => (f.avgHeartRate = 0),
      "activities/tempo-run.json",
      "avgHeartRate",
      /above 0/,
    ],
    [
      "a negative distance",
      "activities/tempo-run.json",
      (f) => (f.distanceMeters = -5),
      "activities/tempo-run.json",
      "distanceMeters",
      /./,
    ],
    [
      "an ISO date in a relative dataset",
      "activities/tempo-run.json",
      (f) => (f.startedAt = "2026-11-01T07:00:00Z"),
      "activities/tempo-run.json",
      "startedAt",
      /relative dataset needs/,
    ],
    [
      "a stream above the cap",
      "streams/tempo-run.json",
      (f) => {
        f.rows = Array.from({ length: STREAM_POINT_CAP + 1 }, (_, i) =>
          columnsOf(f).map((column) => (column === "elapsedSec" ? i : 1)),
        );
      },
      "streams/tempo-run.json",
      "rows",
      new RegExp(`exceed the cap of ${STREAM_POINT_CAP}`),
    ],
    [
      "a stream row with the wrong width",
      "streams/tempo-run.json",
      (f) => rowsOf(f)[3]!.pop(),
      "streams/tempo-run.json",
      "rows[3]",
      /values for \d+ columns/,
    ],
    [
      "a stream that names a different activity",
      "streams/tempo-run.json",
      (f) => (f.activity = "tempo-run-copy"),
      "streams/tempo-run.json",
      "activity",
      /must equal the file name/,
    ],
    [
      "a denylisted field",
      "activities/tempo-run.json",
      (f) => (f.deviceId = "1234"),
      "activities/tempo-run.json",
      "deviceId",
      /denylist/,
    ],
    [
      "a token nested in a fixture",
      "profile.json",
      (f) => ((f.preferences as Record<string, unknown>).accessToken = "abc"),
      "profile.json",
      "preferences.accessToken",
      /denylist/,
    ],
    [
      "a dangling memory source",
      "memory/knee-poles.json",
      (f) => (f.sourceConversation = "missing-chat"),
      "memory/knee-poles.json",
      "sourceConversation",
      /dangling reference/,
    ],
    [
      "an invalid time zone",
      "dataset.json",
      (f) => (f.timeZone = "Mars/Olympus"),
      "dataset.json",
      "timeZone",
      /IANA/,
    ],
  ];

  for (const [label, file, change, where, field, message] of cases)
    it(`refuses ${label}`, () => {
      const root = fixtureCopy();
      edit(root, base + file, change);
      const error = refusal(() => dataset(root));
      expect(error.file).toBe(`demo-fixtures/${base}${where}`);
      expect(error.field).toBe(field);
      expect(error.message).toMatch(message);
    });

  it("refuses two messages at the same time, which the app would reorder", () => {
    const root = fixtureCopy();
    edit(root, `${base}conversations/weekly-review.json`, (f) => {
      const messages = f.messages as { at: unknown }[];
      messages[3]!.at = messages[2]!.at;
    });
    const error = refusal(() =>
      build({
        repositoryRoot: root,
        dataset: DATASET,
        scratch: privateScratch(),
        anchor: "2026-11-30",
      }),
    );
    expect(error.file).toBe(
      `demo-fixtures/${base}conversations/weekly-review.json`.replace(
        "demo-fixtures/demo-fixtures/",
        "demo-fixtures/",
      ),
    );
    expect(error.field).toBe("messages[3].at");
    expect(error.message).toContain("strictly increasing");
  });

  it("refuses a requirement the dataset cannot satisfy", () => {
    const root = fixtureCopy();
    for (const name of readdirSync(
      join(root, "demo-fixtures", base, "streams"),
    ))
      edit(root, `${base}streams/${name}`, (f) => {
        const lat = columnsOf(f).indexOf("lat");
        const lon = columnsOf(f).indexOf("lon");
        for (const row of rowsOf(f)) {
          row[lat] = null;
          row[lon] = null;
        }
      });
    const error = refusal(() =>
      build({
        repositoryRoot: root,
        dataset: DATASET,
        scratch: privateScratch(),
        anchor: "2026-11-30",
      }),
    );
    expect(error.file).toBe(`demo-fixtures/${base}dataset.json`);
    expect(error.field).toBe("requires");
    expect(error.message).toContain('"routes" is required');
  });

  it("refuses duplicate keys in one object and names the key", () => {
    const root = fixtureCopy();
    const path = join(
      root,
      "demo-fixtures/datasets/outbeat-demo/activities/gravel-ride.json",
    );
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace(
        '"sport": "cycling",',
        '"sport": "cycling", "sport": "running",',
      ),
    );
    const error = refusal(() => dataset(root));
    expect(error.file).toContain("gravel-ride.json");
    expect(error.field).toBe("sport");
  });

  it("refuses a script id that does not match its file and a bad regex", () => {
    const root = fixtureCopy();
    edit(root, "chat/outbeat-demo.json", (f) => {
      (f.turns as { match: unknown }[])[1]!.match = { regex: "(" };
    });
    const error = refusal(() => loadChatScript(root, "outbeat-demo"));
    expect(error.field).toBe("turns[1].match.regex");
    const second = fixtureCopy();
    edit(second, "chat/outbeat-demo.json", (f) => (f.name = "other"));
    expect(refusal(() => loadChatScript(second, "outbeat-demo")).field).toBe(
      "name",
    );
  });

  it("refuses a dataset folder that is not in the committed layout", () => {
    const root = fixtureCopy();
    mkdirSync(join(root, "demo-fixtures/datasets/extra"));
    const error = refusal(() => loadDataset(root, "extra"));
    expect(error.file).toBe("demo-fixtures/datasets/extra/dataset.json");
    expect(error.message).toContain("file does not exist");
  });
});

describe("committed demo dataset", () => {
  it("covers every declared screen and keeps streams within the cap", () => {
    const loaded = loadDataset(repository, DATASET, "2026-11-30");
    expect(loaded.dataset.requires.length).toBeGreaterThanOrEqual(15);
    for (const activity of loaded.activities)
      if (activity.stream)
        expect(activity.stream.rows.length).toBeLessThanOrEqual(
          STREAM_POINT_CAP,
        );
    expect(
      loadChatScript(repository, loaded.dataset.chatScript).turns.map(
        (turn) => turn.id,
      ),
    ).toEqual([
      "hike-pacing-grid",
      "ridge-hike-summary",
      "snow-day-runs",
      "weekly-targets",
      "sleep-trend",
    ]);
  });
});

describe("fixture KPI shape follows the app contract", () => {
  it("parses a saved KPI state that the app's own type accepts", () => {
    // Compile-time: contract drift in the saved KPI shape fails typecheck here,
    // not in a built database. Runtime: the committed KPI weeks parse and match.
    const asContract = (
      kpis: NonNullable<WeeklyPlanFixture["kpis"]>,
    ): WeeklyKpis => ({
      ...kpis,
      timeZone: "UTC",
    });
    const loaded = loadDataset(repository, DATASET, "2026-11-30");
    const withKpis = loaded.weeklyPlans.filter((plan) => plan.kpis);
    expect(withKpis).toHaveLength(2);
    for (const plan of withKpis)
      expect(asContract(plan.kpis!).latestId).toBe(plan.kpis!.latestId);
    expect(createSchemas("relative", "2026-11-30").weeklyPlan).toBeDefined();
  });
});

describe("numeric activity ids", () => {
  it("are deterministic eleven-digit strings, distinct per fixture id", () => {
    expect(garminIdFor("alpine-ridge-hike")).toBe(
      garminIdFor("alpine-ridge-hike"),
    );
    expect(garminIdFor("alpine-ridge-hike")).toMatch(/^[1-9]\d{10}$/);
    expect(garminIdFor("alpine-ridge-hike")).not.toBe(garminIdFor("tempo-run"));
  });

  it("are unique across both committed datasets", () => {
    for (const name of ["outbeat-demo", "outbeat-real-demo"]) {
      const loaded = loadDataset(repository, name, "2026-11-30");
      const { ids, collision } = garminIds(loaded.activities.map((a) => a.id));
      expect(collision).toBeNull();
      expect(new Set(ids.values()).size).toBe(loaded.activities.length);
    }
  });

  it("reports the colliding pair instead of choosing one", () => {
    const first = "a";
    const ids = garminIds([first, first]);
    expect(ids.collision).toEqual([first, first]);
  });

  it("are the stored garmin_id of the built database", () => {
    const built = build({
      repositoryRoot: repository,
      dataset: DATASET,
      scratch: privateScratch(),
      anchor: "2026-11-30",
    });
    const db = new Database(built.database, { readonly: true });
    try {
      const stored = (
        db.prepare("select garmin_id as id from activity").all() as {
          id: string;
        }[]
      ).map((row) => row.id);
      expect(new Set(stored)).toEqual(
        new Set(
          loadDataset(repository, DATASET, "2026-11-30").activities.map((a) =>
            garminIdFor(a.id),
          ),
        ),
      );
    } finally {
      db.close();
    }
  });
});

describe("chat script references", () => {
  const script = (garminId: unknown) =>
    ({
      schemaVersion: 1,
      name: "unit",
      turns: [
        {
          id: "ask",
          match: { contains: "ride" },
          steps: [
            {
              toolCalls: [
                { name: "getActivityDashboard", arguments: { garminId } },
              ],
            },
            { text: "Done." },
          ],
        },
      ],
    }) as never;
  const ids = ["alpine-ridge-hike", "tempo-run"];

  it("resolves a symbolic reference to the numeric id", () => {
    const resolved = resolveScriptReferences(
      script("demo-tempo-run"),
      "unit.json",
      ids,
    );
    expect(JSON.stringify(resolved)).toContain(garminIdFor("tempo-run"));
    expect(JSON.stringify(resolved)).not.toContain("demo-tempo-run");
  });

  it.each([
    ["a hard-coded numeric id", garminIdFor("tempo-run")],
    ["an unknown activity", "demo-not-in-dataset"],
    ["a real-looking value", "REAL-12345"],
    ["a non-string", 12345],
  ])("refuses %s and names the field", (_name, value) => {
    const error = refusal(() =>
      resolveScriptReferences(script(value), "unit.json", ids),
    );
    expect(error.file).toBe("unit.json");
    expect(error.field).toBe(
      "turns[0].steps[0].toolCalls[0].arguments.garminId",
    );
  });

  it("keeps the denylist: a real-looking garminId is still refused when loading", () => {
    const root = fixtureCopy();
    edit(root, "chat/outbeat-demo.json", (f) => {
      const step = (
        f.turns as { steps: { toolCalls?: { arguments: object }[] }[] }[]
      )[1]!.steps[0]!;
      step.toolCalls![0]!.arguments = { garminId: "12345678901" };
    });
    const error = refusal(() => loadChatScript(root, "outbeat-demo"));
    expect(error.message).toMatch(/denylist/);
  });

  it("builds every committed script against its dataset", () => {
    for (const name of ["outbeat-demo", "outbeat-real-demo"]) {
      const loaded = loadDataset(repository, name, "2026-11-30");
      expect(() =>
        resolveScriptReferences(
          loadChatScript(repository, loaded.dataset.chatScript),
          "script",
          loaded.activities.map((a) => a.id),
        ),
      ).not.toThrow();
    }
  });
});

describe("weekly series generator", () => {
  const series = () =>
    weeklySeriesSchema.parse(
      JSON.parse(
        readFileSync(
          join(
            repository,
            "demo-fixtures/datasets/outbeat-real-demo/weekly-series.json",
          ),
          "utf8",
        ),
      ),
    );

  it("expands the same records for the same input", () => {
    expect(expandWeeklySeries(series(), "2026-11-30")).toEqual(
      expandWeeklySeries(series(), "2026-11-30"),
    );
  });

  it("covers each week once, oldest first, with planned and assessed KPIs", () => {
    const records = expandWeeklySeries(series(), "2026-11-30");
    expect(records).toHaveLength(10);
    const offsets = records.map(
      (r) => (r.week as { weekOffset: number }).weekOffset,
    );
    expect(offsets).toEqual([-12, -11, -10, -9, -8, -7, -6, -5, -4, -3]);
    for (const record of records)
      expect(
        createSchemas("relative", "2026-11-30").weeklyPlan.safeParse(record)
          .success,
      ).toBe(true);
  });

  it("changes the numbers with the seed and the achievement pattern", () => {
    const base = series();
    expect(expandWeeklySeries({ ...base, seed: 1 }, "2026-11-30")).not.toEqual(
      expandWeeklySeries({ ...base, seed: 2 }, "2026-11-30"),
    );
    const points = (value: ReturnType<typeof series>) =>
      expandWeeklySeries(value, "2026-11-30").map(
        (r) =>
          (r.kpis as { assessments: { totalPoints: number }[] }).assessments[0]!
            .totalPoints,
      );
    expect(points({ ...base, achievement: [1], spread: 0 })).toEqual(
      Array(10).fill(100),
    );
  });

  it("gives the real dataset 10 to 16 past weeks and an authored next week", () => {
    const loaded = loadDataset(repository, "outbeat-real-demo", "2026-11-30");
    const past = loaded.weeklyPlans.filter((p) => p.week < "2026-11-30");
    expect(past.length).toBeGreaterThanOrEqual(10);
    expect(past.length).toBeLessThanOrEqual(16);
    expect(loaded.weeklyPlans.some((p) => p.week === "2026-12-07")).toBe(true);
  });

  it("lets an authored week win over a generated one", () => {
    const root = fixtureCopy();
    const folder = join(root, "demo-fixtures/datasets/outbeat-real-demo");
    const authored = JSON.parse(
      readFileSync(join(folder, "weekly/w-m1.json"), "utf8"),
    ) as {
      week: unknown;
      original: { title: string };
      latest: { title: string };
    };
    authored.week = { weekOffset: -5 };
    authored.original.title = authored.latest.title = "Authored wins";
    writeFileSync(join(folder, "weekly/w-m5.json"), JSON.stringify(authored));
    const loaded = loadDataset(root, "outbeat-real-demo", "2026-11-30");
    const week = loaded.weeklyPlans.filter((p) => p.week === "2026-10-26");
    expect(week).toHaveLength(1);
    expect(week[0]!.latest?.title).toBe("Authored wins");
  });

  it.each([
    [
      "an unknown placeholder",
      (f: Record<string, unknown>) =>
        ((f.plan as Record<string, unknown>).body = "Goal {nope}"),
      "plan.body",
      /unknown placeholder \{nope\}/,
    ],
    [
      "a reversed range",
      (f: Record<string, unknown>) => (f.weeks = { from: -3, to: -9 }),
      "weeks",
      /from must not be after to/,
    ],
    [
      "a future week",
      (f: Record<string, unknown>) => (f.weeks = { from: -3, to: 1 }),
      "weeks.to",
      /./,
    ],
    [
      "an unknown key",
      (f: Record<string, unknown>) => (f.extra = 1),
      "",
      /unknown key "extra"/,
    ],
    [
      "a duplicate KPI id",
      (f: Record<string, unknown>) =>
        ((f.kpis as object[])[1] = { ...(f.kpis as object[])[0]! }),
      "kpis",
      /duplicate KPI id/,
    ],
    [
      "an empty achievement pattern",
      (f: Record<string, unknown>) => (f.achievement = []),
      "achievement",
      /./,
    ],
  ])("refuses %s with the file and field", (_name, damage, field, message) => {
    const root = fixtureCopy();
    edit(root, "datasets/outbeat-real-demo/weekly-series.json", damage);
    const error = refusal(() =>
      loadDataset(root, "outbeat-real-demo", "2026-11-30"),
    );
    expect(error.file).toContain("weekly-series.json");
    expect(error.field).toContain(field);
    expect(error.message).toMatch(message);
  });
});

describe("demo model label", () => {
  it("accepts a plain label and refuses markup", () => {
    const root = fixtureCopy();
    edit(root, "datasets/outbeat-real-demo/dataset.json", (f) => {
      (f.model as Record<string, unknown>).label = "Trail coach";
    });
    expect(
      loadDataset(root, "outbeat-real-demo", "2026-11-30").dataset.model.label,
    ).toBe("Trail coach");
    edit(root, "datasets/outbeat-real-demo/dataset.json", (f) => {
      (f.model as Record<string, unknown>).label = "<b>coach</b>";
    });
    expect(
      refusal(() => loadDataset(root, "outbeat-real-demo", "2026-11-30")).field,
    ).toBe("model.label");
  });
});

describe("real-data chat answers", () => {
  const dataset = "outbeat-real-demo";
  const script = () => loadChatScript(repository, dataset);
  const answerTurns = [
    "consistency-by-month",
    "compare-hikes",
    "pace-long-hike",
    "easy-week-plan",
    "autumn-climbing",
    "days-outside",
  ];

  it("keeps the earlier turns first and adds a table answer with tool steps for each question", () => {
    const turns = script().turns;
    expect(turns.slice(0, 4).map((turn) => turn.id)).toEqual([
      "ridge-loop-summary",
      "snow-day-runs",
      "weekly-targets",
      "sleep-trend",
    ]);
    for (const id of answerTurns) {
      const turn = turns.find((item) => item.id === id)!;
      expect(turn, id).toBeDefined();
      expect(
        turn.steps.some((step) => "toolCalls" in step),
        id,
      ).toBe(true);
      const last = turn.steps.at(-1)!;
      expect("text" in last, id).toBe(true);
    }
    for (const id of answerTurns.slice(0, 4)) {
      const last = turns.find((item) => item.id === id)!.steps.at(-1)!;
      expect("text" in last && last.text).toMatch(/\| --- \|/);
    }
  });

  it("matches each v8 question to the intended turn, first match wins", () => {
    const turns = script().turns;
    const first = (question: string) =>
      turns.find((turn) => {
        const { equals, contains, regex } = turn.match;
        const text = question.toLowerCase();
        if (equals) return text === equals.toLowerCase();
        if (contains) return text.includes(contains.toLowerCase());
        return new RegExp(regex!, "i").test(question);
      })?.id;
    expect(first("How consistent have I been, month by month?")).toBe(
      "consistency-by-month",
    );
    expect(first("Compare my Crest trail and Hillside climb")).toBe(
      "compare-hikes",
    );
    expect(first("How should I pace my next long hike?")).toBe(
      "pace-long-hike",
    );
    expect(first("Plan an easy week with two longer hikes.")).toBe(
      "easy-week-plan",
    );
    expect(first("Which autumn walk had the most climbing?")).toBe(
      "autumn-climbing",
    );
    expect(first("How many days did I get outside this month?")).toBe(
      "days-outside",
    );
    expect(first("Tell me about my ridge loop")).toBe("ridge-loop-summary");
    expect(first("How did I sleep?")).toBe("sleep-trend");
  });

  it("states only numbers that the scripted SQL returns from the fixtures at the pinned anchor", () => {
    const built = build({
      repositoryRoot: repository,
      dataset,
      scratch: privateScratch(),
      anchor: "2026-11-30",
    });
    const db = new Database(built.database, { readonly: true });
    try {
      for (const id of answerTurns) {
        const turn = script().turns.find((item) => item.id === id)!;
        const text = turn.steps
          .map((step) => ("text" in step ? step.text : ""))
          .join("\n");
        for (const step of turn.steps) {
          if (!("toolCalls" in step)) continue;
          for (const call of step.toolCalls) {
            expect(call.name).toBe("runReadOnlySql");
            const sql = String(call.arguments.sql);
            expect(validateSql(sql).ok, `${id}: ${sql}`).toBe(true);
            const rows = db.prepare(sql).all() as Record<string, unknown>[];
            expect(rows.length, id).toBeGreaterThan(0);
            for (const row of rows)
              for (const value of Object.values(row))
                if (typeof value === "number")
                  expect(text, `${id}: ${value}`).toMatch(
                    new RegExp(
                      `(^|[^\\d.])${String(value).replace(".", "\\.")}([^\\d]|$)`,
                    ),
                  );
          }
        }
      }
    } finally {
      db.close();
    }
  });
});

describe("promo fixture fixes", () => {
  const loaded = () =>
    loadDataset(repository, "outbeat-real-demo", "2026-11-30");

  it("gives d-03 a plausible sleep night that adds up like its neighbours", () => {
    const day = loaded().healthDays.find((item) => item.day === "2026-11-27")!;
    expect(day.sleepMinutes).toBeGreaterThan(300);
    expect(
      day.sleepDeepMinutes! + day.sleepLightMinutes! + day.sleepRemMinutes!,
    ).toBe(day.sleepMinutes);
    expect(day.sleepDetail?.overallScore).toBe(day.sleepScore);
    expect(loaded().healthDays.every((item) => item.sleepMinutes)).toBe(true);
  });

  it.each(["resort-snowboard-day", "snowboard-cruise-day"])(
    "shows heart rate on every snow run of %s under the app's coverage rule",
    (id) => {
      const activity = loaded().activities.find((item) => item.id === id)!;
      const stream = activity.stream!;
      expect(stream.rows.length).toBeLessThanOrEqual(STREAM_POINT_CAP);
      const elapsed = stream.columns.indexOf("elapsedSec");
      const heart = stream.columns.indexOf("heartRate");
      const times = stream.rows.map((row) => row[elapsed]!);
      // The 30 s hold must bridge every gap between samples.
      for (let index = 1; index < times.length; index += 1)
        expect(times[index]! - times[index - 1]!).toBeLessThanOrEqual(15);
      expect(stream.rows.every((row) => row[heart] !== null)).toBe(true);
      const prepared = prepareHeartRateSamples(
        stream.rows.map((row) => ({
          timestamp: storedTime(activity.startedAt + row[elapsed]! * 1000),
          heartRate: row[heart],
        })),
        activity.startedAt,
      );
      const runs = activity.snow!.splits.filter(
        (split) => split.type === "run",
      );
      expect(runs.length).toBeGreaterThan(10);
      for (const run of runs) {
        const result = deriveSplitHeartRate(
          prepared,
          {
            startTime: new Date(run.startTime).toISOString(),
            endTime: new Date(run.endTime!).toISOString(),
          },
          { status: "unavailable", reason: "missing-zone-boundaries" },
        );
        expect(result.avgHeartRate, `${id} ${run.key}`).not.toBeNull();
      }
    },
  );

  it("has committed outings from 1 August whose months match the consistency answer", () => {
    const built = build({
      repositoryRoot: repository,
      dataset: "outbeat-real-demo",
      scratch: privateScratch(),
      anchor: "2026-11-30",
    });
    const db = new Database(built.database, { readonly: true });
    try {
      const turn = loadChatScript(repository, "outbeat-real-demo").turns.find(
        (item) => item.id === "consistency-by-month",
      )!;
      const sqls = turn.steps.flatMap((step) =>
        "toolCalls" in step
          ? step.toolCalls.map((call) => String(call.arguments.sql))
          : [],
      );
      expect(sqls).toHaveLength(2);
      const months = db.prepare(sqls[0]!).all() as Record<string, number>[];
      expect(months.map((row) => row.sessions)).toEqual([12, 13, 18, 18]);
      expect(months.map((row) => row.strength_sessions)).toEqual([0, 1, 3, 4]);
      const text = turn.steps
        .map((step) => ("text" in step ? step.text : ""))
        .join("\n");
      expect(text).toContain(
        "| Month | Sessions | Days with training | Sessions/week* | Training hours/week* | Strength sessions |",
      );
      expect(text).toContain("| November 1–30 |");
      expect(text).toMatch(/^\*Per-week/m);
      const gap = db.prepare(sqls[1]!).get() as { longest_gap_days: number };
      expect(text).toContain(
        `longest stretch without any activity was ${gap.longest_gap_days} days`,
      );
    } finally {
      db.close();
    }
  });
});
