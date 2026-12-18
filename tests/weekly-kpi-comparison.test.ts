import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { seedWeeklyComparison } from "../scripts/ci/kpi-fixture";
import { migrateDatabase } from "../src/lib/db/migrations";
import { createWeeklyStore } from "../src/lib/db/weekly-repository";
import { createWeekly } from "../src/lib/weekly/application";
import { addDays, weeklyCalendar } from "../src/lib/weekly/calendar";
import { createKpiComparison } from "../src/lib/weekly/comparison";
import type { ComparisonRequest } from "../src/lib/weekly/comparison-contracts";
import type {
  KpiMeasurementExecution,
  KpiMeasurementRun,
} from "../src/lib/weekly/kpi-contracts";
import { testTempDirectory } from "./temp-directory";
import { integrationTimeoutMs } from "./test-timeouts";

const now = new Date();
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const current = weeklyCalendar(now, timeZone).weekStart;
const week = (offset: number) => addDays(current, -7 * offset);
const input: ComparisonRequest = {
  from: week(5),
  through: week(1),
  timeZone,
  period: "2m",
};
let db: Database.Database;
let path: string;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetModules();
  path = join(testTempDirectory("weekly-comparison-"), "authored.sqlite");
  vi.stubEnv("DATABASE_PATH", path);
  db = new Database(path);
  migrateDatabase(db);
  db.transaction(() => seedWeeklyComparison(db, now))();
});
afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function post(
  body: unknown = input,
  headers: HeadersInit = { "x-outbeat-compare": "1" },
) {
  return new Request("http://127.0.0.1/api/weekly/comparison", {
    method: "POST",
    body: JSON.stringify(body),
    headers,
  });
}
function snapshot() {
  const read = new Database(path, { readonly: true, fileMustExist: true });
  const version = read.pragma("data_version", { simple: true });
  return {
    store: createWeeklyStore(() => read),
    changed: () => read.pragma("data_version", { simple: true }) !== version,
    close: vi.fn(() => read.close()),
  };
}

it(
  "runs the actual readonly recipes with today's pinned plan and preserves every saved byte",
  async () => {
    const { POST } = await import("../src/app/api/weekly/comparison/route");
    const store = createWeeklyStore(() => db);
    const weekly = createWeekly(
      store,
      () => now,
      () => "not-a-writer",
    );
    const saved = () => weekly.progress(input.from, current, 12);
    const original = saved();
    expect(original.weeks.map(({ kpis }) => kpis.points?.total)).toEqual([
      null,
      null,
      37.5,
      null,
      0,
      null,
    ]);
    db.pragma("wal_checkpoint(TRUNCATE)");
    const before = readFileSync(path);
    const snapshotBefore = db.serialize();
    const response = await POST(post());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const comparison = await response.json();
    expect(comparison).toMatchObject({
      status: "compared",
      available: 100,
      baseline: {
        weekStart: current,
        setId: "T0319-adapted",
        revision: "T0319-state",
      },
    });
    expect(
      comparison.weeks.map(
        ({
          weekStart,
          total,
          percentage,
          status,
          timeZoneFallback,
        }: {
          weekStart: string;
          total: number | null;
          percentage: number | null;
          status: string;
          timeZoneFallback: boolean;
        }) => [weekStart, total, percentage, status, timeZoneFallback],
      ),
    ).toEqual([
      [week(5), null, null, "unknown", true],
      [week(4), 0, 0, "partial", true],
      [week(3), 15, 15, "partial", false],
      [week(2), 15, 15, "partial", false],
      [week(1), 30, 30, "partial", false],
    ]);
    expect(comparison.weeks.at(-1).gaps).toEqual(
      expect.arrayContaining([
        {
          label: "T0319 authored sessions",
          track: "count",
          reason: "incomplete",
        },
        {
          label: "T0319 authored sessions",
          track: "duration",
          reason: "qualification",
        },
        {
          label: "T0321 authored context",
          track: "load",
          reason: "review_only",
        },
      ]),
    );
    expect(JSON.stringify(comparison)).not.toMatch(
      /select |basis|signature|T0337-previous/,
    );
    expect(saved()).toEqual(original);
    expect(db.serialize().equals(snapshotBefore)).toBe(true);
    expect(readFileSync(path).equals(before)).toBe(true);
  },
  integrationTimeoutMs,
);

