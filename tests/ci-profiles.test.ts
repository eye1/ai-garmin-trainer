import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import manifest from "../package.json";

const normalizeNewlines = (text: string) => text.replace(/\r\n/g, "\n");
const read = (name: string) =>
  normalizeNewlines(
    readFileSync(new URL(`../${name}`, import.meta.url), "utf8"),
  );

const rustVersion = read("rust-toolchain.toml").match(
  /^channel[ \t]*=[ \t]*"(\d+\.\d+\.\d+)"$/m,
)?.[1];
if (!rustVersion)
  throw new Error("Missing Rust release in rust-toolchain.toml");

const workflow = (name: string) => read(`.github/workflows/${name}.yml`);
const job = (yaml: string, name: string) =>
  yaml.split(`\n  ${name}:\n`)[1]?.split(/\n {2}[a-z0-9-]+:\n/)[0] ?? "";
const steps = (yaml: string) => yaml.split(/^ {6}- /m).slice(1);
const events = (yaml: string) =>
  yaml.split("on:\n")[1]?.split("\npermissions:")[0] ?? "";
const windowsTests = "./.github/workflows/windows-tests.yml";

describe("economical CI profiles", () => {
  it.each(["ci.yml", "nightly-macos.yml", "windows.yml", "windows-tests.yml"])(
    "uses the desktop Rust release in %s",
    (workflow) => {
      const yaml = read(`.github/workflows/${workflow}`);
      for (const pin of [
        /RUSTUP_TOOLCHAIN: (\S+)/g,
        /rustup toolchain install (\S+)/g,
      ]) {
        expect([...yaml.matchAll(pin)].map((match) => match[1])).toEqual([
          rustVersion,
        ]);
      }
      for (const [, componentToolchain] of yaml.matchAll(
        /--toolchain (\S+)/g,
      )) {
        expect(componentToolchain).toBe(rustVersion);
      }
    },
  );

  it.each([
    "ci",
    "nightly-macos",
    "nightly-windows",
    "windows",
    "windows-tests",
    "pages",
  ])("pins reviewed actions and limits permissions in %s", (name) => {
    const yaml = workflow(name);
    const actions = [...yaml.matchAll(/^\s*(?:- )?uses: ([^\s]+)/gm)].map(
      ([, action]) => action,
    );
    const pages = name === "pages";
    expect(actions.length).toBeGreaterThan(0);
    if (pages) expect(actions).toHaveLength(4);
    for (const action of actions) {
      if (
        ["windows", "nightly-windows"].includes(name) &&
        action === windowsTests
      )
        continue;
      if (
        name === "windows-tests" &&
        /^Swatinem\/rust-cache@[0-9a-f]{40}$/.test(action)
      )
        continue;
      expect(action).toMatch(
        pages
          ? /^actions\/(checkout|configure-pages|upload-pages-artifact|deploy-pages)@[0-9a-f]{40}$/
          : /^actions\/(checkout|setup-node|setup-python|upload-artifact|download-artifact)@[0-9a-f]{40}$/,
      );
    }
    expect(yaml).toMatch(/^permissions:\n {2}contents: read$/m);
    const checkouts = steps(yaml).filter((step) =>
      step.includes("uses: actions/checkout@"),
    );
    expect(checkouts.length).toBeGreaterThan(0);
    for (const checkout of checkouts)
      expect(checkout).toContain("persist-credentials: false");
    expect(yaml).not.toMatch(
      /\bsecrets(?:\.|\[)|write-all|pull_request_target/,
    );
    const writeScopes = /\b[\w-]+: +write\b/g;
    expect(yaml.match(writeScopes)?.sort() ?? []).toEqual(
      pages ? ["id-token: write", "pages: write"] : [],
    );
    if (pages)
      expect(job(yaml, "deploy").match(writeScopes)?.sort()).toEqual([
        "id-token: write",
        "pages: write",
      ]);
    const reader = name.startsWith("nightly-")
      ? "change-gate"
      : name === "windows"
        ? "verdict"
        : null;
    expect(yaml.match(/actions: read/g) ?? []).toHaveLength(reader ? 1 : 0);
    if (reader) expect(job(yaml, reader)).toContain("actions: read");
  });

  it("keeps installs locked and lint and format gates strict", () => {
    for (const name of ["ci", "nightly-macos", "windows", "windows-tests"]) {
      const yaml = workflow(name);
      expect(yaml).toMatch(/^ +(?:run: )?npm ci\b/m);
      if (name !== "ci")
        expect(yaml).toContain("cache-dependency-path: package-lock.json");
      if (name === "ci" || name === "nightly-macos") {
        expect(yaml).toContain(
          "--only-binary=:all: --no-deps -r scripts/python-quality-requirements.txt",
        );
      }
    }
    expect(read("scripts/python-quality-requirements.txt").trim()).toMatch(
      /^[\w.-]+==[\w.+!-]+(?:\n[\w.-]+==[\w.+!-]+)*$/,
    );
    expect(read("ruff.toml")).toContain(
      'select = ["F", "E4", "E7", "E9", "S602", "S604", "S605", "S307", "S102", "S301", "S506", "S501", "S108", "S113", "S701", "S103", "S202", "S306", "S323", "RUF100", "PGH", "B"]',
    );
    expect(manifest.scripts.knip).toMatch(/\bknip --production\b/);
    expect(manifest.scripts["format:rust"]).toMatch(
      /\bcargo fmt\b.* -- --check\b/,
    );
    expect(manifest.scripts["lint:rust"]).toMatch(
      /^cargo clippy --locked --all-targets\b/,
    );
    expect(manifest.scripts["lint:rust"].match(/-D [\w:]+/g)).toEqual([
      "-D warnings",
      "-D clippy::dbg_macro",
      "-D clippy::todo",
      "-D clippy::unimplemented",
      "-D clippy::unwrap_used",
      "-D clippy::panic",
      "-D clippy::get_unwrap",
      "-D clippy::unused_result_ok",
      "-D clippy::mem_forget",
      "-D clippy::await_holding_lock",
    ]);
  });

  it("runs the actual typecheck, unit test and Python lint tools", () => {
    expect(manifest.scripts["typecheck:tsc"]).toMatch(/^tsc\s+--noEmit\b/);
    expect(manifest.scripts["test:vitest"]).toMatch(/^vitest\s+run\b/);
    expect(manifest.scripts["lint:python"]).toMatch(
      /^python3\s+scripts\/python_quality\.py\s+lint\b/,
    );
  });

  it("keeps Validate a single, lightweight, required job using the stage runner", () => {
    for (const profile of ["validate:ci", "validate"] as const)
      expect(manifest.scripts[profile]).toBe(
        `node scripts/validate-stages.mjs ${profile}`,
      );
    const ci = workflow("ci");
    expect(
      [...(ci.split("jobs:\n")[1] ?? "").matchAll(/^ {2}([\w-]+):/gm)].map(
        ([, name]) => name,
      ),
    ).toEqual(["validate"]);
    expect(job(ci, "validate")).toContain("name: Validate\n");
    expect(ci).not.toMatch(
      /\bcache:|npm run (?:validate\s*$|build\b)|macos|windows|cargo|desktop:|lint:rust|smoke:(?:native|quick|release)|upload-artifact|actions\/cache@/m,
    );
  });

  it("skips full Validate only for a successful, affirmative protected-main proof", () => {
    const ci = workflow("ci");
    const [checkout, proof, ...full] = steps(job(ci, "validate"));
    expect(checkout).toMatch(/^name: Checkout$/m);
    expect(checkout).not.toContain("if:");
    expect(proof).toContain("id: reuse");
    expect(proof).toContain(
      "if: ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' && github.ref_protected && github.run_attempt == '1' }}",
    );
    expect(proof).toContain("continue-on-error: true");
    expect(proof).toContain("timeout 25s python3 -B scripts/ci/main_reuse.py");
    expect(ci).not.toMatch(
      /github\.token|checks: read|pull-requests: read|^ {4}continue-on-error:/m,
    );
    const validate = full.find((step) => step.includes("npm run validate:ci"));
    expect(validate).toContain(
      "name: ${{ github.event_name == 'pull_request' && format('Validate PR merge v1 {0} {1}', github.event.pull_request.number, github.sha) || 'Validate' }}",
    );
    expect(validate).toMatch(
      /test "\$\(git rev-parse HEAD\)" = "\$GITHUB_SHA"\n {10}npm run validate:ci$/m,
    );
    for (const step of full) {
      expect(step).toContain(
        "if: ${{ steps.reuse.outcome != 'success' || steps.reuse.outputs.route != 'reuse' }}",
      );
      expect(step).not.toContain("continue-on-error:");
    }
  });

  it("binds both nightlies to approved main source", () => {
    for (const platform of ["macos", "windows"]) {
      const gate = job(workflow(`nightly-${platform}`), "change-gate");
      expect(gate).toContain("if: ${{ github.ref == 'refs/heads/main' }}");
      expect(gate).toContain('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"');
      expect(gate).toContain(
        "run: python3 -B scripts/ci/nightly_gate.py" +
          (platform === "windows" ? " windows\n" : "\n"),
      );
    }
    const macos = job(workflow("nightly-macos"), "macos");
    expect(macos).toContain("needs: change-gate");
    expect(macos).toContain(
      "if: ${{ needs.change-gate.outputs.should_run == 'true' }}",
    );
    expect(macos).toContain("ref: ${{ needs.change-gate.outputs.source_sha }}");
    expect(macos).toContain(
      "TESTED_SOURCE: ${{ needs.change-gate.outputs.source_sha }}",
    );
    expect(macos).toContain('test "$(git rev-parse HEAD)" = "$TESTED_SOURCE"');
    expect(macos).toContain('test "$(uname -m)" = arm64');
    for (const command of [
      "run: CI=true npm run validate",
      "npm run desktop:assemble",
      "npm run lint:rust",
      "npm run desktop:test:native",
      'npm run smoke:quick -- --scratch "$CI_SMOKE_SCRATCH" --resources-ready',
    ])
      expect(macos).toContain(command);
    expect(macos).not.toMatch(
      /cargo check --locked|desktop:resources|desktop:build|smoke:native|smoke:release|actions\/cache@/,
    );
    const nightly = workflow("nightly-windows");
    expect(job(nightly, "tests").trim()).toBe(
      [
        "needs: change-gate",
        "    if: ${{ github.ref == 'refs/heads/main' && needs.change-gate.outputs.should_run == 'true' }}",
        `    uses: ${windowsTests}`,
        "    with:",
        "      source_sha: ${{ needs.change-gate.outputs.source_sha }}",
        "      lint_rust: true",
      ].join("\n"),
    );
  });

  it("binds Windows dispatch to its exact source and requires explicit export", () => {
    const windows = workflow("windows");
    expect(
      [...events(windows).matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name),
    ).toEqual(["workflow_dispatch"]);
    expect(events(windows)).toMatch(
      /^ {6}release_export:\n(?: {8}[^\n]+\n)*? {8}type: boolean\n {8}default: false$/m,
    );
    expect(windows).not.toContain("lint:rust");
    expect(windows).toContain("TESTED_SOURCE: ${{ github.sha }}");
    expect(job(windows, "tests").trim()).toBe(
      `uses: ${windowsTests}\n    with:\n      source_sha: \${{ github.sha }}`,
    );
    for (const name of ["build", "server", "win11", "upgrade", "export"]) {
      expect(job(windows, name)).toContain("ref: ${{ env.TESTED_SOURCE }}");
      expect(job(windows, name)).toContain(
        "if ((git rev-parse HEAD) -ne $env:TESTED_SOURCE)",
      );
    }
    const build = job(windows, "build");
    const preflight = steps(build).find((step) =>
      step.includes(
        "npm run release -- preflight --platform windows-x64 --preflight-context release-notes/windows-preflight.json",
      ),
    );
    expect(preflight).toContain("if: ${{ inputs.release_export }}");
    expect(build).toContain("fetch-depth: 0");
  });

  it("keeps the Windows test enrolment and requires both jobs to pass", () => {
    const workload = workflow("windows-tests");
    const checks = job(workload, "checks");
    const native = job(workload, "native");
    const verdict = job(workload, "verdict");
    expect(events(workload)).toBe(
      "  workflow_call:\n    inputs:\n      source_sha:\n        type: string\n        required: true\n      lint_rust:\n        type: boolean\n        default: false\n",
    );
    expect(workload).not.toContain("desktop:build");
    expect(workload).toContain("TESTED_SOURCE: ${{ inputs.source_sha }}");
    for (const worker of [checks, native]) {
      expect(worker).not.toMatch(/^ {4}needs:/m);
      expect(worker).toContain(
        "if ((git rev-parse HEAD) -cne $env:TESTED_SOURCE)",
      );
    }
    for (const value of [checks, native, verdict]) {
      expect(value).toContain("ref: ${{ inputs.source_sha }}");
      expect(value).toMatch(/timeout-minutes: \d+/);
    }
    const foldedCommand = (start: string) =>
      steps(checks)
        .find((step) => step.includes(start))
        ?.split(start)[1]
        ?.trim()
        .split(/\s+/);
    expect(foldedCommand("python -m unittest ")).toEqual([
      "platform_files_test",
      "platform_target_test",
      "release_set_test",
      "release_test",
      "release_cli_test",
      "release_preflight_test",
      "windows_release_test",
      "windows_release_export_test",
      "redistribution_test",
      "windows_app_smoke_test",
      "windows_upgrade_test",
      "smoke_build_test.PreparationTests.test_tree_identity_matches_original_walk_and_keeps_every_current_byte",
      "smoke_build_test.PreparationTests.test_tree_hash_failure_and_cancellation_never_supply_reusable_identity",
    ]);
    expect(foldedCommand("npx vitest run ")).toEqual([
      "tests/desktop-platform.test.ts",
      "tests/desktop-runtime.test.ts",
      "tests/desktop-settings.test.ts",
      "tests/desktop-onboarding.test.ts",
      "tests/tool-runtime-ownership.test.ts",
      "tests/persistence-ownership.test.ts",
      "tests/activity-images.test.ts",
      "tests/chatgpt-oauth.test.mjs",
      "tests/schema-upgrade.test.ts",
      "tests/ci-profiles.test.ts",
      "tests/windows-app-smoke.test.ts",
      "tests/native-smoke-dom.test.tsx",
      "--test-timeout=60000",
    ]);
    expect(verdict).toContain("needs: [checks, native]");
    expect(verdict).toContain("if: ${{ always() }}");
    expect(verdict).toContain("CHECKS_RESULT: ${{ needs.checks.result }}");
    expect(verdict).toContain("NATIVE_RESULT: ${{ needs.native.result }}");
    expect(verdict.trimEnd().split("\n").at(-1)?.trim()).toBe(
      'test "$CHECKS_RESULT" = success && test "$NATIVE_RESULT" = success',
    );
  });

  it("runs locked native tests and blocking opt-in Windows Clippy", () => {
    const native = job(workflow("windows-tests"), "native");
    expect(native).toContain("npm run desktop:resources");
    expect(native).toContain(
      "run: cargo test --locked --manifest-path src-tauri/Cargo.toml\n",
    );
    for (const command of [
      "rustup component add clippy",
      "npm run lint:rust",
    ]) {
      const stepsRunningCommand = steps(native).filter((step) =>
        step.includes(command),
      );
      expect(stepsRunningCommand).toHaveLength(1);
      expect(stepsRunningCommand[0]).toContain("if: ${{ inputs.lint_rust }}");
    }
    expect(native).not.toContain("continue-on-error:");
    expect(native).toContain("id: clippy");
    expect(native).toContain("CLIPPY_RESULT: ${{ steps.clippy.outcome }}");
  });

  it("caches only Windows third-party Rust dependencies", () => {
    const native = job(workflow("windows-tests"), "native");
    const cache = steps(native).find((step) =>
      step.includes("uses: Swatinem/rust-cache@"),
    );
    expect(cache ?? "").toMatch(/uses: Swatinem\/rust-cache@[0-9a-f]{40}/);
    for (const option of [
      "cache-bin",
      "cache-all-crates",
      "cache-workspace-crates",
      "cache-on-failure",
    ])
      expect(cache).toContain(`${option}: "false"`);
    expect(cache).toMatch(/^ {10}workspaces: src-tauri$/m);
    expect(cache?.slice(cache.indexOf("with:"))).not.toMatch(
      /cache-directories|node_modules|\.next|resources|release/,
    );
    expect(native).toContain(
      "cargo clean --manifest-path src-tauri/Cargo.toml -p garmin-trainer-desktop",
    );
  });

  it("tests the handed-over installer without rebuilding and isolates scenario state", () => {
    const windows = workflow("windows");
    const build = job(windows, "build");
    expect(build).not.toMatch(
      /^ {4}needs:|cargo test|vitest|unittest|smoke:windows/m,
    );
    expect(build).toContain("npm run desktop:build");
    expect(build).toContain(
      "npm run release -- package --platform windows-x64",
    );
    for (const [name, command] of [
      ["server", "npm run smoke:windows --"],
      ["win11", "npm run smoke:windows --"],
      ["upgrade", "npm run smoke:windows-upgrade -- scenario"],
    ]) {
      const scenario = job(windows, name);
      expect(scenario).toContain("needs: build");
      const run = steps(scenario).find((step) => step.includes(command));
      expect(run).toContain('--candidate "$env:RUNNER_TEMP\\candidate"');
      expect(run).toContain("$root = Join-Path $env:LOCALAPPDATA 'Temp'");
      expect(run).toContain("$scratch = Join-Path $root ");
      expect(run).toContain("$evidence = Join-Path $root ");
    }
    expect(job(windows, "server")).toContain("id: prerequisites");
    expect(job(windows, "win11").match(/architecture: x64/g)).toHaveLength(2);
    const upgrade = job(windows, "upgrade");
    expect(upgrade).toContain("npm run smoke:windows-upgrade -- resolve");
    expect(
      steps(upgrade).find((step) =>
        step.includes("npm run smoke:windows-upgrade -- scenario"),
      ),
    ).toContain("if: ${{ steps.resolve.outputs.outcome == 'available' }}");
    for (const name of ["server", "win11", "upgrade", "export"])
      expect(job(windows, name)).not.toMatch(
        /desktop:build|cargo |desktop:resources/,
      );
    for (const name of [
      "build",
      "server",
      "win11",
      "upgrade",
      "export",
      "verdict",
    ])
      expect(job(windows, name)).toMatch(/timeout-minutes: \d+/);
    expect(windows).not.toMatch(
      /actions\/cache@|Start-Process[^\n]*setup\.exe/,
    );
  });

  it("exports only on request after every check succeeds and keeps an always-run verdict", () => {
    const windows = workflow("windows");
    const exportJob = job(windows, "export");
    expect(exportJob).toContain(
      "needs: [build, tests, server, win11, upgrade]",
    );
    const condition = exportJob.match(
      /^ {4}if: >-\n\s*\$\{\{ ([\s\S]*?) \}\}/m,
    )?.[1];
    expect(condition?.split(/\s*&&\s*/)).toEqual([
      "inputs.release_export",
      ...["build", "tests", "server", "win11", "upgrade"].map(
        (name) => `needs.${name}.result == 'success'`,
      ),
      "(needs.upgrade.outputs.outcome == 'available' || needs.upgrade.outputs.outcome == 'unavailable: no prior Outbeat Windows release')",
    ]);
    expect(exportJob).not.toContain("always()");
    expect(exportJob).toContain("windows_release_export.py export");
    const verdict = job(windows, "verdict");
    expect(verdict).toContain(
      "needs: [build, tests, server, win11, upgrade, export]",
    );
    expect(verdict).toContain("if: ${{ always() }}");
    for (const name of [
      "build",
      "tests",
      "server",
      "win11",
      "upgrade",
      "export",
    ])
      expect(verdict).toContain(
        `${name.toUpperCase()}_RESULT: \${{ needs.${name}.result }}`,
      );
    expect(verdict).toContain(
      'for result in "$BUILD_RESULT" "$TESTS_RESULT" "$SERVER_RESULT" "$WIN11_RESULT" "$UPGRADE_RESULT";',
    );
    expect(verdict).toContain('[ "$result" = "success" ] || verdict=failed');
    expect(verdict).toContain(
      'if [ "$RELEASE_EXPORT" = "true" ] && [ "$EXPORT_RESULT" != "success" ]; then verdict=failed; fi',
    );
    expect(verdict).toContain('[ "$verdict" != failed ]');
  });

  it("limits every Windows upload to exact files and retention", () => {
    const windows = workflow("windows");
    const evidence = [
      "manifest.json",
      ...["profile", "sync", "trainer"].flatMap((view) => [
        `${view}-narrow.png`,
        `${view}-wide.png`,
      ]),
    ];
    const uploads = (text: string) =>
      steps(text).filter((step) =>
        step.includes("uses: actions/upload-artifact@"),
      );
    expect(uploads(windows)).toHaveLength(4);
    for (const [name, prefix, files, days] of [
      [
        "build",
        "${{ steps.package.outputs.directory }}",
        [
          "Outbeat-${{ steps.package.outputs.version }}-windows-x64-setup.exe",
          "Outbeat-${{ steps.package.outputs.version }}-windows-x64-setup.exe.sha256",
          "release-windows-x64.json",
        ],
        1,
      ],
      ["server", "${{ steps.installed.outputs.evidence }}", evidence, 3],
      ["win11", "${{ steps.installed.outputs.evidence }}", evidence, 3],
      [
        "export",
        "${{ steps.export.outputs.directory }}",
        [
          "Outbeat-${{ steps.export.outputs.version }}-windows-x64-setup.exe",
          "Outbeat-${{ steps.export.outputs.version }}-windows-x64-setup.exe.sha256",
          "release-windows-x64.json",
          "windows-release-export.json",
        ],
        3,
      ],
    ] as const) {
      const uploadSteps = uploads(job(windows, name));
      expect(uploadSteps).toHaveLength(1);
      const [upload] = uploadSteps;
      expect(upload).toContain(`retention-days: ${days}\n`);
      expect(upload).toContain("if-no-files-found: error");
      expect(upload).not.toMatch(/always\(\)|include-hidden-files: true/);
      expect(upload).not.toMatch(/[*?[\]]|\.sqlite|\.log/i);
      const paths = upload
        .match(/^ {10}path: \|\n((?: {12}[^\n]+\n?)+)/m)?.[1]
        .trim()
        .split("\n")
        .map((line) => line.trim());
      expect(paths?.sort()).toEqual(
        files.map((file) => `${prefix}/${file}`).sort(),
      );
      if (name === "export")
        expect(upload).toContain(
          "windows-release-${{ github.run_id }}-${{ github.run_attempt }}-${{ env.TESTED_SOURCE }}",
        );
    }
    for (const name of ["nightly-macos", "nightly-windows", "windows-tests"])
      expect(workflow(name)).not.toContain("upload-artifact");
  });
});
