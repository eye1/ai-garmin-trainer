import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repository = resolve(import.meta.dirname, "..");
const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: repository,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });

function walk(root: string, found: string[] = []) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) walk(path, found);
    else found.push(relative(repository, path));
  }
  return found;
}

describe("demo fixtures never ship", () => {
  it("marks the fixtures and demo tooling export-ignore", () => {
    const attributes = readFileSync(join(repository, ".gitattributes"), "utf8");
    expect(attributes).toContain("/demo-fixtures export-ignore");
    expect(attributes).toContain("/scripts/demo export-ignore");
    // check-attr does not inherit a directory pattern for files below it, so ask
    // about the directories themselves; the archive test proves the effect.
    const check = git(
      "check-attr",
      "export-ignore",
      "--",
      "demo-fixtures",
      "scripts/demo",
    );
    expect(check.trim().split("\n")).toEqual([
      "demo-fixtures: export-ignore: set",
      "scripts/demo: export-ignore: set",
    ]);
  });

  it("omits the fixtures from `git archive` of a tree that really contains them", () => {
    // A throwaway index holds HEAD plus the working-tree fixtures, so an
    // uncommitted checkout is checked exactly like a commit would be.
    const folder = mkdtempSync(join(tmpdir(), "demo-archive-"));
    const env = { ...process.env, GIT_INDEX_FILE: join(folder, "index") };
    const options = {
      cwd: repository,
      env,
      maxBuffer: 256 * 1024 * 1024,
    };
    const run = (args: string[]) => execFileSync("git", args, options);
    const text = (args: string[]) =>
      execFileSync("git", args, { ...options, encoding: "utf8" });
    run(["read-tree", "HEAD"]);
    run([
      "add",
      "-f",
      "--",
      ".gitattributes",
      "demo-fixtures",
      "scripts/demo",
      "tests/demo-fixtures.test.ts",
      "tests/demo-scenes.test.ts",
      "tests/demo-overlay.test.ts",
    ]);
    const tree = text(["write-tree"]).trim();
    // Non-vacuous: the tree holds the fixtures, tooling and the attribute file.
    const inTree = text(["ls-tree", "-r", "--name-only", tree]).split("\n");
    expect(inTree).toContain(
      "demo-fixtures/datasets/outbeat-demo/profile.json",
    );
    expect(inTree).toContain("scripts/demo/build.ts");
    expect(inTree).toContain("demo-fixtures/scenes/terrain-climb.json");
    expect(inTree).toContain("scripts/demo/run_scene.py");
    expect(inTree).toContain(
      "demo-fixtures/overlays/examples/synthetic-week.json",
    );
    expect(inTree).toContain("scripts/demo/overlay.ts");
    expect(inTree).toContain(".gitattributes");
    const archive = run(["archive", "--format=tar", tree]);
    const names = execFileSync("tar", ["-tf", "-"], {
      input: archive,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    }).split("\n");
    expect(names).toContain("package.json");
    expect(names.filter((name) => name.startsWith("demo-fixtures"))).toEqual(
      [],
    );
    expect(names.filter((name) => name.startsWith("scripts/demo"))).toEqual([]);
    // Overlay examples live under demo-fixtures and never reach an archive.
    expect(names.some((name) => name.includes("overlays/examples"))).toBe(
      false,
    );
    expect(names).not.toContain("tests/demo-fixtures.test.ts");
    expect(names).not.toContain("tests/demo-scenes.test.ts");
    expect(names).not.toContain("tests/demo-overlay.test.ts");
  });

  it("keeps fixture paths out of every packaged runtime input", () => {
    // Assembly copies only named inputs; assert that stays true for the sources
    // and that nothing under src/ or the shipped scripts reads a fixture.
    const assemble = readFileSync(
      join(repository, "scripts/desktop/assemble.mjs"),
      "utf8",
    );
    expect(assemble).not.toMatch(/demo-fixtures|scripts\/demo/);
    const shipped = walk(join(repository, "src")).filter((file) =>
      /\.(tsx?|mjs|js|json)$/.test(file),
    );
    for (const file of shipped)
      expect(readFileSync(join(repository, file), "utf8"), file).not.toMatch(
        /demo-fixtures|scripts\/demo/,
      );
    expect(
      readFileSync(join(repository, "next.config.ts"), "utf8"),
    ).not.toMatch(/demo/);
    expect(
      readFileSync(
        join(repository, "scripts/desktop/runtime-inputs.json"),
        "utf8",
      ),
    ).not.toMatch(/demo-fixtures/);
  });

  it("finds no fixture, scene or runner in a completed Next trace", () => {
    const next = join(repository, ".next");
    if (!existsSync(join(next, "next-server.js.nft.json"))) return; // Absent before next build.
    const manifests = walk(next).filter((file) => file.endsWith(".nft.json"));
    expect(manifests.length).toBeGreaterThan(0);
    for (const manifest of manifests) {
      const trace = JSON.parse(
        readFileSync(join(repository, manifest), "utf8"),
      ) as { files: string[] };
      expect(
        trace.files.filter((file) =>
          /(?:^|\/)(?:demo-fixtures|scripts\/demo)\//.test(
            resolve(repository, dirname(manifest), file).replaceAll("\\", "/"),
          ),
        ),
        manifest,
      ).toEqual([]);
    }
  });

  it("finds no fixture in assembled resources when a build exists", () => {
    const resources = join(repository, "src-tauri/resources");
    if (!existsSync(resources) || !statSync(resources).isDirectory()) return; // Absent before a build.
    const files = walk(resources);
    expect(files.length).toBeGreaterThan(0);
    expect(
      files.filter((file) =>
        /demo-fixtures|outbeat-demo|scripts\/demo/.test(file),
      ),
    ).toEqual([]);
    const provenance = JSON.parse(
      readFileSync(join(resources, "provenance.json"), "utf8"),
    );
    expect(JSON.stringify(provenance)).not.toMatch(/demo-fixtures/);
  });
});
