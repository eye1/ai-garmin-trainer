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
import { decodeChoice } from "../src/lib/model-settings/policy";
import {
  FixtureError,
  loadChatScript,
  loadDataset,
} from "../scripts/demo/load";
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
      ).toMatch(/^demo-/);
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
