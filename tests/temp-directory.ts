import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, onTestFinished } from "vitest";
import { releaseDatabaseWritersForProcessExit } from "../src/lib/db/writer-ownership";

function createDirectory(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function testTempDirectory(prefix: string): string {
  const directory = createDirectory(prefix);
  onTestFinished(() => {
    releaseDatabaseWritersForProcessExit();
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

export function fileTempDirectory(
  prefix: string,
  beforeRemove?: () => void,
): string {
  const directory = createDirectory(prefix);
  afterAll(() => {
    beforeRemove?.();
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}
