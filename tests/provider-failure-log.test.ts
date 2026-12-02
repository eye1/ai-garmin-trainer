import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  pruneProviderFailureLog,
  recordProviderFailure,
  type ProviderFailureRecord,
} from "@/lib/diagnostics/failure-log";
import { transientProviderFailure } from "@/lib/diagnostics/provider-failure";

const FAILURE_LOG_LIMIT_BYTES = 512 * 1024;
const FAILURE_LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
let dir: string;
const now = Date.parse("2026-12-02T12:00:00.000Z");
const record: ProviderFailureRecord = {
  purpose: "summary",
  failure: {
    category: "http_503",
    stage: "upstream_request",
    status: 503,
    elapsedMs: 9200,
    requestId: "req_abc",
    responseCorrelation: {
      source: "response.created",
      id: "resp_67bd65392a088191a3b802a61f4fba14",
    },
  },
  provider: "chatgpt",
  modelId: "gpt-6.1-terra",
  attempt: 2,
  outcome: "retry_scheduled",
};
beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), "trainer-failure-log-")), "diag");
  mkdirSync(dir, { mode: 0o700 });
  vi.stubEnv("TRAINER_DIAGNOSTICS_DIR", dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const file = () => join(dir, "provider-failures.jsonl");
const lines = (path = file()) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("provider failure diagnostics file", () => {
  it("writes exactly the allowlisted fields as an owner-only file", () => {
    recordProviderFailure(record, now);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(lines()).toEqual([
      {
        at: "2026-12-02T12:00:00.000Z",
        purpose: "summary",
        stage: "upstream_request",
        category: "http_503",
        status: 503,
        requestId: "req_abc",
        responseId: "resp_67bd65392a088191a3b802a61f4fba14",
        elapsedMs: 9200,
        provider: "chatgpt",
        modelId: "gpt-6.1-terra",
        attempt: 2,
        outcome: "retry_scheduled",
      },
    ]);
  });

  it("never copies raw error text, prompts, paths or unknown fields", () => {
    recordProviderFailure(
      {
        ...record,
        failure: {
          category: "private raw error sentinel",
          stage: "upstream_request",
          requestId: "private value with spaces",
          extra: "/Users/private/path",
          message: "private prompt sentinel",
        } as unknown as ProviderFailureRecord["failure"],
        provider: "private-provider",
        modelId: "bad model\nwith newline",
      },
      now,
    );
    expect(readFileSync(file(), "utf8")).not.toMatch(/private|Users|newline/);
    expect(lines()[0]).toEqual({
      at: "2026-12-02T12:00:00.000Z",
      purpose: "summary",
      stage: "upstream_request",
      category: "request_failed",
      provider: "unknown",
      attempt: 2,
      outcome: "retry_scheduled",
    });
  });

  it("rotates to one .1 file at 512 KiB, keeping two files at most", () => {
    recordProviderFailure(record, now);
    const size = statSync(file()).size;
    const count = Math.ceil(FAILURE_LOG_LIMIT_BYTES / size) + 5;
    for (let n = 1; n < count; n++) recordProviderFailure(record, now);
    expect(statSync(file()).size).toBeLessThanOrEqual(FAILURE_LOG_LIMIT_BYTES);
    expect(statSync(`${file()}.1`).size).toBeLessThanOrEqual(
      FAILURE_LOG_LIMIT_BYTES,
    );
    expect(lines().length + lines(`${file()}.1`).length).toBe(count);
    for (let n = 0; n < count; n++) recordProviderFailure(record, now);
    expect(existsSync(`${file()}.2`)).toBe(false);
  });

  it("prunes records older than 30 days at startup and drops malformed lines", () => {
    recordProviderFailure(record, now - FAILURE_LOG_RETENTION_MS - 1);
    recordProviderFailure(record, now - 1000);
    writeFileSync(file(), "not json\n", { flag: "a" });
    pruneProviderFailureLog(now);
    expect(lines().map((line) => line.at)).toEqual([
      new Date(now - 1000).toISOString(),
    ]);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    pruneProviderFailureLog(now + FAILURE_LOG_RETENTION_MS);
    expect(existsSync(file())).toBe(false);
  });

  it("refuses a symlinked or shared directory or file without following it and never throws", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const target = join(dir, "..", "elsewhere");
    mkdirSync(target, { mode: 0o700 });
    const link = join(dir, "..", "linked");
    symlinkSync(target, link);
    vi.stubEnv("TRAINER_DIAGNOSTICS_DIR", link);
    expect(() => recordProviderFailure(record, now)).not.toThrow();
    expect(existsSync(join(target, "provider-failures.jsonl"))).toBe(false);
    vi.stubEnv("TRAINER_DIAGNOSTICS_DIR", dir);
    symlinkSync(join(target, "victim"), file());
    expect(() => recordProviderFailure(record, now)).not.toThrow();
    expect(existsSync(join(target, "victim"))).toBe(false);
    const shared = join(dir, "..", "shared");
    mkdirSync(shared);
    chmodSync(shared, 0o755);
    vi.stubEnv("TRAINER_DIAGNOSTICS_DIR", shared);
    recordProviderFailure(record, now);
    expect(existsSync(join(shared, "provider-failures.jsonl"))).toBe(false);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(dir);
  });

  it("writes nothing without a native diagnostics directory", () => {
    vi.stubEnv("TRAINER_DIAGNOSTICS_DIR", "");
    recordProviderFailure(record, now);
    expect(existsSync(file())).toBe(false);
  });
});

describe("transient provider failure classification", () => {
  it.each([
    [undefined, true],
    [{ category: "http_503", stage: "upstream_request", status: 503 }, true],
    [{ category: "http_500", stage: "upstream_request", status: 500 }, true],
    [
      {
        category: "rate_limit_exceeded",
        stage: "upstream_request",
        status: 429,
      },
      true,
    ],
    [{ category: "http_408", stage: "upstream_request", status: 408 }, true],
    [{ category: "stream_interrupted", stage: "upstream_read" }, true],
    [{ category: "request_interrupted", stage: "upstream_request" }, true],
    [
      {
        category: "response_incomplete",
        stage: "stream_validation",
        status: 200,
      },
      true,
    ],
    [
      {
        category: "missing_completion",
        stage: "stream_validation",
        status: 200,
      },
      true,
    ],
    [{ category: "deadline_exceeded", stage: "generation" }, true],
    [{ category: "request_failed", stage: "generation" }, true],
    [{ category: "http_401", stage: "upstream_request", status: 401 }, false],
    [{ category: "http_403", stage: "upstream_request", status: 403 }, false],
    [{ category: "http_400", stage: "upstream_request", status: 400 }, false],
    [{ category: "http_404", stage: "upstream_request", status: 404 }, false],
    [
      {
        category: "insufficient_quota",
        stage: "upstream_request",
        status: 429,
      },
      false,
    ],
    [
      {
        category: "subscription_sharing_usage_limit_exceeded",
        stage: "stream_validation",
        status: 200,
      },
      false,
    ],
    [{ category: "connection_unavailable", stage: "native_credential" }, false],
    [{ category: "connection_invalidated", stage: "native_poll" }, false],
    [{ category: "admission_invalidated", stage: "local_admission" }, false],
    [{ category: "request_aborted", stage: "aborted" }, false],
    [
      {
        category: "unsupported_output",
        stage: "stream_validation",
        status: 200,
      },
      false,
    ],
    [
      { category: "incomplete_sdk_decoding", stage: "sdk_decode", status: 200 },
      false,
    ],
  ] as const)("%j → transient %s", (failure, expected) => {
    expect(transientProviderFailure(failure)).toBe(expected);
  });
});
