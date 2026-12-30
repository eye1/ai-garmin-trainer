import Database from "better-sqlite3";
import { LATEST_SCHEMA_VERSION } from "@/lib/db/migrations";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { populate, verify } from "../scripts/desktop/smoke_recipe";
import { seedSummary } from "../scripts/desktop/summary_seed";
import {
  integrationChildTimeoutMs,
  integrationTimeoutMs,
} from "./test-timeouts";

let directDb: Database.Database | undefined;
vi.mock("@/lib/db/connection", () => ({
  getDatabase: () => {
    if (!directDb || directDb.name !== process.env.DATABASE_PATH)
      throw new Error("Seed must use its own test database");
    return directDb;
  },
}));

const roots: string[] = [];
afterEach(() => {
  directDb?.close();
  directDb = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function freshRun() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "summary-seed-")));
  roots.push(base);
  const id = randomUUID();
  const root = join(base, `ordinary-${id}`);
  mkdirSync(root, { mode: 0o700 });
  writeFileSync(join(root, "owner"), id, { mode: 0o600 });
  const path = join(root, "trainer.sqlite");
  const db = new Database(path);
  try {
    populate(db, "2026-11-03");
    verify(db, "synthetic");
    const originalMessages = (
      db.prepare("select count(*) as n from message").get() as { n: number }
    ).n;
    chmodSync(path, 0o600);
    return { id, root, path, originalMessages };
  } finally {
    db.close();
  }
}

function expectSeededRun(
  run: ReturnType<typeof freshRun>,
  result: unknown,
  diagnostics: boolean,
) {
  const completed = 4;
  expect(result).toMatchObject({
    task: diagnostics ? "T0343" : "T0270",
    runId: run.id,
    completed,
    incomplete: 1,
    providerCalls: 0,
    schema: LATEST_SCHEMA_VERSION,
    variant: diagnostics ? "keyless-diagnostics" : "keyless",
  });
  const seeded = new Database(run.path, { readonly: true });
  try {
    expect(
      seeded
        .prepare(
          "select count(*) as n from conversation_turn where summary_eligible=1",
        )
        .get(),
    ).toEqual({ n: completed });
    expect(
      seeded.prepare("select count(*) as n from conversation_completion").get(),
    ).toEqual({ n: completed });
    expect(seeded.prepare("select count(*) as n from message").get()).toEqual({
      n: run.originalMessages + completed * 2 + 1,
    });
    if (diagnostics) {
      const control = seeded
        .prepare("select reason,retry_at from summary_control")
        .get() as {
        reason: string;
        retry_at: number;
      };
      const row = seeded
        .prepare(
          "select outcome,reserved,usage_json,finished_at from summary_attempt",
        )
        .get() as {
        outcome: string;
        reserved: number;
        usage_json: string;
        finished_at: number;
      };
      expect(control.reason).toBe("summary_provider_failure");
      expect(control.retry_at - row.finished_at).toBe(86_400_000);
      expect(row.outcome).toBe("summary_provider_failure");
      expect(row.reserved).toBe(0);
      expect(JSON.parse(row.usage_json)).toMatchObject({
        providerFailure: {
          category: "incomplete_sdk_decoding",
          stage: "sdk_decode",
          dropped: [
            { kind: "response.output_item.added", count: 1 },
            { kind: "response.output_item.done", count: 1 },
          ],
        },
      });
      expect(JSON.parse(row.usage_json)).not.toHaveProperty("input");
    }
  } finally {
    seeded.close();
  }
}

it(
  "finite keyless producer seed uses current production completion/eligibility on only a stopped private run and refuses replay",
  () => {
    const run = freshRun();
    const command = [
      "--import",
      "tsx",
      "scripts/desktop/summary_seed.ts",
      run.root,
    ];
    const result = JSON.parse(
      execFileSync(process.execPath, command, {
        encoding: "utf8",
        timeout: integrationChildTimeoutMs,
      }),
    );
    expectSeededRun(run, result, false);
    const before = readFileSync(run.path);
    const replay = spawnSync(process.execPath, command, {
      encoding: "utf8",
      timeout: integrationChildTimeoutMs,
    });
    expect(replay.error).toBeUndefined();
    expect(replay.signal).toBeNull();
    expect(replay.status).toBe(1);
    expect(readFileSync(run.path).equals(before)).toBe(true);
  },
  integrationTimeoutMs,
);

it("finite diagnostics producer seed uses current production completion/eligibility on only a stopped private run and refuses replay", () => {
  const run = freshRun();
  directDb = new Database(run.path, { fileMustExist: true });
  vi.stubEnv("DATABASE_PATH", process.env.DATABASE_PATH);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(Atomics, "wait").mockImplementation(
    (_array, _index, _value, ms = 0) => {
      vi.setSystemTime(Date.now() + ms);
      return "timed-out";
    },
  );

  expectSeededRun(run, seedSummary(run.root, true), true);
  const before = readFileSync(run.path);
  expect(() => seedSummary(run.root, true)).toThrow(
    "never migrate or replay seed",
  );
  expect(readFileSync(run.path).equals(before)).toBe(true);
});

it("finite recipe refuses nonempty/enabled global memory instead of treating it as an authorized input", () => {
  const db = new Database(":memory:");
  try {
    populate(db, "2026-11-03");
    verify(db, "synthetic");
    db.prepare("update summary_control set enabled=1").run();
    expect(() => verify(db, "synthetic")).toThrow("empty, disabled");
  } finally {
    db.close();
  }
});
