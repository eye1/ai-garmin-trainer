# Isolated programmatic native smoke

Select relevant evidence here; detailed contracts are **on demand**, not a prerequisite reading list. [Developer process](developer-process.md) owns delivery gates. No Start, private/service, install or primary-app authority follows.

## Read by task type

```bash
npm run smoke:help -- list
npm run smoke:help -- search sync import
npm run smoke:help -- show synthetic-sync
```

Discovery reads the [catalog](smoke-commands.md), never prepares/builds/launches. Search matches all literal terms case-insensitively. Read selected prerequisites/effects/limits, then runner `--help` for flags. No impact inference or automatic execution.

- **Sync/import:** [build/run card](synthetic-sync-smoke.md), `synthetic-sync`; onboarding: `history-setup`; offline help: `dependency-guidance`.
- **Navigation/Profile/shared native:** `ordinary`, full plus affected features.
- **Features:** search `chat`, `terrain`, `tables`, `activity-labels`, `weekly-kpis`, `summary`, `composer` or `conversations`. Weekly lookup/recovery uses [authored KPI chat](smoke/features.md#authored-kpi-chat); KPI rendering/Refresh uses the separate presentation scenario.
- **Settings:** `summary-settings` ordinary; `settings`/`live-settings`/`health` debug—different evidence.
- **Real service:** No real-service runner exists; real-service evidence needs a new task with explicit authority.
- **Demo data, screenshots, video:** `demo`: [open demo fixtures](demo-fixtures.md) with scripted chat or [render a scene](demo-scenes.md) into app-view stills and stepped frames.
- **Build/admission/extension:** relevant [reference](#detailed-reference), no bypass/retry loop.

## Prepare and build

1. **Physical canonical task checkout and bundle**, plain npm, same build/run environment. Resolve aliases with `pwd -P`. Direct Python, `npm --prefix` or changed PATH/PYTHONPATH can invalidate identity; never rewrite a rejected stamp.
2. Resolve scratch (`pivan-harness task-scratch path "$PIVAN_TASK_PATH" --create`). Pass canonical root, **not evidence/disposable child**. Already owned/private; never chmod/adopt insecure input. Runners own categories/copies.
3. Synthetic default needs no personal-input approval. History/Settings selection: `npm run smoke:prepare -- --scratch "$scratch"`; stdout object with `prepared` → `<prepared>/selection.json` (disposition is separate). Never discover normal DB/settings/env/keys/tokens; private routes require current exact [grant/provenance](smoke-inputs.md).
4. `npm ci` when needed; ordinary: `npm run desktop:build` (full unsigned ARM64). Debug builds/verifies host/resources; `--resources-ready` mismatch refuses. Existing output is not identity. Settle any cold `npm run knip` (it writes Jiti config cache under `node_modules/.cache/jiti`) before `desktop:build`; Vitest's temporary ESLint probes use reserved Git-ignored names, so they do not affect ordinary source identity. Do not overlap full validation with the ordinary build: type generation and Next build can share output. Only ordinary runner has narrow driver reuse; others need exact full source. [Build identity](smoke/ownership.md#ordinary-build-identity-and-current-driver-reuse).

For ordinary smoke on macOS, run this from the task checkout after tool setup and dependency install. The subshell keeps the build and smoke in the same shell context, including PATH exports and nesting:

```bash
(
  cd -P . &&
    scratch="$(pivan-harness task-scratch path "$PIVAN_TASK_PATH" --create)" &&
    npm run desktop:build &&
    npm run smoke:ordinary -- --scratch "$scratch" \
      --bundle "$PWD/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Outbeat.app"
)
```

## Run and judge

- When invoking from a Bash tool, set its timeout above the whole selected smoke lifecycle, including preparation and shutdown.
- Ordinary defaults full/two-instance **behavior**, with no successful-run PNGs until explicitly selected. Use `--plan-only` to inspect finite image opportunities, then `--capture KEY=REASON` and `--image-basis` for actual changed visual invariants/adjacent risks; [image selection](smoke/ownership.md#full-baseline-and-captures) owns syntax, omissions and compatibility. Nonvisual work records justified Screenshot N/A plus actual behavioral results; zero images is never a visual pass. Feature scope requires reviewed impact/basis and named groups. Shared native/controller/admission/config/DB/process/identity/mask/UI or uncertainty needs **full plus affected features**; saved task obligations remain. [Selection contract](smoke/ownership.md#risk-selected-ordinary-feature-smoke).
- Launch only owned nonactivating copies. No operator singleton, global input/focus, real Garmin key or normal config fallback. Ordinary keeps HOME unchanged; debug intentionally isolates HOME. No key read-back. The explicitly selected `summary-native-copy` exception **replaces the system clipboard** with authored text and never reads/restores prior contents.
- Verify artifact/run/boot/backend **and hydrated renderer**, not only listener/200. Command success is action completion, not import/generation settlement. **Timeout means effect unknown, not rollback.** Stop mutations, retain failure, inspect state; only bounded read-only observation may poll.
- Check selected assertions, original preservation, owned shutdown/endpoints/leases and separate disposition receipt. `--prepare-only` is zero launches/no pass. Saved PIDs/broad process names grant no cleanup.
- Inspect each relied-on original PNG and record visible result/source/hash/limits. Masks hide private content; fixed presentation, actual lifecycle, trusted OS input and real services are distinct proof. No screenshot/exit-code/fixture can substitute for missing proof. macOS images stay local/uncommitted/unuploaded; Windows has its own narrow exception.
- Retain failures; no copy-back/original chmod/worktree-alias or borrowed-input deletion. Preparation survives exit, **not scheduled expiry**. Immediate disposal and retention differ; select necessary compact/non-reconstructable evidence before closure. [Ownership/recovery](smoke/ownership.md).

## Detailed reference

Deep links route below. Read relevant sections only for changes, diagnosis or exceptions.

<a id="installed-windows-scope"></a>
<a id="ordinary-artifact-isolated-scenario"></a>
<a id="final-dmg-payload-handoff"></a>
<a id="risk-selected-ordinary-feature-smoke"></a>
<a id="production-exclusion-and-required-artifact-evidence"></a>
<a id="ordinary-build-identity-and-current-driver-reuse"></a>
<a id="preparation-reuse-and-owned-disposal"></a>
<a id="evidence-and-recovery"></a>

**[Ownership, build identity, resource lifetime, evidence, DMG and Windows](smoke/ownership.md)**

<a id="importable-guarded-compositions"></a>
<a id="task-needed-bridge-and-runner-extensions"></a>
<a id="before-use-contract-and-validation-recipe"></a>
<a id="planning-examples-not-newly-implemented-commands"></a>
<a id="keep-evidence-classes-distinct"></a>
<a id="narrow-protocol-and-result-semantics"></a>

**[Protocol, guarded compositions and before-use extension](smoke/protocol.md)**

<a id="keyless-summary-producer-lifecycle"></a>
<a id="authored-paused-summary-diagnostic-recovery-t0343"></a>
<a id="integrated-keyless-memory-controls"></a>
<a id="manual-densify-presentation-evidence-t0287"></a>
<a id="fixed-memory-presentation-evidence-t0279"></a>
<a id="opt-in-composer-footer-evidence"></a>
<a id="missing-key-eligibility-evidence"></a>
<a id="opt-in-conversation-selection-evidence"></a>

**[Memory lifecycle/presentation, clipboard, composer and conversations](smoke/ordinary.md)**

<a id="bounded-ordinary-history-setup-and-copied-token-sync"></a>
<a id="current-finite-synthetic-sync-scenario"></a>
<a id="finite-dependency-guidance-evidence"></a>
<a id="finite-connection-recovery-evidence"></a>
<a id="independent-real-service-evidence-gate"></a>

**[History setup, synthetic Sync and independent real-Garmin gate](smoke/sync.md)**

<a id="keyless-ordinary-summary-settings-round-trip"></a>
<a id="run-the-representative-scenario"></a>
<a id="closed-keyless-native-settings-smoke"></a>
<a id="finite-chatgpt-settings-presentation"></a>
<a id="finite-live-settings-evidence"></a>
<a id="finite-daily-health-comparison-scenario"></a>
<a id="ci-only-synthetic-quick-scenario"></a>
<a id="opt-in-synthetic-llm-disclosure-evidence"></a>

**[Ordinary summary Settings; debug Settings, Health and quick/disclosure](smoke/settings.md)**

<a id="finite-synthetic-markdown-table-scenario"></a>
<a id="finite-authored-ordinary-chat-proof"></a>
<a id="finite-automatic-memory-cleanup-proof-t0304"></a>
<a id="finite-privacy-and-original-date-import-repair-t0305"></a>
<a id="same-call-semantic-privacy-proof-t0306"></a>
<a id="selected-activity-images-t0303"></a>
<a id="finite-authored-terrain-presentation"></a>
<a id="finite-authored-activity-labels"></a>
<a id="finite-authored-weekly-kpis-t0319"></a>
<a id="declared-automatic-point-proof-t0336"></a>

**[Authored chat/privacy/images, tables, Terrain, activity labels and KPIs](smoke/features.md)**
