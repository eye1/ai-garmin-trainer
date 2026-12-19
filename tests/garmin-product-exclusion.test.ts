import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

function files(root: string): string[] {
  return readdirSync(root).flatMap((name) => {
    const path = join(root, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}
it("launches no child process from Garmin product code", () => {
  for (const path of files("src/lib/garmin"))
    expect(readFileSync(path, "utf8"), path).not.toMatch(
      /node:child_process|\bspawn\(|\bexecFile/,
    );
});

it("pins the Garmin FIT parser dependency", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    dependencies: Record<string, string>;
  };
  expect(pkg.dependencies["fit-file-parser"]).toBe("6.2.10");
});

it("gives the owned backend only system search directories", () => {
  const supervisor = readFileSync("src-tauri/src/supervisor.rs", "utf8");
  expect(supervisor).toContain(
    '.env("PATH", process_tree::search_path("/usr/bin:/bin"))',
  );
  expect(supervisor).not.toMatch(/homebrew|\/usr\/local\/bin/);
  expect(readFileSync("scripts/desktop/config.ts", "utf8")).not.toMatch(
    /homebrew|\/usr\/local\/bin|\.local\/bin|\.cargo/,
  );
});
