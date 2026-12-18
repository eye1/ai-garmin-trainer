import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { getOptionalEnv } from "@/lib/env";
import { getDatabase } from "@/lib/db/connection";
import type {
  KpiMeasurementExecution,
  KpiMeasurementRun,
  KpiMeasurementWindow,
  KpiRecipeOutcome,
} from "@/lib/weekly/kpi-contracts";
import { ANALYTICAL_SCHEMA } from "./schema";
import { validateRecipeSql } from "./policy";

const RECIPE_LIMITS = {
  recipeMs: 2000,
  totalMs: 8000,
  heapMb: 64,
  sqliteHeapBytes: 64 * 1024 * 1024,
  outputBytes: 64 * 1024,
  basisRows: 2000,
};

function allowedViews(): string[] {
  return Object.values(ANALYTICAL_SCHEMA)
    .filter((table) => table.name !== "activity_calculated_grade")
    .map(
      (table) =>
        `create temp view ${table.name} as select ${table.columns.map((column) => column.name).join(", ")} from main.${table.name}`,
    );
}

const BASIS_SQL = [
  "select id, finished_at from main.sync_run where status = 'completed' order by finished_at desc, id desc limit 1",
  `select * from main.activity where started_at >= :week_start_ms and started_at < :week_end_ms order by garmin_id limit ${RECIPE_LIMITS.basisRows}`,
  `select * from main.daily_health where date >= :week_start_date and date <= :week_last_date order by date limit ${RECIPE_LIMITS.basisRows}`,
  ...[
    "daily_sleep_detail",
    "daily_sleep_score_component",
    "daily_hrv_detail",
    "vo2_max_reading",
    "daily_body_battery",
    "body_battery_event",
    "daily_stress",
  ].map(
    (table) =>
      `select * from main.${table} where date >= :week_start_date and date <= :week_last_date order by 1, 2 limit ${RECIPE_LIMITS.basisRows}`,
  ),
  ...[
    "activity_extra_metrics",
    "activity_split_summary",
    "activity_lap_hr_zone_time",
  ].map(
    (table) =>
      `select c.* from main.${table} c join main.activity a on a.garmin_id = c.garmin_id where a.started_at >= :week_start_ms and a.started_at < :week_end_ms order by 1, 2, 3 limit ${RECIPE_LIMITS.basisRows}`,
  ),
];

BASIS_SQL.push(
  `select s.* from main.activity_snow_split s join main.activity a on a.garmin_id=s.garmin_id where a.started_at >= :week_start_ms and a.started_at < :week_end_ms order by s.garmin_id, s.split_key`,
  `select c.* from main.garmin_data_coverage c join main.activity a on c.subject_type='activity' and a.garmin_id=c.subject_id where a.started_at >= :week_start_ms and a.started_at < :week_end_ms order by c.data_group, c.subject_id`,
);

const dailyCoverageGroup: Record<string, string> = {
  daily_sleep_detail: "sleep",
  daily_sleep_score_component: "sleep",
  daily_hrv_detail: "hrv",
  vo2_max_reading: "vo2_max",
  daily_body_battery: "body_battery",
  body_battery_event: "body_battery",
  daily_stress: "stress",
};

function comparisonSources(sql: string) {
  const tokens = new Set(
    sql
      .toLowerCase()
      .replace(/'(?:[^']|'')*'/g, "")
      .match(/[a-z_][a-z0-9_]*/g),
  );
  return Object.values(ANALYTICAL_SCHEMA).flatMap(({ name, columns }) => {
    if (
      !tokens.has(name) ||
      name === "garmin_data_coverage" ||
      name === "activity_calculated_grade"
    )
      return [];
    const activityWindow =
      "a.started_at >= :week_start_ms and a.started_at < :week_end_ms";
    const query =
      name === "activity"
        ? `select 1 from main.activity a where ${activityWindow} limit 1`
        : columns.some(({ name }) => name === "garmin_id")
          ? `select 1 from main.activity a join main.${name} e using (garmin_id) where ${activityWindow} limit 1`
          : columns.some(({ name }) => name === "date")
            ? `select 1 from main.${name} where date between :week_start_date and :week_last_date${name === "daily_health" ? " and availability != 'missing'" : ""} limit 1`
            : null;
    return [{ name, query, emptyGroup: dailyCoverageGroup[name] }];
  });
}

