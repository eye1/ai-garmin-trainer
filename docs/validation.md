# Local validation and smoke checklist

After [tool setup](#local-tool-setup), run validation in the subshell shown there. Ubuntu `validate:ci` checks formatting, lint/dead code, architecture, the comment ratchet, both Knip modes, fresh types and Vitest/Python tests; full validate adds Next build. `scripts/validate-stages.mjs` owns that stage list: it generates types first, runs the static checks and Python suites side by side, then runs Vitest only if they all pass. Vitest uses four workers on four-core GitHub-hosted Linux runners and keeps its default elsewhere. Stages in a started wave run to completion so one run reports every failure in that wave; the verdict is non-zero when any stage fails, is killed or cannot start, and each stage's output and seconds are printed. Required hosted checks must **succeed on exact PR head** before merge; pending/skipped/neutral is not success. [Guardrails](project-guardrails.md) owns individual rules.

Use the [testing guide](testing.md) to choose which test level should prove a behavior.

## Routine main validation

PRs always run the full `Validate` job. On the first run for a protected `main` push, `Validate` can skip setup and tests only when GitHub shows that the successful `Validate` job for the exact merged PR head tested the same integration tree. The PR's validation step records its PR number and synthetic merge SHA in GitHub's job metadata and verifies that SHA before running the suite. Reuse requires a uniquely associated same-repository squash, a current successful PR attempt completed before merge, and a tested commit with exactly the pre-push base and PR head as parents. Tree equality includes file modes.

The job summary names the PR, run, attempt and tree when reused. Missing, ambiguous, denied or slow public metadata and changes to the validation contract require fresh validation. Other pushes, manual dispatch and reruns keep the full route. No additional token permissions are needed. Reuse saves a second suite invocation; it is not an independent run on `main` and does not change nightly coverage. To restore unconditional validation, revert the reuse change through a checked PR.

## Local tool setup

Pin Node 22.24.0, Python 3.12, Rust 1.98.1 and requirements-file Ruff/Vulture. Put Python environment outside checkout (managed disposable scratch). Create it once, then activate it only inside the validation subshell:

```bash
python3.12 -m venv '/absolute/outside-checkout/python-quality'
(
  . '/absolute/outside-checkout/python-quality/bin/activate'
  python3 -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: --no-deps -r scripts/python-quality-requirements.txt
)
rustup toolchain install 1.98.1 --profile minimal --component rustfmt --component clippy

# Validation only: the venv never reaches the build or smoke shell, which still uses the pinned rustup 1.98.1 toolchain
(
  . '/absolute/outside-checkout/python-quality/bin/activate'
  export RUSTUP_TOOLCHAIN=1.98.1
  export PATH="$(dirname "$(rustup which cargo --toolchain 1.98.1)"):$PATH"
  npm ci && CI=true npm run validate
)
```

Run `rustup run 1.98.1 npm run desktop:build` from a fresh shell without this venv on `PATH`. If `desktop:build` sees a different compiler release, it stops before resource assembly and prints the command for the required release. Run ordinary smoke with the same toolchain and environment ([build identity](smoke/ownership.md#ordinary-build-identity-and-current-driver-reuse)).

Run `npm ci` in a development checkout to enable the pre-push hook for the clone and its linked worktrees. It leaves an existing `core.hooksPath` alone. The hook runs `npm run comments` and `npm run format` on the working tree, not the commits being pushed. If npm or `node_modules` is missing, it prints a hint and skips; required CI still runs both checks.

Checks never install/rewrite; missing tools fail. Keep actual Cargo/rustc/environment unchanged through build/smoke, not unrelated Homebrew tools. See [Rust guardrails](project-guardrails.md#rust) for hosted Clippy coverage. Python/JS analysis is not typechecking.

## Workflow changes

For workflow-only changes, run `npm run comments` before the first push alongside formatting and the affected CI-profile tests. These focused checks do not replace required hosted Validate on the exact PR head or any applicable Windows qualification.

Keep actions pinned to full commit SHAs in YAML. Update the release tags here in the same change as the pins, not in YAML comments ([comment policy](project-guardrails.md#comments)). The current tags are `checkout` v7.0.1, `setup-node` v7.2.0, `setup-python` v7.1.0, `upload-artifact` v7.0.2, `download-artifact` v8.0.2, `upload-pages-artifact` v5.0.1 and `Swatinem/rust-cache` v2.9.3. The Windows upload and download versions use the same artifact client generation; update and test the handoff together.

`pages.yml` deploys only the static project site in `site/` (plus four existing README screenshots) on pushes to `main` that touch it or on manual dispatch. It runs no app build or Validate job, and `tests/ci-profiles.test.ts` pins its actions and permissions.

## Windows jobs

[Windows](windows.md#on-demand-execution) owns the manual-only, non-required `windows.yml` release checks. Its parallel tests are shared with the [Windows nightly](#windows-tests-nightly). Per scenario host only [six masked synthetic images plus manifest](windows.md#installed-app-scenario-and-narrow-evidence-exception) get three-day upload; the run-scoped candidate hand-over keeps one day; default-off release export is separate. Automated evidence does not cover Windows 10, Windows on ARM as a target, trusted input/full chrome/default onboarding/real integration or source-CLI migration. [Release](release.md#dual-platform-candidate-and-publication-procedure) owns candidate qualification. With `release_export=true`, the [rendered disclosure preflight](release.md#rendered-disclosure-preflight) checks the cut's Windows notes and baseline/schema context before expensive preparation.

### Windows timing and comparison

The verdict job tabulates each job's result, runner label and start/end time. Actions run/job/step UTC timestamps cover queue, setup, dependencies, contract tests, resource assembly, JS/native tests, full build/NSIS, package/verify, backend, installed scenario and eligible artifact handling. Measure creation-to-complete verdict separately from summed actual job duration; neither is the sum of nested helper spans. Source/run/attempt, image/toolchain and cache/workload differences belong beside every comparison. Include failed attempts, original failures and retries, not just the fastest green runs.

The existing release timing owner additionally observes source snapshots, build context, producer inventory, member listing, extraction, extracted and producer inventory/hashing, installed admission/capture/replacement and final preservation. Windows build/package/verify/installed invocations print safe `timingObservation` JSON in job logs; only fixed stage names, parent, UTC/outcome/error-class and monotonic duration are reported, never private paths/environment/diagnostics. Private records remain local. Failed/interrupted/incomplete and unobserved spans are distinct from successful zero time. No timing is qualification and no timing log is added to an upload allowlist.

A representative bounded comparison freezes an instrumented baseline and a final candidate, repeats the same full workload on each, records operation counts and phase/whole-run/runner-cost variability, and discloses source/environment confounders and unsupported conclusions. A single historical observation is not an average or speed guarantee. Optimization must preserve current-byte verification, source/context, locking, failure refusal and final settlement; repeated calls alone do not prove redundancy.

The [separate manual development feedback path](windows.md#proposed-manual-development-feedback-path-design-only) is a maintained design only, not a fast release mode or implemented workflow. Full installed qualification remains unchanged.

## Change-gated native nightly

### Windows tests nightly

`nightly-windows.yml` runs at 04:41 UTC or on manual dispatch, only on `main`. PRs and pushes do not allocate Windows. The Linux gate compares the selected SHA to the newest bounded-history run that actually allocated a Windows runner, regardless of outcome. It considers added, modified and deleted paths and both sides of renames. No baseline, incomplete comparison or a known non-ancestor allocates conservatively; denied, malformed or oversized metadata fails visibly without allocating. The gate alone needs Actions read access. Its summary gives the reason and prior outcome: unchanged or irrelevant paths skip even after a failure, and a skip is not a pass. Manual dispatch cannot force an unchanged retry.

The path set in [`scripts/ci/nightly_gate.py`](../scripts/ci/nightly_gate.py) covers Tauri, desktop and CI tooling, Windows workflow and JS build/dependency inputs, local database/platform code, dashboard code exercised by the tests, and enrolled focused tests and helpers. Validate checks that enrolled tests and tracked source with Windows markers stay inside it.

Both callers run the shared [Windows tests](windows.md#on-demand-execution) against the exact selected SHA. Only the scheduled or manually dispatched nightly opts in to native `npm run lint:rust` after resource assembly and before the locked native tests; a lint finding fails the nightly. The `windows.yml` release checks and pull requests do not run it. On a Rust cache miss, a separate compile overlaps production resource assembly; the final locked tests build the app crate against the assembled resources. The always-run tests verdict records outcomes and step timestamps. Only two successful Windows jobs produce a pass. The nightly has no installer, installed scenario, export or upload.

### macOS nightly

Nightly macOS runs 02:17UTC or manual main. Linux metadata gate allocates macOS for first/changed SHA; unchanged skips after an allocated attempt even failed/cancelled/timed-out, or carried successful unchanged decision. Preallocation cancellation is not attempt. Manual cannot force unchanged retry: inspect/repair/new revision. A skip is cost avoidance, not green.

Gate bounds history to 20 runs×20 jobs,10s/1MiB API responses and exact job identities; missing/malformed/denied history fails before allocation. Only gate has Actions-read, all Contents-read. Native checkout must match gate SHA despite main movement. ARM64 macos-15 verifies actual Darwin/arm64.

Full validation uses one Next build, assembly, locked warnings-denied all-target Clippy/native tests and one synthetic Goals Save/restart. No optimized package/full navigation/parallel/images/release/services/Keychain/dialog proof. Reproduce on dedicated ARM64 worktree, same inputs:

```bash
npm ci
CI=true npm run validate
npm run desktop:assemble
npm run lint:rust
rustup run 1.98.1 npm run desktop:test:native
rustup run 1.98.1 npm run smoke:quick -- --scratch '/absolute/canonical/private-task-scratch' --resources-ready
```

Assembler-only follows same-input successful build. Resources-ready verifies fingerprint/all hashes or refuses, never silently rebuilds; other commands retain full meaning. Superseded PR/ref runs cancel; nightly serializes without cancelling allocated work. Actions are pinned and installs locked. [Owned disposition](smoke/ownership.md#preparation-reuse-and-owned-disposal) follows settlement/evidence; macOS images remain local. Record actual stages, not inferred later success.

### Dependency-cache boundary

Nightly and Windows workflows cache npm downloads by lockfile. Only shared Windows tests also cache Cargo registry/git downloads and third-party compiled dependencies, keyed by OS, x64 target, Rust toolchain and `src-tauri/Cargo.lock`. The app crate is rebuilt, never restored from cache. No Validate cache or cached `node_modules`, `.next`, assembled resources, release output or app/SQLite state.

### Deterministic checks and diagnostics

Use focused affected tests early. Trainer changes include real locked-SDK serialized wire checks for batching/prefix/counter presence, prior-visible preload/save/freshness regressions and long-turn trace storage/reload pressure. Native authored round/time comparisons remain distinct from separately authorized live subscription latency/cache/answer-quality proof. Real CLI refusal/DOM/byte-preservation tests remain meaningful boundaries. `npm run smoke:test` runs unittest quietly (`-b -q`): a passing suite prints only its label and summary, and a failing test prints its captured output; rerun one suite without `-b -q` to see all output.

```bash
npm run doctor -- --json
npm run db:status -- --json
npm run validate:ci
npm run build
```

Doctor and database status reports need review before sharing. They report local configuration/version/schema, not remote readiness. Doctor reads no Garmin key and only probes the model for explicitly configured local Ollama chat. Exclude credentials/provider URLs/prompts/GPS/raw data/env values.

#### Vitest timeouts

On a busy Mac, rerun the timing-out file alone; if it passes, rerun the affected set with `VITEST_MAX_WORKERS=2` or, if a full local run is already needed, use `VITEST_MAX_WORKERS=2 npm run validate`. Set it only for that invocation: keep defaults, test selection and time limits unchanged, and let hosted `Validate` on the exact PR head decide instead of repeating full local runs.

Use the shared `tests/temp-directory.ts` helper for test-created temporary folders; close SQLite handles before cleanup. Scope dashboard queries to the relevant panel or dialog while retaining role and accessible-name checks when those are the behavior under test. Existing stable DOM hooks may identify non-accessible structure; do not add product attributes solely for tests.

Unit tests keep Vitest's default 5 s test timeout and default hook timeout. Use the shared `integrationTimeoutMs` from [`tests/test-timeouts.ts`](../tests/test-timeouts.ts) only on tests or hooks that run real tooling or child processes, or exercise a real cross-component deadline longer than the default. Use `integrationChildTimeoutMs` for explicit child-process limits in those tests; it is half the integration limit so two sequential launches can share the budget. Leave product deadlines and fixture values alone.

A test that makes thousands of SQLite commits against its temporary database calls `skipDiskSync()` from [`tests/skip-disk-sync.ts`](../tests/skip-disk-sync.ts) in `beforeEach` instead of lengthening its timeout: every commit otherwise waits for the disk, which is slow on shared runners. Durability across a crash is not what those tests prove.

When elapsed wall time is not the behavior under test, await the observable condition or advance fake time across the boundaries the test proves. Check the expected result and the quiet period for work that must stop, and restore real timers after the test. For file or SQLite snapshot preservation, use `actual.equals(expected)` on Buffers to check every byte without a deep comparison.

The 20 s integration limit leaves headroom over the slowest observed two-launch case (3.4 s locally, 7.7 s in hosted `Validate`) and the 16.4 s hosted whole-file upper bound for the cold guardrails hook. To revisit the limit, measure affected tests locally and on hosted `Validate` at normal concurrency, separate individual or hook timings from file totals, and change the shared constant rather than adding a local override.

## Individual snow split validation

```bash
npx vitest run tests/snow-splits.test.ts tests/snow-split-storage.test.ts tests/snow-backfill.test.ts tests/official-extra-sync.test.ts tests/garmin-extra-backfill-cli.test.ts
```

Add split-heart-rate/stored-split-heart-rate, activity-supplement and adjacent SQL/KPI/local-data/instruction tests for derived-HR or UI changes. [Field contract](garmin-extra-data.md) owns units/clock/support/coverage/backfill rules; tests own numeric edge fixtures, not a duplicate prose test inventory.

Run full ordinary plus [Snow runs](smoke/features.md#finite-authored-snow-runs), synthetic Sync and chat --extra-data. Compact capture selection may omit images, never actions/assertions; disclose omitted proof. Primary history still requires [full-range rehearsal/explicit go](garmin-extra-data.md#explicit-history-backfill).

## macOS desktop validation

[Desktop](desktop.md#validation-and-recovery) owns full commands and required actual setup/lifecycle/state proof. Native tests require assembled resources. Use unsigned current ARM64 bundle outside checkout on disposable populated state, not browser/dev-server readiness. Inspect required images; real integration unavailable remains explicit.

For changed DMG assembly/payload behavior, follow [release](release.md): cheap packaging/metadata/mock tests, ordinary build, mounted final-payload verification and ordinary --release-record smoke. Retain producer lock/identity through every boot. Release CLI/admission diagnostics and runbook-only changes that preserve assembly and launch behavior use executable non-publishing CLI/identity/payload/fake-provider contracts; they do not require launching an app or cutting a release. A routine version/notes-only cut follows the [release run card](release.md#release-cut-runbook), not repeated development QA over the prior-release range. Debug/probe is not ordinary payload proof; foundation grants no real tag/draft/upload/install.

[Smoke ownership](smoke/ownership.md) owns identity/reuse, full versus reviewed feature scope, independent pre-execution image selection, noninterference/preservation/settlement/disposal. Full/two-instance behavioral coverage does not require unrelated baseline PNGs; inspect selected changed-state originals, or justify Screenshot N/A with actual nonvisual assertions. [Catalog](smoke-commands.md) gives commands; [scenario references](dev-bridge.md#detailed-reference) give actual assertions/captures. Synthetic inputs need no personal consent; private/service inputs need exact current authority. Python smoke:test is contracts, not full execution; quick/nightly is intentionally narrow. For missing safe capabilities, follow the [smoke protocol](smoke/protocol.md#task-needed-bridge-and-runner-extensions); never bypass safeguards. Trusted dialogs/input need arranged operator window.

Markdown-table UI changes may deliberately use the [tables gallery](smoke/features.md#finite-synthetic-markdown-table-scenario); its twelve images are a recipe, not every task's image requirement. Documentation-only changes need formatting, links/commands and pinned consumers—not app screenshots merely because docs mention smoke.

### ChatGPT subscription proof boundaries

ChatGPT OAuth/transport/composition/settings tests plus native storage/broker/epoch/cancel tests cover authored mechanics. Returning authorization must reuse selected issued client **before** callback; known pending client retries versus unknown remote refusal remain distinct. No test borrows normal credentials. [Fictional Settings](smoke/settings.md#finite-chatgpt-settings-presentation) gives nine inspected images, not OAuth/inference. Shared lifetime changes need full ordinary plus affected chat/eligibility/summary. [Real service](chatgpt.md#verification-boundary) needs separate account/usage/data/window authority.

<a id="official-personal-api-reader-dormant"></a>

## Official Personal API reader

Official client/FIT/coverage/reader/mixed-provenance and composed-Sync tests cover wire/archive/normalization/SQLite with authored fixtures. [Synthetic Sync](synthetic-sync-smoke.md) exercises actual native official path. Neither proves account/device/rate-limit/terms behavior or uses a real key. Never use personal recordings as public FIT fixtures.

## Generated Next.js declarations

next-env.d.ts/.next are ignored framework output, never hand-edited/committed. Fresh npm ci then typecheck/validate runs next typegen before tsc; failure stops. Builds/assembly regenerate too. No browser server or restored tracked declarations needed.

## Task process guardrails

[Developer process](developer-process.md) owns same-task data reconciliation/cleanup/deferral. Live checks require separately authorized services/secrets and disposable populated state, not primary mutation authority:

1. Native chat/Profile loads without app sign-in; doctor flags non-loopback exposure.
2. Native [Garmin setup](garmin-auth.md), Save/reopen/explicit Verify, no secret/raw-error exposure or old connector mutation.
3. Finite approved live Sync, cancel/settle/restart/explicit Continue and passive no-replay/scope/finality/preservation. Product maxima are not test authority; no checkpoint reset/exhaustive backfill.
4. Targeted imported detail: normalized coverage or supported failure, archive redacted/in-memory FIT, interruption/repeat idempotence.
5. Exact configured provider on no-tool coaching/grounded SQL+same-turn math/reference/gaps with transparent criteria. Optional loopback Ollama is independently prepared; record bounded statuses/timing/redacted evidence, not hidden app rubric or model-only arithmetic.
6. Restart persistence/Profile edits and separately authorized chat/Profile, memory and Garmin deletion on copies under distinct [scopes](source-beta-readiness.md#local-data-lifecycle).

Deterministic tests remain usable without credentials but are not service proof. Validation grants no release/deploy or primary/unrelated-process control.
