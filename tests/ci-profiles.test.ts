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

describe("economical CI profiles", () => {
  it("reads LF and Windows CRLF checkout text with identical YAML semantics", () => {
    const yaml = "on:\n  workflow_dispatch:\npermissions:\n  contents: read\n";
    expect(normalizeNewlines(yaml.replace(/\n/g, "\r\n"))).toBe(yaml);
    expect(normalizeNewlines(yaml)).toBe(yaml);
  });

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

  it("runs every blocking gate through one stage owner with fresh type generation and full semantics", () => {
    expect(manifest.scripts["validate:ci"]).toBe(
      "node scripts/validate-stages.mjs validate:ci",
    );
    expect(manifest.scripts.validate).toBe(
      "node scripts/validate-stages.mjs validate",
    );
    expect(manifest.scripts.typecheck).toBe(
      "npm run typegen && npm run typecheck:tsc",
    );
    expect(manifest.scripts.typegen).toBe("next typegen");
    expect(manifest.scripts["typecheck:tsc"]).toBe("tsc --noEmit");
    expect(manifest.scripts.test).toBe(
      "npm run test:vitest && npm run smoke:test",
    );
    expect(manifest.scripts["test:vitest"]).toBe("vitest run");
    expect(manifest.scripts.build).toBe("next build");
    expect(manifest.scripts["desktop:resources"]).toBe(
      "npm run build && npm run desktop:assemble",
    );
    expect(manifest.scripts["desktop:assemble"]).toBe(
      "node scripts/desktop/assemble.mjs",
    );
    const runner = read("scripts/validate-stages.mjs");
    const stageTable = runner.slice(
      runner.indexOf("export const STAGES"),
      runner.indexOf("const BUILD_STAGE"),
    );
    for (const gate of [
      "format",
      "format:rust",
      "format:python",
      "lint:python",
      "deadcode:python",
      "lint",
      "architecture",
      "comments",
      "knip",
      "typecheck",
      "vitest",
      "smoke:test",
    ])
      expect(stageTable).toContain(`name: "${gate}"`);
    expect(stageTable).not.toMatch(/name: "(?:build|desktop|coverage)/);
  });

  it("pins both Knip modes and all new language gates to the reviewed tools", () => {
    expect(manifest.scripts.knip).toBe("knip && knip --production");
    expect(manifest.scripts["format:rust"]).toBe(
      "cargo fmt --manifest-path src-tauri/Cargo.toml -- --check",
    );
    expect(manifest.scripts["lint:rust"]).toBe(
      "cargo clippy --locked --all-targets --manifest-path src-tauri/Cargo.toml -- -D warnings -D clippy::dbg_macro -D clippy::todo -D clippy::unimplemented -D clippy::unwrap_used -D clippy::panic -D clippy::get_unwrap -D clippy::unused_result_ok -D clippy::mem_forget -D clippy::await_holding_lock",
    );
    for (const [name, mode] of [
      ["format:python", "format"],
      ["lint:python", "lint"],
      ["deadcode:python", "deadcode"],
    ] as const)
      expect(manifest.scripts[name]).toBe(
        `python3 scripts/python_quality.py ${mode}`,
      );
    const pins = read("scripts/python-quality-requirements.txt")
      .trim()
      .split("\n");
    expect(pins).toEqual(["ruff==0.17.8", "vulture==2.16"]);
    expect(read("ruff.toml")).toContain(
      `required-version = "${pins[0].split("==")[1]}"`,
    );
    expect(read("ruff.toml")).toContain(
      'select = ["F", "E4", "E7", "E9", "S602", "S604", "S605", "S307", "S102", "S301", "S506", "S501", "S108", "S113", "S701", "S103", "S202", "S306", "S323", "RUF100", "PGH", "B"]',
    );
    for (const workflow of ["ci.yml", "nightly-macos.yml"]) {
      const yaml = read(`.github/workflows/${workflow}`);
      expect(yaml).toContain('python-version: "3.12"');
      expect(yaml).toContain(
        "actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0",
      );
      expect(yaml).toContain(
        "python3 -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: --no-deps -r scripts/python-quality-requirements.txt",
      );
      expect(yaml).toContain(
        `rustup toolchain install ${rustVersion} --profile minimal --component rustfmt`,
      );
    }
  });

  it("retains routine Validate identity and no build/native allocation", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toContain("name: Validate");
    expect(ci).toMatch(/^ {10}npm run validate:ci$/m);
    expect(ci).toContain("cancel-in-progress: true");
    expect(ci).toContain("runs-on: ubuntu-24.04");
    expect(
      [...(ci.split("jobs:\n")[1] ?? "").matchAll(/^ {2}([a-z-]+):/gm)].map(
        (match) => match[1],
      ),
    ).toEqual(["validate"]);
    expect(ci).not.toMatch(/\bcache:/);
    expect(ci.match(/branches: \[main\]/g)).toHaveLength(2);
    expect(ci).not.toMatch(
      /run: npm run validate\s*$|macos|cargo|desktop:|lint:rust|upload-artifact|actions\/cache@/m,
    );
  });

  it("skips setup and full Validate only for a successful, affirmative protected-main proof", () => {
    const ci = read(".github/workflows/ci.yml");
    const steps = job(ci, "validate").split("      - name: ").slice(1);
    const [checkout, proof, ...full] = steps;
    expect(checkout).toContain("persist-credentials: false");
    expect(checkout).not.toContain("if:");
    expect(proof).toContain("id: reuse");
    expect(proof).toContain(
      "if: ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' && github.ref_protected && github.run_attempt == '1' }}",
    );
    expect(proof).toContain("continue-on-error: true");
    expect(proof).toContain("timeout 25s python3 -B scripts/ci/main_reuse.py");
    expect(ci).not.toMatch(
      /github\.token|checks: read|actions: read|pull-requests: read/,
    );
    expect(full.map((step) => step.split("\n")[0])).toEqual([
      "Setup Node",
      "Setup Python",
      "Install Python quality tools",
      "Setup fixed rustfmt",
      "Install dependencies",
      "Runner CPU",
      "${{ github.event_name == 'pull_request' && format('Validate PR merge v1 {0} {1}', github.event.pull_request.number, github.sha) || 'Validate' }}",
    ]);
    for (const step of full) {
      expect(step).toContain(
        "if: ${{ steps.reuse.outcome != 'success' || steps.reuse.outputs.route != 'reuse' }}",
      );
      expect(step).not.toContain("continue-on-error:");
    }
    expect(full.at(-1)).toMatch(
      /test "\$\(git rev-parse HEAD\)" = "\$GITHUB_SHA"\n {10}npm run validate:ci\n$/,
    );
  });

  it("binds main decision and downstream checkout to exactly the same source", () => {
    const nightly = read(".github/workflows/nightly-macos.yml");
    expect(nightly).toContain('cron: "17 2 * * *"');
    expect(nightly).toContain("github.ref == 'refs/heads/main'");
    expect(nightly).toContain("needs.change-gate.outputs.should_run == 'true'");
    expect(nightly).toContain(
      "ref: ${{ needs.change-gate.outputs.source_sha }}",
    );
    expect(nightly).toContain(
      'test "$(git rev-parse HEAD)" = "$TESTED_SOURCE"',
    );
    expect(nightly).toContain('test "$(uname -m)" = arm64');
    expect(nightly).toContain("runs-on: macos-15");
    expect(nightly).toContain("cancel-in-progress: false");
    expect(nightly).toContain("run: CI=true npm run validate");
    expect(nightly).toContain("npm run desktop:assemble");
    expect(nightly).toContain("npm run desktop:test:native");
    expect(nightly).toContain("--component rustfmt --component clippy");
    expect(nightly).toContain("npm run lint:rust");
    expect(nightly.indexOf("npm run lint:rust")).toBeGreaterThan(
      nightly.indexOf("npm run desktop:assemble"),
    );
    expect(nightly.indexOf("npm run lint:rust")).toBeLessThan(
      nightly.indexOf("npm run desktop:test:native"),
    );
    expect(nightly).not.toContain("cargo check --locked");
    expect(nightly).toContain(
      'npm run smoke:quick -- --scratch "$CI_SMOKE_SCRATCH" --resources-ready',
    );
    expect(nightly).not.toMatch(
      /desktop:resources|desktop:build|smoke:native|smoke:release|upload-artifact|actions\/cache@/,
    );
    expect(nightly.match(/actions: read/g)).toHaveLength(1);
  });

  it("only allocates the shared Windows tests on main after the Linux gate approves their SHA", () => {
    const nightly = read(".github/workflows/nightly-windows.yml");
    const events = nightly.split("on:\n")[1]?.split("\npermissions:")[0];
    expect(events).toBe(
      '  schedule:\n    - cron: "41 4 * * *"\n  workflow_dispatch:\n',
    );
    expect(nightly).toContain("cancel-in-progress: false");
    expect(nightly).not.toMatch(/upload-artifact|secrets\.|contents: write/);
    expect(nightly.match(/actions: read/g)).toHaveLength(1);
    const gate = job(nightly, "change-gate");
    expect(gate).toContain("if: ${{ github.ref == 'refs/heads/main' }}");
    expect(gate).toContain("runs-on: ubuntu-24.04");
    expect(gate).toContain("actions: read");
    expect(gate).toContain(
      "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    );
    expect(gate).toContain("persist-credentials: false");
    expect(gate).toContain('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"');
    expect(gate).toContain(
      "run: python3 -B scripts/ci/nightly_gate.py windows",
    );
    expect(job(nightly, "tests").trim()).toBe(
      [
        "needs: change-gate",
        "    if: ${{ github.ref == 'refs/heads/main' && needs.change-gate.outputs.should_run == 'true' }}",
        "    uses: ./.github/workflows/windows-tests.yml",
        "    with:",
        "      source_sha: ${{ needs.change-gate.outputs.source_sha }}",
        "      lint_rust: true",
      ].join("\n"),
    );
  });

  it("runs Windows only on explicit selected-ref dispatch and binds checkout to its immutable SHA", () => {
    const windows = read(".github/workflows/windows.yml");
    const events = windows.split("on:\n")[1]?.split("\npermissions:")[0];
    expect(
      [...(events ?? "").matchAll(/^ {2}([a-z_]+):/gm)].map(
        (match) => match[1],
      ),
    ).toEqual(["workflow_dispatch"]);
    expect(events).toContain("release_export:");
    expect(events).toContain("type: boolean\n        default: false");
    expect(windows).not.toMatch(
      /pull_request|workflow_call|schedule:|\n {2}push:|lint:rust/,
    );
    expect(windows).toContain("TESTED_SOURCE: ${{ github.sha }}");
    expect(windows).toContain("ref: ${{ env.TESTED_SOURCE }}");
    expect(windows).toContain(
      "if ((git rev-parse HEAD) -ne $env:TESTED_SOURCE)",
    );
    expect(windows).toContain(
      "Source: $env:TESTED_SOURCE; run: $env:GITHUB_RUN_ID",
    );
  });

  it("checks rendered Windows disclosure context early only for an explicit release export", () => {
    const windows = read(".github/workflows/windows.yml");
    const command =
      "npm run release -- preflight --platform windows-x64 --preflight-context release-notes/windows-preflight.json";
    const step = windows
      .split(
        "      - name: Early rendered release disclosure preflight for an export (no build or provider effects)",
      )[1]
      ?.split("      - name:")[0];
    expect(step).toContain("if: ${{ inputs.release_export }}");
    expect(step).toContain(command);
    expect(windows).toContain("fetch-depth: 0");
    expect(windows.indexOf(command)).toBeLessThan(
      windows.indexOf("rustup toolchain install"),
    );
    expect(windows.indexOf(command)).toBeLessThan(windows.indexOf("npm ci"));
    const workload = read(".github/workflows/windows-tests.yml");
    expect(workload).toContain("release_preflight_test");
    expect(workload).toContain("windows_upgrade_test");
  });

  const job = (windows: string, name: string) =>
    windows.split(`\n  ${name}:\n`)[1]?.split(/\n {2}[a-z0-9-]+:\n/)[0] ?? "";

  it("builds once, tests in parallel and hands the exact triple to dependent jobs", () => {
    const windows = read(".github/workflows/windows.yml");
    const build = job(windows, "build");
    expect(job(windows, "tests").trim()).toBe(
      "uses: ./.github/workflows/windows-tests.yml\n    with:\n      source_sha: ${{ github.sha }}",
    );
    expect(build).toContain("runs-on: windows-2025");
    expect(build).not.toMatch(/\n {4}needs:/);
    expect(build).toContain(
      "throw 'Checked-out source differs from tested source'",
    );
    expect(windows).toContain("TESTED_SOURCE: ${{ github.sha }}");
    expect(build).toContain("npm run desktop:build");
    expect(build).toContain(
      "npm run release -- package --platform windows-x64",
    );
    expect(build).not.toMatch(/cargo test|vitest|unittest|smoke:windows/);
    const handoff = build
      .split(
        "      - name: Hand the exact verified release triple to this run's dependent jobs",
      )[1]
      ?.split("      - name:")[0];
    expect(handoff).toContain("retention-days: 1");
    expect(handoff).toContain(
      "windows-candidate-${{ github.run_id }}-${{ github.run_attempt }}-${{ env.TESTED_SOURCE }}",
    );
    expect(handoff?.match(/outputs\.directory\s*\}\}\//g)).toHaveLength(3);
    expect(handoff).not.toMatch(
      /always\(\)|\*|\.sqlite|\.log|\.png|include-hidden-files: true/,
    );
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
  });

  it("runs the unchanged Windows test enrolment in two independent jobs", () => {
    const workload = read(".github/workflows/windows-tests.yml");
    const checks = job(workload, "checks");
    const native = job(workload, "native");
    const verdict = job(workload, "verdict");
    expect(workload).toContain(
      "on:\n  workflow_call:\n    inputs:\n      source_sha:\n        type: string\n        required: true\n      lint_rust:\n        type: boolean\n        default: false\n",
    );
    expect(workload).not.toMatch(
      /workflow_dispatch:|pull_request:|schedule:|\n {2}push:|actions: read|upload-artifact|desktop:build/,
    );
    for (const workers of [checks, native]) {
      expect(workers).toContain("runs-on: windows-2025");
      expect(workers).not.toMatch(/\n {4}needs:/);
      expect(workers).toContain(
        "throw 'Checked-out source differs from tested source'",
      );
    }
    for (const value of [checks, native, verdict]) {
      expect(value).toContain("ref: ${{ inputs.source_sha }}");
      expect(value).toMatch(/timeout-minutes: \d+/);
    }
    const foldedCommand = (start: string) =>
      checks.split(start)[1]?.split("\n      - name:")[0]?.trim().split(/\s+/);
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
    expect(native).toContain("npm run desktop:resources");
    expect(native).toContain(
      "run: cargo test --locked --manifest-path src-tauri/Cargo.toml\n",
    );
    expect(native.indexOf("npm run desktop:resources")).toBeLessThan(
      native.indexOf("run: cargo test"),
    );
    expect(verdict).toContain("needs: [checks, native]");
    expect(verdict).toContain("if: ${{ always() }}");
    expect(verdict).toContain("CHECKS_RESULT: ${{ needs.checks.result }}");
    expect(verdict).toContain("NATIVE_RESULT: ${{ needs.native.result }}");
    expect(verdict.trimEnd().split("\n").at(-1)?.trim()).toBe(
      'test "$CHECKS_RESULT" = success && test "$NATIVE_RESULT" = success',
    );
  });

  it("runs blocking Windows Clippy after assembly only when the caller opts in", () => {
    const workload = read(".github/workflows/windows-tests.yml");
    const native = job(workload, "native");
    const steps = native.split("      - name: ").slice(1);
    expect(
      steps.find((step) => step.includes("rustup component add clippy")),
    ).toBe(
      [
        "Install pinned Clippy component",
        "        if: ${{ inputs.lint_rust }}",
        `        run: rustup component add clippy --toolchain ${rustVersion}`,
        "",
      ].join("\n"),
    );
    expect(steps.find((step) => step.includes("npm run lint:rust"))).toBe(
      "Locked all-target Windows Clippy (with assembled resources)\n        id: clippy\n        if: ${{ inputs.lint_rust }}\n        run: npm run lint:rust\n",
    );
    expect(workload.match(/npm run lint:rust/g)).toHaveLength(1);
    const lint = native.indexOf("npm run lint:rust");
    expect(lint).toBeGreaterThan(native.indexOf("npm run desktop:resources"));
    expect(lint).toBeLessThan(native.indexOf("run: cargo test"));
    expect(native).toContain("CLIPPY_RESULT: ${{ steps.clippy.outcome }}");
  });

  it("joins the cache-miss compile and caches only lock-keyed third-party Rust dependencies", () => {
    const native = job(read(".github/workflows/windows-tests.yml"), "native");
    const cache = native
      .split("id: rust-cache\n")[1]
      ?.split("\n      - name:")[0];
    expect(cache).toMatch(/uses: Swatinem\/rust-cache@[0-9a-f]{40}/);
    expect(cache).toContain(
      "shared-key: windows-tests-${{ runner.os }}-x86_64-pc-windows-msvc-${{ env.RUSTUP_TOOLCHAIN }}-${{ hashFiles('src-tauri/Cargo.lock') }}",
    );
    for (const option of [
      "cache-bin",
      "cache-all-crates",
      "cache-workspace-crates",
      "cache-on-failure",
    ])
      expect(cache).toContain(`${option}: "false"`);
    expect(cache).toContain("workspaces: src-tauri");
    expect(cache).not.toMatch(
      /cache-directories|node_modules|\.next|resources|release/,
    );
    expect(native).toContain("$env:RUST_CACHE_HIT -ne 'true'");
    expect(native).toContain("Start-Job");
    expect(native).toContain("--manifest-path $manifest --no-run");
    expect(native).toContain("Wait-Job -Job $warm");
    expect(native).toContain("$warm.State -ne 'Completed'");
    expect(native).toContain("Remove-Job -Job $warm -Force");
    expect(native).toContain(
      "cargo clean --manifest-path src-tauri/Cargo.toml -p garmin-trainer-desktop",
    );
  });

  it("runs the Server 2025 installed scenario on the handed-over installer", () => {
    const server = job(read(".github/workflows/windows.yml"), "server");
    expect(server).toContain("needs: build");
    expect(server).toContain("runs-on: windows-2025");
    expect(server).toContain("Windows Server 2025 x64 scenario host");
    expect(server).toContain(
      "npm run smoke:windows -- --host windows-server-2025-x64",
    );
    expect(server).toContain('--candidate "$env:RUNNER_TEMP\\candidate"');
    expect(server).toContain("id: prerequisites");
  });

  it("runs the same installer on Windows 11 ARM (x64 emulation) through the explicit host selector", () => {
    const win11 = job(read(".github/workflows/windows.yml"), "win11");
    expect(win11).toContain("needs: build");
    expect(win11).toContain("runs-on: windows-11-arm\n");
    expect(win11).not.toContain("vs2026");
    expect(win11).toContain(
      "npm run smoke:windows -- --host windows-11-arm64-x64-emulation",
    );
    expect(win11).toContain('--candidate "$env:RUNNER_TEMP\\candidate"');
    expect(win11.match(/architecture: x64/g)).toHaveLength(2);
  });

  it("checks the upgrade from the previous release and reports its distinct unavailable outcome", () => {
    const windows = read(".github/workflows/windows.yml");
    const upgrade = job(windows, "upgrade");
    expect(upgrade).toContain("needs: build");
    expect(upgrade).toContain(
      "npm run smoke:windows-upgrade -- resolve --version",
    );
    expect(upgrade).toContain("npm run smoke:windows-upgrade -- scenario");
    expect(upgrade).toContain(
      "if: ${{ steps.resolve.outputs.outcome == 'available' }}",
    );
    expect(upgrade).not.toContain("upload-artifact");
    expect(upgrade).toContain("::warning title=Upgrade check not run::");
    expect(windows).toContain(
      "needs.upgrade.outputs.outcome == 'unavailable: no prior Outbeat Windows release'",
    );
  });

  it("keeps native installed-scenario state off the shared runner temp volume", () => {
    const windows = read(".github/workflows/windows.yml");
    for (const [name, step] of [
      [
        "server",
        "Installed ordinary app render, restart and preserving uninstall on Server 2025",
      ],
      [
        "win11",
        "Installed ordinary app render, restart and preserving uninstall on Windows 11",
      ],
      [
        "upgrade",
        "Install prior release, save synthetic data, upgrade to the candidate and verify",
      ],
    ]) {
      const scenario = job(windows, name)
        .split(`      - name: ${step}\n`)[1]
        ?.split("      - name:")[0];
      expect(scenario).toContain("$root = Join-Path $env:LOCALAPPDATA 'Temp'");
      expect(scenario).toContain("$scratch = Join-Path $root ");
      expect(scenario).toContain("$evidence = Join-Path $root ");
    }
  });

  it("uploads only six masked synthetic images and a manifest per scenario host", () => {
    const windows = read(".github/workflows/windows.yml");
    const uploads = windows
      .split("      - name: Upload only validated synthetic masked evidence")
      .slice(1)
      .map((part) => part.split("      - name:")[0]);
    expect(uploads).toHaveLength(2);
    for (const upload of uploads) {
      expect(upload).toContain("retention-days: 3");
      expect(upload).toContain("if-no-files-found: error");
      expect(upload).not.toMatch(
        /always\(\)|\*|\.sqlite|\.log|\.exe|include-hidden-files: true/,
      );
      const paths = [
        ...upload.matchAll(/outputs\.evidence\s*\}\}\/([^\n]+)/g),
      ].map((match) => match[1]);
      expect(paths.sort()).toEqual([
        "manifest.json",
        "profile-narrow.png",
        "profile-wide.png",
        "sync-narrow.png",
        "sync-wide.png",
        "trainer-narrow.png",
        "trainer-wide.png",
      ]);
    }
    expect(windows).not.toMatch(
      /actions\/cache@|secrets\.|write-all|contents: write|pull_request_target|Start-Process[^\n]*setup\.exe/,
    );
    expect(read(".github/workflows/ci.yml")).not.toContain("windows");
    expect(read(".github/workflows/nightly-macos.yml")).not.toContain(
      "upload-artifact",
    );
  });

  it("exports only after every check succeeded and keeps an always-run verdict", () => {
    const windows = read(".github/workflows/windows.yml");
    const exportJob = job(windows, "export");
    expect(exportJob).toContain(
      "needs: [build, tests, server, win11, upgrade]",
    );
    for (const condition of [
      "inputs.release_export",
      "needs.build.result == 'success'",
      "needs.tests.result == 'success'",
      "needs.server.result == 'success'",
      "needs.win11.result == 'success'",
      "needs.upgrade.result == 'success'",
      "needs.upgrade.outputs.outcome == 'available'",
    ])
      expect(exportJob).toContain(condition);
    expect(exportJob).not.toContain("always()");
    expect(exportJob).toContain("windows_release_export.py export");
    const upload = exportJob
      .split(
        "      - name: Upload only the selected Windows release triple and receipt",
      )[1]
      ?.split("      - name:")[0];
    expect(upload).toContain("retention-days: 3");
    expect(upload).toContain(
      "windows-release-${{ github.run_id }}-${{ github.run_attempt }}-${{ env.TESTED_SOURCE }}",
    );
    expect(upload).not.toMatch(
      /always\(\)|\*|\.sqlite|\.log|include-hidden-files: true/,
    );
    expect(upload?.match(/outputs\.directory\s*\}\}\//g)).toHaveLength(4);
    expect(upload).toContain(
      "/Outbeat-${{ steps.export.outputs.version }}-windows-x64-setup.exe",
    );
    expect(upload).toContain("/release-windows-x64.json");
    expect(upload).toContain("/windows-release-export.json");
    const verdict = job(windows, "verdict");
    expect(verdict).toContain(
      "needs: [build, tests, server, win11, upgrade, export]",
    );
    for (const result of [
      "$BUILD_RESULT",
      "$TESTS_RESULT",
      "$SERVER_RESULT",
      "$WIN11_RESULT",
      "$UPGRADE_RESULT",
    ])
      expect(verdict).toContain(result);
    expect(verdict).toContain("if: ${{ always() }}");
    expect(verdict).toContain("actions: read");
    expect(verdict).toContain('[ "$verdict" != failed ]');
    expect(windows.match(/actions: read/g)).toHaveLength(1);
  });

  it("pins reviewed actions, locked installs and only non-push dependency caches", () => {
    for (const name of [
      "ci.yml",
      "nightly-macos.yml",
      "windows.yml",
      "windows-tests.yml",
    ]) {
      const yaml = read(`.github/workflows/${name}`);
      const actions = [...yaml.matchAll(/uses: ([^\s]+)/g)].map(
        (match) => match[1],
      );
      expect(actions.length).toBeGreaterThan(0);
      for (const action of actions) {
        if (
          name === "windows.yml" &&
          action === "./.github/workflows/windows-tests.yml"
        )
          continue;
        if (
          name === "windows-tests.yml" &&
          /^Swatinem\/rust-cache@[0-9a-f]{40}$/.test(action)
        )
          continue;
        expect(action).toMatch(
          /^actions\/(checkout|setup-node|setup-python|upload-artifact|download-artifact)@[0-9a-f]{40}$/,
        );
      }
      expect(yaml).toContain("contents: read");
      expect(yaml).toContain("persist-credentials: false");
      expect(yaml).toContain("npm ci --no-fund");
      if (name === "ci.yml") expect(yaml).not.toMatch(/\bcache:/);
      else expect(yaml).toContain("cache-dependency-path: package-lock.json");
      expect(yaml).not.toMatch(
        /secrets\.|write-all|contents: write|pull_request_target/,
      );
    }
  });

  it("pins the Pages workflow to reviewed actions with read-only build permissions", () => {
    const pages = read(".github/workflows/pages.yml");
    const actions = [...pages.matchAll(/uses: ([^\s]+)/g)].map(
      (match) => match[1],
    );
    expect(actions).toHaveLength(4);
    for (const action of actions)
      expect(action).toMatch(
        /^actions\/(checkout|configure-pages|upload-pages-artifact|deploy-pages)@[0-9a-f]{40}$/,
      );
    expect(pages).toContain("contents: read");
    expect(pages).toContain("persist-credentials: false");
    expect(pages.match(/pages: write/g)).toHaveLength(1);
    expect(pages.match(/id-token: write/g)).toHaveLength(1);
    expect(pages).not.toMatch(
      /secrets\.|write-all|contents: write|pull_request_target/,
    );
  });
});