const CHILD = String.raw`
const { Worker } = require("node:worker_threads");
const { createHash } = require("node:crypto");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const job = JSON.parse(input);
  new Worker("const { workerData: w } = require('node:worker_threads'); const t = performance.now(); setInterval(() => { if (process.ppid !== w.parent || performance.now() - t > w.ms) process.kill(process.pid, 'SIGKILL'); }, 50);", { eval: true, workerData: { parent: process.ppid, ms: job.totalMs } }).unref();
  const write = (value) => process.stdout.write(JSON.stringify(value) + "\n");
  const Database = require("better-sqlite3");
  const db = new Database(job.path, { readonly: true, fileMustExist: true, timeout: 750 });
  db.pragma("hard_heap_limit = " + job.sqliteHeapBytes);
  for (const view of job.views) db.exec(view);
  db.pragma("query_only = ON");
  db.exec("BEGIN");
  const hash = createHash("sha256");
  for (const sql of job.basis) hash.update(JSON.stringify(db.prepare(sql).safeIntegers(false).all(job.basisParams)));
  write({ basis: hash.digest("hex") });
  const empty = job.comparison ? new Set(db.prepare("select data_group from main.garmin_data_coverage where subject_type = 'date' and subject_id between :week_start_date and :week_last_date and status = 'empty' group by data_group having count(*) = 7").all(job.basisParams).map((row) => row.data_group)) : null;
  const recorded = new Map();
  function evidence(sources) {
    if (!sources) return undefined;
    for (const { name, query } of sources) {
      if (!recorded.has(name)) recorded.set(name, !!(query && db.prepare(query).get(job.basisParams)));
    }
    return {
      recorded: sources.some(({ name }) => recorded.get(name)),
      knownEmpty: sources.length > 0 && sources.every(({ name, emptyGroup }) => !recorded.get(name) && empty.has(emptyGroup)),
    };
  }
  for (const [index, recipe] of job.recipes.entries()) {
    write({ start: index });
    try {
      const statement = db.prepare(recipe.sql);
      if (!statement.reader) throw new Error("not_a_query");
      statement.safeIntegers(false);
      const columns = statement.columns().map((column) => column.name);
      const expected = [...recipe.tracks].sort().join(",");
      const named = columns.filter((name) => name !== "missing_source");
      if (new Set(columns).size !== columns.length || [...named].sort().join(",") !== expected) {
        write({ index, failed: "column_mismatch" });
        continue;
      }
      const rows = [];
      for (const row of statement.iterate(job.params)) {
        rows.push(row);
        if (rows.length > 1) break;
      }
      if (rows.length !== 1) {
        write({ index, failed: rows.length ? "multiple_rows" : "no_row" });
        continue;
      }
      const row = rows[0];
      const cells = columns.map((name) => row[name]);
      if (cells.some((value) => value !== null && (typeof value !== "number" || !Number.isFinite(value)))) {
        write({ index, failed: "non_numeric" });
        continue;
      }
      const values = {};
      for (const name of named) values[name] = row[name];
      write({ index, values, incomplete: typeof row.missing_source === "number" && row.missing_source > 0, comparisonEvidence: evidence(recipe.sources) });
    } catch (error) {
      const message = String(error && error.message);
      write({ index, failed: /no such column/i.test(message) ? "unknown_column" : /no such table/i.test(message) ? "unknown_table" : /syntax/i.test(message) ? "syntax_error" : /memory/i.test(message) ? "resource_limit" : "sql_error" });
    }
  }
  db.exec("COMMIT");
  db.close();
  write({ done: true });
  process.exit(0);
});
`;

type ChildLine = {
  basis?: string;
  comparisonEvidence?: { recorded: boolean; knownEmpty: boolean };
  start?: number;
  index?: number;
  values?: Record<string, number | null>;
  incomplete?: boolean;
  failed?: string;
  done?: boolean;
};
type Recipe = Parameters<KpiMeasurementExecution["run"]>[0][number];

function civil(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(ms);
}
function basisParams(window: KpiMeasurementWindow) {
  return {
    week_start_ms: window.startMs,
    week_end_ms: window.endMs,
    week_start_date: window.weekStart,
    week_last_date: civil(window.endMs - 1, window.timeZone),
  };
}