it("refuses unbounded or foreign requests, including callers that supply a plan or SQL", async () => {
  const { POST } = await import("../src/app/api/weekly/comparison/route");
  for (const body of [
    { ...input, from: week(13), period: "6m" },
    { ...input, from: week(12), period: "1m" },
    { ...input, through: current },
    { ...input, from: input.through, through: input.from },
    { ...input, from: addDays(week(2), 1) },
    { ...input, timeZone: "somewhere" },
    { ...input, period: "forever" },
    { ...input, setId: "T0319-original" },
    { ...input, sql: "select ..." },
    null,
  ])
    expect((await POST(post(body))).status).toBe(400);
  expect((await POST(post(input, {}))).status).toBe(403);
  const crossOrigin = post();
  crossOrigin.headers.set("sec-fetch-site", "cross-site");
  expect((await POST(crossOrigin)).status).toBe(403);
  db.prepare("delete from weekly_kpi where week_start = ?").run(current);
  expect(await (await POST(post())).json()).toEqual({ status: "no_plan" });
});

it.each(["plan", "recipe", "evidence", "calendar"])(
  "discards all results when the pinned %s changes",
  async (owner) => {
    const session = snapshot();
    const started = deferred<void>();
    const settlement = deferred<KpiMeasurementRun>();
    const run = vi.fn(() => {
      started.resolve();
      return settlement.promise;
    });
    let tick = now;
    const compare = createKpiComparison(
      () => session,
      { run },
      () => tick,
    );
    const pending = compare(input);
    await started.promise;
    if (owner === "plan")
      db.prepare(
        "update weekly_kpi set state_json = json_set(state_json, '$.revision', 'new') where week_start = ?",
      ).run(current);
    if (owner === "recipe")
      db.prepare(
        "delete from weekly_kpi_recipe where concept_id = 'authored-sessions' and version = 2",
      ).run();
    if (owner === "evidence")
      db.prepare(
        "update activity set duration_sec = 11 where garmin_id = 'T0510-14'",
      ).run();
    if (owner === "calendar") tick = new Date(now.getTime() + 8 * 86400000);
    settlement.resolve({ basis: "authored", outcomes: [] });
    expect(await pending).toEqual({ status: "superseded" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(session.close).toHaveBeenCalledOnce();
  },
);

it("doesn't queue concurrent work, settles a cancellation and admits a new request", async () => {
  const settlement = deferred<KpiMeasurementRun>();
  const open = vi.fn(snapshot);
  const run = vi
    .fn()
    .mockReturnValueOnce(settlement.promise)
    .mockResolvedValue({ basis: "", outcomes: [] });
  const compare = createKpiComparison(open, { run }, () => now);
  const abort = new AbortController();
  const pending = compare(input, abort.signal);
  expect(await compare(input)).toEqual({ status: "busy" });
  abort.abort();
  expect(run.mock.calls[0][2].signal.aborted).toBe(true);
  settlement.resolve({ basis: "authored", outcomes: [] });
  expect(await pending).toEqual({ status: "cancelled" });
  expect(run).toHaveBeenCalledTimes(1);
  expect(open.mock.results[0].value.close).toHaveBeenCalledOnce();
  expect(await compare({ ...input, from: input.through })).toMatchObject({
    status: "compared",
    weeks: [
      {
        status: "not_computed",
        total: null,
        percentage: null,
        gaps: expect.arrayContaining([
          expect.objectContaining({ reason: "execution_failed" }),
        ]),
      },
    ],
  });
  expect(open).toHaveBeenCalledTimes(2);
});

it("bounds cumulative work, leaving weeks that miss the budget uncomputed rather than zero", async () => {
  const session = snapshot();
  let wall = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => wall);
  const run = vi.fn<KpiMeasurementExecution["run"]>(
    async (_recipes, _window, bound) => {
      expect(bound?.deadline).toBe(21000);
      wall = 21000;
      return { basis: "authored", outcomes: [] };
    },
  );
  const compare = createKpiComparison(
    () => session,
    { run },
    () => now,
  );
  const result = await compare({ ...input, from: week(12), period: "6m" });
  expect(result.status).toBe("compared");
  if (result.status !== "compared") throw new Error("Comparison not computed");
  expect(result.weeks).toHaveLength(12);
  expect(
    result.weeks.every(
      ({ status, total, percentage, gaps }) =>
        status === "not_computed" &&
        total === null &&
        percentage === null &&
        gaps.length === 0,
    ),
  ).toBe(true);
  expect(run).toHaveBeenCalledOnce();
  expect(session.close).toHaveBeenCalledOnce();
});
