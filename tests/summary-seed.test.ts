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
import { afterEach, expect, it } from "vitest";
import { populate, verify } from "../scripts/desktop/smoke_recipe";
import {
  integrationChildTimeoutMs,
  integrationTimeoutMs,
} from "./test-timeouts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
it.each(["keyless", "diagnostics"])(
  "finite %s producer seed uses current production completion/eligibility on only a stopped private run and refuses replay",
  (mode) => {
    const task = mode === "diagnostics" ? "T0343" : "T0270";
    const completed = 4;
    const base = realpathSync(mkdtempSync(join(tmpdir(), "summary-seed-")));
    roots.push(base);
    const id = randomUUID(),
      root = join(base, `ordinary-${id}`);
    mkdirSync(root, { mode: 0o700 });
    writeFileSync(join(root, "owner"), id, { mode: 0o600 });
    const path = join(root, "trainer.sqlite");
    const db = new Database(path);
    populate(db, "2026-11-03");
    verify(db, "synthetic");
    const originalMessages = (
      db.prepare("select count(*) as n from message").get() as { n: number }
    ).n;
    db.close();
    chmodSync(path, 0o600);
    const command = [
      "--import",
      "tsx",
      "scripts/desktop/summary_seed.ts",
      root,
      ...(mode === "keyless" ? [] : [mode]),
    ];
    const result = JSON.parse(
      execFileSync(process.execPath, command, {
        encoding: "utf8",
        timeout: integrationChildTimeoutMs,
      }),
    );
    expect(result).toMatchObject({
      task,
      runId: id,
      completed,
      incomplete: 1,
      providerCalls: 0,
      schema: LATEST_SCHEMA_VERSION,
      variant: mode === "diagnostics" ? "keyless-diagnostics" : "keyless",
    });
    const seeded = new Database(path, { readonly: true });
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
      n: originalMessages + completed * 2 + 1,
    });
    if (mode === "diagnostics") {
      expect(
        seeded.prepare("select reason,retry_at from summary_control").get(),
      ).toEqual({
        reason: "summary_provider_failure",
        retry_at: Number.MAX_SAFE_INTEGER,
      });
      const row = seeded
        .prepare("select outcome,reserved,usage_json from summary_attempt")
        .get() as { outcome: string; reserved: number; usage_json: string };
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
    seeded.close();
    const before = readFileSync(path);
    const replay = spawnSync(process.execPath, command, {
      encoding: "utf8",
      timeout: integrationChildTimeoutMs,
    });
    expect(replay.error).toBeUndefined();
    expect(replay.signal).toBeNull();
    expect(replay.status).toBe(1);
    expect(readFileSync(path)).toEqual(before);
  },
  integrationTimeoutMs,
);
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
