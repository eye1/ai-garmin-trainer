import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import type { ProviderFailureDiagnostic } from "../ai/debug-types";
import { safeFailureDiagnostic } from "./provider-failure";
import { noteLocalFailure } from "./local-failure";

const FILE = "provider-failures.jsonl";
const ROTATED = `${FILE}.1`;
const FAILURE_LOG_LIMIT_BYTES = 512 * 1024;
const FAILURE_LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const PROVIDERS = new Set([
  "chatgpt",
  "openai",
  "anthropic",
  "openrouter",
  "deepseek",
  "ollama",
]);
const OUTCOMES = new Set(["retry_scheduled", "parked", "excerpt_kept"]);

export type ProviderFailureRecord = {
  purpose: "title" | "summary";
  failure: ProviderFailureDiagnostic | undefined;
  provider: string;
  modelId: string;
  attempt: number;
  outcome: "retry_scheduled" | "parked" | "excerpt_kept";
};

function directory(): string | null {
  const dir = process.env.TRAINER_DIAGNOSTICS_DIR;
  return dir && isAbsolute(dir) && dir.length <= 4096 ? dir : null;
}

function privateDirectory(dir: string): void {
  const info = lstatSync(dir);
  if (
    !info.isDirectory() ||
    (process.platform !== "win32" &&
      ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
  )
    throw new Error("diagnostics_directory_unsafe");
}

function openPrivate(path: string, flags: number): number {
  const fd = openSync(path, flags | NOFOLLOW, 0o600);
  const info = fstatSync(fd);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    (process.platform !== "win32" &&
      ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
  ) {
    closeSync(fd);
    throw new Error("diagnostics_file_unsafe");
  }
  return fd;
}

function readPrivate(path: string): string | null {
  let fd: number;
  try {
    fd = openPrivate(path, constants.O_RDONLY);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return null;
    throw error;
  }
  try {
    const size = Math.min(fstatSync(fd).size, 2 * FAILURE_LOG_LIMIT_BYTES);
    const buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const read = readSync(fd, buffer, offset, size - offset, offset);
      if (!read) break;
      offset += read;
    }
    return buffer.subarray(0, offset).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function prune(dir: string, name: string, now: number): void {
  const path = join(dir, name);
  const text = readPrivate(path);
  if (text === null) return;
  const kept = text.split("\n").filter((line) => {
    if (!line) return false;
    try {
      const at = Date.parse(
        (JSON.parse(line) as { at?: unknown }).at as string,
      );
      return Number.isFinite(at) && now - at <= FAILURE_LOG_RETENTION_MS;
    } catch {
      return false;
    }
  });
  if (kept.length && kept.join("\n").length + 1 === text.length) return;
  if (!kept.length) {
    unlinkSync(path);
    return;
  }
  const stage = join(dir, `.${name}.${process.pid}.tmp`);
  const fd = openPrivate(
    stage,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
  );
  try {
    writeSync(fd, `${kept.join("\n")}\n`);
  } finally {
    closeSync(fd);
  }
  renameSync(stage, path);
}

export function pruneProviderFailureLog(now = Date.now()): void {
  const dir = directory();
  if (!dir) return;
  try {
    privateDirectory(dir);
    prune(dir, FILE, now);
    prune(dir, ROTATED, now);
  } catch (error) {
    noteLocalFailure("Prune provider failure diagnostics", error);
  }
}

function providerFailureLine(
  record: ProviderFailureRecord,
  now: number,
): string {
  const failure = safeFailureDiagnostic(record.failure);
  const modelId = /^[A-Za-z0-9._:/@+-]{1,128}$/.test(record.modelId)
    ? record.modelId
    : undefined;
  return `${JSON.stringify({
    at: new Date(now).toISOString(),
    purpose: record.purpose === "title" ? "title" : "summary",
    stage: failure?.stage ?? "generation",
    category: failure?.category ?? "request_failed",
    ...(failure?.status !== undefined ? { status: failure.status } : {}),
    ...(failure?.requestId ? { requestId: failure.requestId } : {}),
    ...(failure?.responseCorrelation
      ? { responseId: failure.responseCorrelation.id }
      : {}),
    ...(failure?.elapsedMs !== undefined
      ? { elapsedMs: failure.elapsedMs }
      : {}),
    provider: PROVIDERS.has(record.provider) ? record.provider : "unknown",
    ...(modelId ? { modelId } : {}),
    attempt:
      Number.isSafeInteger(record.attempt) && record.attempt > 0
        ? Math.min(record.attempt, 1000)
        : 1,
    outcome: OUTCOMES.has(record.outcome) ? record.outcome : "excerpt_kept",
  })}\n`;
}

export function recordProviderFailure(
  record: ProviderFailureRecord,
  now = Date.now(),
): void {
  const dir = directory();
  if (!dir) return;
  try {
    privateDirectory(dir);
    const line = providerFailureLine(record, now);
    const path = join(dir, FILE);
    let size = 0;
    try {
      size = lstatSync(path).size;
    } catch (error) {
      if ((error as { code?: unknown }).code !== "ENOENT") throw error;
    }
    if (size + Buffer.byteLength(line) > FAILURE_LOG_LIMIT_BYTES) {
      readPrivate(path);
      renameSync(path, join(dir, ROTATED));
      prune(dir, ROTATED, now);
    }
    const fd = openPrivate(
      path,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT,
    );
    try {
      writeSync(fd, line);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    noteLocalFailure("Record provider failure diagnostics", error);
  }
}
