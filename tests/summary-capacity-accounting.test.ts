import { CONVERSATION_INPUT_LIMIT } from "./expected-quality-inputs";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { migrateDatabase } from "@/lib/db/migrations";
import {
  summaryStorage as storage,
  noteSummaryActivity,
} from "@/lib/db/summary-storage";
import { conversationHistory as history } from "@/lib/db/conversation-history";
import { SUMMARY_MODEL_CONTEXT } from "@/lib/memory/summary-policy";
import { conversationInputLimit } from "@/lib/chat/conversation-replay";
import { removeSizeAwareSummaryFixtureSchema } from "./conversation-migration-fixture";

let db: Database.Database;
vi.mock("@/lib/db/connection", () => ({ getDatabase: () => db }));
beforeEach(() => {
  db = new Database(":memory:");
  migrateDatabase(db);
});
afterEach(() => db.close());

it("adds only measured memory to the existing whole-request allocation, keeping output/safety finite", () => {
  expect(conversationInputLimit()).toBe(CONVERSATION_INPUT_LIMIT);
  expect(conversationInputLimit(24000)).toBe(CONVERSATION_INPUT_LIMIT + 24000);
  expect(conversationInputLimit(SUMMARY_MODEL_CONTEXT)).toBe(
    SUMMARY_MODEL_CONTEXT - 4096 - 1639,
  );
  for (const invalid of [-1, 1.5, NaN, SUMMARY_MODEL_CONTEXT + 1])
    expect(() => conversationInputLimit(invalid)).toThrow("accounting_invalid");
});

it("admits one small completed activity after two seconds and records usage without a USD reservation", () => {
  const now = new Date(2026, 10, 3, 12).getTime();
  storage.configure(true, "gpt-6-luna", 20000);
  const turn = history.admit("small", "I prefer short weekdays.");
  history.complete(turn.admission, { content: "Noted.", grounding: null });
  noteSummaryActivity(now);
  expect(storage.admit(now + 1999, "early")).toBeNull();
  const batch = storage.admit(now + 2000, "due")!;
  expect(batch.sources).toHaveLength(1);
  expect(storage.reserve(batch, now + 2000)).toBe(true);
  expect(storage.status(now).attemptsToday).toBe(1);
  const attempt = db.prepare(
    "select reserved,reserved_usd,spend_day,price_basis,usage_json from summary_attempt where job_id=?",
  );
  const reservation = {
    reserved: 1,
    reserved_usd: null,
    spend_day: "2026-11-03",
    price_basis:
      "luna-standard-2026-11-04/usd-per-million:0.10-input,0.50-output;reserve:0.25-input",
  };
  expect(attempt.get(batch.jobId)).toEqual({
    ...reservation,
    usage_json: null,
  });
  storage.usage(batch, { input: 1000, output: 2000, cached: null });
  storage.fail(batch, "summary_invalid_output", now + 2001);
  expect(attempt.get(batch.jobId)).toEqual({
    ...reservation,
    usage_json: JSON.stringify({ input: 1000, output: 2000, cached: null }),
  });
  expect(db.prepare("select * from summary_spend").all()).toEqual([
    { day: "2026-11-03", attempts: 1, reserved_usd: 0 },
  ]);
  expect(storage.admit(now + 100000, "no-blind-retry")).toBeNull();
});

it("rehearses20→24 preserving old attempts/spend/unknown effects while explicitly invalidating incompatible derived pins", async () => {
  removeSizeAwareSummaryFixtureSchema(db);
  db.exec("update app_metadata set value='20' where key='schema_version'");
  db.exec(`insert into summary_attempt(job_id,started_at,outcome,reserved,source_ids_json,upper_event,prior_revision,privacy_generation,control_generation)
    values('old-unknown',1,'interrupted',1,'[]',0,0,0,0);
    insert into summary_spend values('2026-11-03',1,0.01);
    insert into conversation values('preserved','Original',1,1,1);
    insert into conversation_summary_pin(conversation_id,payload,seal) values('preserved','null','historical-seal');`);
  const old = db.prepare("select * from summary_attempt").get();
  const pin = db.prepare("select * from conversation_summary_pin").get();
  const spend = db.prepare("select * from summary_spend").get();
  const original = db.serialize();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "summary21-online-")));
  const path = join(root, "copy.sqlite");
  await db.backup(path);
  const copy = new Database(path);
  try {
    migrateDatabase(copy);
    expect(
      copy
        .prepare(
          "select reserved_usd,spend_day,price_basis from summary_attempt",
        )
        .get(),
    ).toEqual({
      reserved_usd: 0.01,
      spend_day: null,
      price_basis: "legacy-flat-reservation",
    });
    expect(copy.prepare("select * from summary_attempt").get()).toMatchObject(
      old as object,
    );
    expect(
      copy.prepare("select * from conversation_summary_pin").get(),
    ).toEqual({
      ...(pin as object),
      format_version: 2,
      payload: "null",
      seal: "",
      reason: "format-transition",
    });
    expect(copy.prepare("select * from summary_spend").get()).toEqual(spend);
    const after = copy.serialize();
    migrateDatabase(copy);
    expect(copy.serialize().equals(after)).toBe(true);
    expect(copy.pragma("integrity_check", { simple: true })).toBe("ok");
    const reopened = new Database(path);
    try {
      expect(
        reopened.prepare("select reserved_usd from summary_attempt").get(),
      ).toEqual({ reserved_usd: 0.01 });
    } finally {
      reopened.close();
    }
    expect(db.serialize().equals(original)).toBe(true);
  } finally {
    copy.close();
    rmSync(root, { recursive: true, force: true });
  }
});
