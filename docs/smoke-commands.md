# Smoke command catalog

Use `npm run smoke:help -- list`, `search <literal terms...>` or `show <id>`. Discovery reads this file; it never prepares/builds/launches or selects coverage/authority. Runner `--help` owns flags.

Read the [playbook](dev-bridge.md) once for setup, impact selection, image inspection and settlement. Below, `$scratch` is the canonical allocator-returned task root, `$bundle` the current physical ordinary ARM64 bundle, and `$selection` an authored database-only selection. Run plain npm from the physical task checkout, in the same build/run environment. Ordinary scenarios require `npm run desktop:build`; debug runners build/verify their own resources. Private input needs separate exact authority. All synthetic/debug results exclude real-service, primary-app and trusted-input proof unless explicitly stated. Linked scenario owners define assertions and captures; catalog summaries do not replace them.

## help — Read-only smoke command discovery

`npm run smoke:help -- list`

Find catalog entries and read their effects and limits without preparing data, building or launching.

## test — Build-free Python smoke tooling tests

`npm run smoke:test`

Run the desktop, CI and demo Python unittest suites. They check tooling contracts, not live app behavior. [Validation](validation.md#deterministic-checks-and-diagnostics).

## prepare — Authored input preparation; no launch

`npm run smoke:prepare -- --scratch "$scratch"`

After `npm ci`, exclusively prepares synthetic SQLite/provenance. Use the stdout record containing `prepared`, then `<prepared>/selection.json`; disposition is separate. Pass the task root, not a category child. Outputs survive immediate exit, not scheduled expiry. No runtime proof. [Inputs](smoke-inputs.md).

## parallel-chat — Trainer WebView connection isolation

`npm run env -- python3 scripts/demo/parallel_chat_smoke.py --scratch "$scratch" --bundle "$bundle"`

This regression needs an actual WKWebView: request-mocked or Node tests cannot detect per-origin HTTP/1.1 starvation. It opens a quiet owned demo copy with eight authored, independently held provider replies, exercises history/New chat/Sync/Cancel while they overlap, checks persistence and captures expanded and collapsed markers wide and narrow. Prepare the task's `evidence/screenshots` directory first and inspect the four originals. No live provider, OS input or private data. The closed demo `parallel-chat` steps select only numbered fixture rows, use existing Trainer controls and return only `ok` and `ready` booleans.

## demo — Editable demo fixtures, scripted chat and scene capture

`npm run demo:build -- --dataset outbeat-demo --scratch "$scratch"`; `npm run demo:open -- --dataset outbeat-demo --bundle "$bundle" --scratch "$scratch"`; `npm run demo:scene -- --scene <file> --bundle "$bundle" --scratch "$scratch"`; `npm run demo:record -- --upstream <https base URL> --model <id> --out <file>`

Fictional or sanitized JSON builds a verified database and keyless settings. `demo:open` presents an owned copy of the ordinary build on that data with keyless scripted chat and stays open until stopped. `demo:scene` uses the same admission to render local app-view PNGs and stepped JPEG frames for video (`ffmpeg`), or opt in to an owned macOS window still/recording with Screen Recording permission. `demo:record` records scripted replies through a loopback proxy and needs exact provider, model and spend approval. Scene rendering is not a regression run; no private or service authority. [Fixture owner](demo-fixtures.md) · [Scene owner](demo-scenes.md).

## demo-import — Reviewed real-data import into demo fixtures

`npm run demo:import`

Turn an explicitly approved local Outbeat selection into demo fixture files. Follow the [real-data import procedure](demo-fixtures.md#real-data-import) for private review and sanitization; never target the running app.

## snow-runs — Ordinary authored individual snow run table and coverage

`npm run smoke:snow-runs -- --scratch "$scratch" --bundle "$bundle"`

Full two-instance behavior plus independently selected Snow images prove populated/preserved tables, unsupported/unknown coverage and honest clock/zone/window limits through real SQLite/HTTP/UI. [Snow scenario and exact masks](smoke/features.md#finite-authored-snow-runs).

## ordinary — Full ordinary synthetic native regression

`npm run smoke:ordinary -- --scratch "$scratch" --bundle "$bundle"`

Two isolated nonactivating copies exercise navigation, Goals save/restart, security and responsive geometry. Success PNGs default to none; `--plan-only` lists finite image opportunities, and `--capture KEY=REASON --image-basis '<scope>'` selects changed-state proof independently of behavior. [Image contract](smoke/ownership.md#full-baseline-and-captures). Shared/native/mask or uncertain changes require full plus affected features. `--prepare-only` launches nothing and is not a pass. [Coverage and ownership](smoke/ownership.md#ordinary-artifact-isolated-scenario).

## about — Ordinary full baseline plus public About window

`npm run smoke:about -- --scratch "$scratch" --bundle "$bundle"`

Full ordinary regression plus the About window: concise menu entries, open/Escape/reopen/Close, fixed link destinations and rendered metadata checked against the bundle's recorded Git provenance. Quiet smoke never activates links; presented-browser proof is separate. Inspect any About PNG you rely on. [Protocol](smoke/protocol.md).

## geometry — Ordinary Trainer native geometry and restore

`npm run smoke:geometry -- --scratch "$scratch" --bundle "$bundle" --full`

Finite Trainer outer-frame proof: initial usable-desktop fill, native move/resize with settled quit/fresh-boot restoration, and a fixed narrow viewport isolated on another boot. `--full` keeps the shared native full baseline. Select `window-geometry` captures with `--capture` only for visual geometry work. [Protocol](smoke/protocol.md).

## synthetic-sync — Ordinary authored Sync/import/cancel/discovery/finality

`npm run smoke:history -- --scratch "$scratch" --input-file "$selection" --bundle "$bundle" --synthetic-sync`

Follow the [build/run card](synthetic-sync-smoke.md). Twelve operations use the official reader against an authored loopback Personal API, including old-connection upgrade; stopped 6/14 seeding proves presentation only. No private key, Garmin or provider. macOS `--no-external-tools` denies Python/uv/uvx. Existing-data setup, not blank onboarding. [Scenario](smoke/sync.md#current-finite-synthetic-sync-scenario).

## history-setup — Ordinary keyless fresh/existing onboarding and history limits

`npm run smoke:history -- --scratch "$scratch" --input-file "$selection" --bundle "$bundle"`

Blank Create and populated Use existing, Finish, saved launch and optional limit Save/restart; Sync remains keyless idle. Opt in with `--garmin-startup` for the required-key route, fixture-backed checks and startup/error captures (macOS). [Setup contract](smoke/sync.md#bounded-ordinary-history-setup-and-copied-token-sync). For refusal of an authored v1 settings file, use `--refuse-v1` instead of `--input-file` ([recovery contract](smoke/settings.md#ordinary-v1-settings-refusal)).

## dependency-guidance — Ordinary authored missing/rejected/rate-limited/healthy connection presentation

`npm run smoke:history -- --scratch "$scratch" --input-file "$selection" --bundle "$bundle" --dependency-guidance`

Four fixture connection states, one Sync each, healthy explicitly cancelled. Verify stop reasons, offline navigation and wide/narrow help. Cannot combine synthetic-sync/private/continuation scopes. [Contract](smoke/sync.md#finite-connection-recovery-evidence).

## composer — Ordinary keyless model choice and draft persistence

`npm run smoke:ordinary -- --scratch "$scratch" --bundle "$bundle" --composer-footer`

Authored catalogs, no send: explicit choice, draft/restart and wide/narrow normal- and short-height checks, with images independently selected; not OS popup proof. Full default; reviewed local feature changes may select `--smoke-scope feature --impact local-feature --impact-basis 'reviewed change'`. [Composer](smoke/ordinary.md#opt-in-composer-footer-evidence).

## eligibility — Ordinary mixed and empty keyless model catalogs

`npm run smoke:ordinary -- --scratch "$scratch" --bundle "$bundle" --model-eligibility`

Implies composer. Both mixed and all-ineligible catalogs remain required in feature scope: unavailable intent, no fallback and replacement/restart; image selection never removes either configuration. [Eligibility](smoke/ordinary.md#missing-key-eligibility-evidence).

## conversations — Ordinary authored create/rename/select/delete lifecycle

`npm run smoke:ordinary -- --scratch "$scratch" --bundle "$bundle" --conversation-selection`

Default preparation verifies an empty-chat variant, never clears borrowed input. Only two fixed run-attributed chats are created/deleted. Synthetic clicks exercise Cancel and Delete in the app’s confirmation panel, not hardware input. Full default; reviewed local feature scope available. [Conversation contract](smoke/ordinary.md#opt-in-conversation-selection-evidence).

## summary-seed — Authored Memory input for a stopped smoke copy

`npm run smoke:summary:seed -- <owned-ordinary-run-root>`

Seed authored conversation and Memory state in a fresh, current-schema ordinary run copy. No provider calls; not a scenario or a migration. [Memory lifecycle](smoke/ordinary.md#keyless-summary-producer-lifecycle).

## summary-lifecycle — Ordinary keyless Memory storage/recovery/controls

`npm run smoke:ordinary -- --scratch "$scratch" --bundle "$bundle" --summary-engine --summary-part lifecycle`

Missing-key scheduling, diagnostic disclosure/Retry, manual edits, Clear/Off and restart; no real generation. Reviewed lifecycle scope may omit unrelated groups, never admission/settlement. Cannot combine composer/conversation. [Lifecycle](smoke/ordinary.md#keyless-summary-producer-lifecycle).

## summary-presentation — Ordinary fixed Memory/Densify/history presentation

`npm run smoke:ordinary -- --scratch "$scratch" --bundle "$bundle" --summary-engine --summary-part presentation --summary-family densify`

Repeat `densify`, `overview` or `history`; omission selects all. Fixed renderer adapter proves hooks/geometry, not inference, actual acceptance persistence or engine progress. Only exact fixture actions may mutate. [Presentation and scope](smoke/ordinary.md#manual-densify-presentation-evidence).

## summary-native-copy — Opt-in real native responder; replaces system clipboard

Add `--summary-native-copy` to lifecycle, never presentation-only. Explicit selection replaces the system clipboard with authored text using owned WKWebView `selectAll:`/`copy:`; never reads/restores previous contents or uses global input. Full two-instance plus affected Memory proof applies. Not hardware shortcuts/default menu proof. [Effect and refusals](smoke/ordinary.md#integrated-keyless-memory-controls).

## summary-settings — Ordinary keyless Memory catalog/history-limit Save/restart

`npm run smoke:summary:settings -- --scratch "$scratch" --bundle "$bundle"`

Fresh authored copy: legacy binding/Cancel/Save, independent summary identity, On/Off restart and required/cleared dates while preserving legacy fields. No keys/backlog/provider calls. [Settings states](smoke/settings.md#keyless-ordinary-summary-settings-round-trip).

## native — Debug synthetic navigation/Profile/Goals regression

`npm run smoke:native -- --scratch "$scratch"`

Two debug copies, hydrated navigation and Goals save/restart with sanitized Profile-subtree images. Optional private input requires exact grant/provenance. Debug HOME isolation is not ordinary routing or full-window proof. [Debug baseline](smoke/settings.md#run-the-representative-scenario).

## health — Debug synthetic Daily/Weekly/Monthly Health comparison

Add `--health-comparison` to `smoke:native`. Authored missing/partial/zero dates; authorized private input needs eligible coverage. Historical gap seeding is allowed only on new owned copies and recorded separately. Only authored Calories/Sleep stages have finite unmasking. [Health contract](smoke/settings.md#finite-daily-health-comparison-scenario).

## settings — Debug keyless Settings/catalog/provider-field presentation

`npm run smoke:settings -- --scratch "$scratch" --input-file "$selection"`

Debug resources build unless verified `--resources-ready`. `--provider-fields`, `--chatgpt-presentation` and `--dependency-guidance` use fake keys/registration/help only. No real login/MFA/adoption/picker/Finish or ordinary Settings authority. [Variants](smoke/settings.md#closed-keyless-native-settings-smoke).

## live-settings — Debug synthetic live apply; owned fake loopback service

Add `--live-settings` to `smoke:settings`. Exclusive owned `127.0.0.1:11435` fixture or refusal; fake catalog/keys, live acknowledgment, restart modal and old/new stream settings. May stop only its owned backend, not a PID or normal app. Not provider readiness. [Contract](smoke/settings.md#finite-live-settings-evidence).

## chat — Ordinary authored chat/tool/persistence smoke

`npm run smoke:chat -- --scratch "$scratch" --bundle "$bundle"`

Owned loopback provider proves JSON/NDJSON, tools, persistence and fresh-boot history. Mutually exclusive variants: `--terrain-tuning` for effective parameters on tool wire and in-memory reset on restart; `--memory-curation` for routine curation and privacy exclusion; `--activity-images` for four rendered panels; `--extra-data` for nonvisual recovery/known-ID/SQL/math evidence; `--provider-error` for one authored HTTP 403, safe diagnostics and masked native rendering after restart. No semantic-quality claim. [Chat scenarios](smoke/features.md#finite-authored-ordinary-chat-proof).

## tables — Ordinary authored Markdown table layout

`npm run smoke:tables -- --scratch "$scratch" --bundle "$bundle"`

Synthetic plan/review/chat tables and Profile; twelve wide/narrow/scroll-edge captures and containment/header assertions. Masks refuse unexpected cells. [Table contract](smoke/features.md#finite-synthetic-markdown-table-scenario).

## terrain — Ordinary authored activity Terrain presentation

`npm run smoke:terrain -- --scratch "$scratch" --bundle "$bundle"`

Three fictional hikes: real analyzer/UI with supported/partial/capped grids, scrolling, both sliders and Reset. `--tuning-captures-only` keeps all behavior and structural checks but captures just default, tuned and reset. No GPS/private service or visible chart-highlight proof. [Terrain](smoke/features.md#finite-authored-terrain-presentation).

## title-memory — Ordinary authored title retry, memory backoff/park/Retry and failure record

`npm run smoke:title-memory -- --scratch "$scratch" --bundle "$bundle"`

An owned loopback provider answers chat and fails title/summary requests with HTTP 503 a fixed number of times. Proves one automatic title retry, the 1/5/30-minute memory schedule then park, restart without replay, the chat notice and Memory dot, explicit Generate title and Retry, and the owner-only failure record. Retries 2–3 are made due on the stopped copy after their delay is verified. About 3 minutes. [Scenario](smoke/ordinary.md#authored-title-and-memory-provider-failure-recovery).

## activity-labels — Ordinary authored activity list/detail labels

`npm run smoke:activity-labels -- --scratch "$scratch" --bundle "$bundle"`

Three fictional strength/gravel/hiking summaries with exact selection and wide/narrow labels/containment. No arbitrary IDs/selectors. [Labels](smoke/features.md#finite-authored-activity-labels).

## weekly-kpis — Ordinary authored Plan/Progress presentation and Refresh

`npm run smoke:weekly-kpis -- --scratch "$scratch" --bundle "$bundle"`

Actual two-week Refresh/persistence plus fixed score/gap/layout proof. `--automatic-points` adds declared-rule evidence; `--refresh-only` is a smaller release-risk scope, not full presentation. `--comparison` instead runs the read-only historical comparison with wide/narrow captures, Clear, period changes and restart. `--storage-error` instead verifies a malformed Weekly document in an owned synthetic database: the safe error is visible, malformed bytes are unchanged, and the masked image reveals only the exact authored error. [KPI contract](smoke/features.md#finite-authored-weekly-kpis).

## weekly-kpi-chat — Ordinary authored KPI tool/chat wiring

`npm run smoke:weekly-kpi-chat -- --scratch "$scratch" --bundle "$bundle"`

Exclusive fake provider and closed 16-call sequence: preload-backed establishment/assessment/correction, adaptation with canonical recovery, no-save, read-only unavailable-version/empty-week evidence, automatic points and restart, plus a previous-week rescoring with one visible rejection and corrected retry, one separate preloaded General Plan concurrent-edit rejection and three further previous-week calls, then six calls redefining an assessed previous week onto its original KPI, measuring it with a previous-week recipe and stating the reported totals. Textual tool/SQLite evidence, not KPI screenshots or real reasoning. [KPI chat](smoke/features.md#finite-authored-weekly-kpis).

## quick — CI-minimal debug synthetic Profile; not full regression

`npm run smoke:quick -- --scratch "$scratch"`

One Profile/Goals save/restart, no images or broad regression. Verified `--resources-ready` requires exact source/inventory. `--llm-debug` adds four inspected subtree images and WebView-local generated keys, not hardware/global-input/focus proof. Nightly workload unchanged. [Quick](smoke/settings.md#ci-only-synthetic-quick-scenario).

## release-audit — Static ordinary audit plus instrumented denial probe

`npm run smoke:release -- --scratch "$scratch" --input-file "$selection"`

After ordinary build: inventories that bundle, launches a separate denial probe without control/capture. Not ordinary-artifact launch, tag/publication/install or primary restart. DMG handoff separately selects `--release-record` on supported consumers. [Audit](smoke/ownership.md#production-exclusion-and-required-artifact-evidence).

## windows — Restricted platform-specific installed Windows scenario

`npm run smoke:windows -- --help` · `npm run smoke:windows-upgrade -- --help`

Follow the [Windows runbook](windows.md#installed-app-scenario-and-narrow-evidence-exception), not macOS recipes. Explicit hosted install/uninstall on a selected host (Server 2025 x64 or Windows 11 ARM with x64 emulation) and the [upgrade check](windows.md#upgrade-check); only six authored masked PNGs and sanitized manifest per host have the three-day upload exception. No hardware-input, normal onboarding or real-service claim. Release export is separate authority.

## composition — Source-backed ordinary synthetic semantic actions

`npm run env -- python3 scripts/desktop/ordinary_composition_example.py --scratch "$scratch" --bundle "$bundle"`

Trainer → Sync → Trainer navigation, not Garmin reads. `Scenario` / `run_scenarios` shares launch/settlement for source-attributed assertions and compatible authored configuration; no arbitrary loader, private/paid permission or sandbox claim. [Callable contract](smoke/protocol.md#importable-guarded-compositions).