function runChild(
  path: string,
  recipes: Recipe[],
  window: KpiMeasurementWindow,
  deadline: number,
  comparison?: { signal?: AbortSignal },
): Promise<{ lines: ChildLine[]; stuck: number | null; crashed: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [`--max-old-space-size=${RECIPE_LIMITS.heapMb}`, "-e", CHILD],
      {
        cwd: process.cwd(),
        env: {} as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    const lines: ChildLine[] = [];
    let buffer = "";
    let bytes = 0;
    let current: number | null = null;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (crashed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      comparison?.signal?.removeEventListener("abort", cancel);
      if (child.exitCode === null) child.kill("SIGKILL");
      resolve({ lines, stuck: current, crashed });
    };
    const cancel = () => finish(true);
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => finish(true),
        Math.max(
          1,
          Math.min(
            RECIPE_LIMITS.recipeMs + (current === null ? 1000 : 0),
            deadline - performance.now(),
          ),
        ),
      );
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      bytes += chunk.length;
      if (bytes > RECIPE_LIMITS.outputBytes) return finish(true);
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = JSON.parse(buffer.slice(0, newline)) as ChildLine;
        buffer = buffer.slice(newline + 1);
        lines.push(line);
        if (line.start !== undefined) {
          current = line.start;
          arm();
        } else if (line.index !== undefined) current = null;
        if (line.done) return finish(false);
        newline = buffer.indexOf("\n");
      }
    });
    child.on("error", () => finish(true));
    child.on("exit", () => finish(true));
    child.stdin.on("error", () => finish(true));
    comparison?.signal?.addEventListener("abort", cancel, { once: true });
    if (comparison?.signal?.aborted) return cancel();
    arm();
    child.stdin.end(
      JSON.stringify({
        path,
        views: allowedViews(),
        basis: BASIS_SQL,
        basisParams: basisParams(window),
        params: { week_start_ms: window.startMs, week_end_ms: window.endMs },
        recipes: recipes.map(({ sql, tracks }) => ({
          sql: sql.trim().replace(/;$/, ""),
          tracks: tracks.map((track) => track.key),
          sources: comparison ? comparisonSources(sql) : undefined,
        })),
        totalMs: Math.max(1, deadline - performance.now()),
        comparison: Boolean(comparison),
        sqliteHeapBytes: RECIPE_LIMITS.sqliteHeapBytes,
      }),
    );
  });
}

export function createKpiRecipeExecution(): KpiMeasurementExecution {
  return {
    async run(recipes, window, comparison) {
      const deadline = Math.min(
        performance.now() + RECIPE_LIMITS.totalMs,
        comparison?.deadline ?? Infinity,
      );
      const outcomes = new Map<string, KpiRecipeOutcome>();
      let pending = recipes.filter((recipe) => {
        const admission = validateRecipeSql(recipe.sql);
        if (!admission.ok)
          outcomes.set(recipe.conceptId, {
            conceptId: recipe.conceptId,
            status: "failed",
            reason: admission.reason,
          });
        return admission.ok;
      });
      let basis = "";
      const path = getOptionalEnv().DATABASE_PATH;
      while (pending.length && !comparison?.signal?.aborted) {
        if (performance.now() >= deadline) {
          for (const recipe of pending)
            outcomes.set(recipe.conceptId, {
              conceptId: recipe.conceptId,
              status: "failed",
              reason: "timeout",
            });
          break;
        }
        const result = await runChild(
          path,
          pending,
          window,
          deadline,
          comparison,
        );
        basis = result.lines.find((line) => line.basis)?.basis ?? "";
        if (!result.crashed) {
          for (const line of result.lines) {
            if (line.index === undefined) continue;
            const recipe = pending[line.index];
            outcomes.set(
              recipe.conceptId,
              line.failed
                ? {
                    conceptId: recipe.conceptId,
                    status: "failed",
                    reason: line.failed,
                  }
                : {
                    conceptId: recipe.conceptId,
                    status: line.incomplete ? "incomplete" : "measured",
                    values: line.values ?? {},
                    ...(line.comparisonEvidence
                      ? { comparisonEvidence: line.comparisonEvidence }
                      : {}),
                  },
            );
          }
          break;
        }
        const culprit = result.stuck;
        if (culprit === null) {
          for (const recipe of pending)
            outcomes.set(recipe.conceptId, {
              conceptId: recipe.conceptId,
              status: "failed",
              reason: "execution_unavailable",
            });
          break;
        }
        outcomes.set(pending[culprit].conceptId, {
          conceptId: pending[culprit].conceptId,
          status: "failed",
          reason: "resource_limit",
        });
        pending = pending.filter((_, index) => index !== culprit);
      }
      return {
        basis,
        outcomes: recipes.map(
          (recipe) =>
            outcomes.get(recipe.conceptId) ?? {
              conceptId: recipe.conceptId,
              status: "failed",
              reason: "execution_unavailable",
            },
        ),
      } satisfies KpiMeasurementRun;
    },
    observeInputChanges() {
      const observer = new Database(getOptionalEnv().DATABASE_PATH, {
        readonly: true,
        fileMustExist: true,
        timeout: 750,
      });
      try {
        const version = observer.pragma("data_version", { simple: true });
        return {
          changed: () =>
            observer.pragma("data_version", { simple: true }) !== version,
          close: () => observer.close(),
        };
      } catch (error) {
        observer.close();
        throw error;
      }
    },
    basis(window) {
      getDatabase();
      const db = new Database(getOptionalEnv().DATABASE_PATH, {
        readonly: true,
        fileMustExist: true,
        timeout: 750,
      });
      try {
        const hash = createHash("sha256");
        const params = basisParams(window);
        for (const sql of BASIS_SQL)
          hash.update(
            JSON.stringify(db.prepare(sql).safeIntegers(false).all(params)),
          );
        return hash.digest("hex");
      } finally {
        db.close();
      }
    },
  };
}
