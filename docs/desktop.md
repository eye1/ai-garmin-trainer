# Local macOS desktop runtime

Tauri supervises a private loopback Next.js/Node backend on **macOS Apple Silicon** and [Windows 11 x64](windows.md), retaining React/HTTP/NDJSON/Next after()/SQLite/tools. It is not a browser product or Rust domain rewrite. [Release](release.md) owns unsigned/non-notarized distribution. No auto-update, login item or background service.

## Build and run

Use ARM64 macOS, Xcode/CLT, Rust, Node 22/npm and Python 3.12 for developer scripts. The app bundles Node and needs no Python/uv/uvx; Ollama is independently operator-managed.

```bash
npm ci
npm run desktop:build
open 'src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Outbeat.app'
```

Bundle runs outside checkout. `desktop:dev` rebuilds production resources and opens native development host, not HMR/browser server. Rebuild changes; quit/reopen startup-only settings. Native startup and Settings HTML work without the backend. Maintenance CLIs neither serve nor configure desktop.

Build uses `--no-sign --no-binary-patching`; never disable Gatekeeper/sign/install to bypass errors. Build with the pinned rustup 1.98.1 toolchain ([setup](validation.md#local-tool-setup)); Homebrew rustc fails to load proc-macros (E0463) at Tauri's macOS deployment target. [Nightly](validation.md#change-gated-native-nightly) reuses one production backend build with assembler-only `desktop:assemble`; this is not release packaging/ordinary smoke. Assemble-only requires same inputs; `desktop:resources` builds and assembles.

### Reproducible resources

Locked runtime inputs pin Node 22.24.0/archive hashes for native macOS ARM64/Windows x64. Assembly checks target, archive/SQLite ABI and launcher imports. Production Next/SQLite/launcher/OAuth resources exclude private env/data/keys/logs and development material. Garmin HTTPS/FIT is in-process, not packaged Python. [Redistribution](redistribution.md) owns required license/source/patch inventory.

Resources are immutable: no ISR disk flush/image optimization, bounded memory cache. Trusted config survives Next env reset; provider values never enter serialized build config. Private/WebView state stays outside bundle. Vendor/framework output is discarded except bounded startup vocabulary. [Ordinary identity/reuse](smoke/ownership.md#ordinary-build-identity-and-current-driver-reuse) binds source/build context/full inventory; rebuild legacy artifacts, never relabel them.

## Explicit private-state adoption

Settings replaces env loading. No cwd/home/adjacent discovery, old pointer import or generic env editor. Re-enter supported values; preserve originals.

**Create new database** requires genuine blank installation and unused destination outside source/bundle under existing private parent. Migrate in memory, then native stages/fsyncs/readonly-verifies/exclusively publishes under pinned parent/target lease. Never replace files/sidecars/aliases/unknown leases or migrate a selected existing file writable.

**Use existing data** requires canonical absolute compatible DB, no alias/expansion/URL/relative path. It becomes writable: **first quit other owners**, **evaluate on a disposable populated backup**, then obtain separate primary-cutover approval. Existing selection/startup checks schema/integrity readonly; missing/corrupt/old/unsupported refuses, never initializes/migrates.

Source tools and the desktop backend share one writer lock: an exclusive SQLite lock held on `<database>.trainer-lock` for the writer's lifetime. The operating system releases it when that process ends, including a crash, kill or power loss, so a leftover file never blocks the next start. A live holder refuses the second writer; macOS also rejects other open-file owners. Never kill listeners to force admission. A `<database>.trainer-writer` file from older builds is ignored.

### Private document and catalog

Canonical app-config `com.codexa.garmin-trainer.desktop/settings-v3.json` stores version 3 fields/keys/chatCatalog and optional Garmin key. Older builds refuse unsupported additions. Retired connector/token/executable fields remain inert preserved compatibility metadata, never forwarded/editable.

Require directory 0700/file 0600, current uid, regular single-link/no alias, max 128KiB. Pinned no-follow reads, exclusive staging/fsync/atomic rename protect publication, and the next save in a directory removes private staged copies that a killed save left there; insecure existing objects refuse, never chmod/adopt. It is **plaintext, not encryption**: same-user/privileged processes/backups can read it. Never log/export/commit it; no Garmin password/MFA/token payloads.

Catalog max 32 entries, durable ID 80/model ID 256/optional legacy name 80 characters; names hidden but round-trip. Invalid names/duplicates/compatibility refuse. Trainer's DB-persisted explicit choice is independent, not a default ([runtime](local-runtime.md#runtime-trainer-model-preference)). Shared validation/readonly DB checks precede writes. Removed technical editors/five executable overrides persist hidden/inert. No arbitrary command/env/transport/origin/identity settings. Debug traces are always enabled by policy, not a misleading toggle.

### Provider-failure record

Native creates `<private app data>/diagnostics` (0700, no-follow; isolated runs use their run's `app-data`) and passes it to the backend. Each title or memory provider failure appends one JSON line to `provider-failures.jsonl` (0600): time, purpose, stage, category, validated status, request/response IDs, elapsed time, provider, model ID, attempt and outcome. It never holds prompts, titles, summaries, replies, raw errors, account data, tokens or paths. The file rotates at 512 KiB to one `.1` file and drops lines older than 30 days at startup or rotation; a write failure never affects the operation. Settings → Diagnostics → **Show diagnostics folder** opens only that fixed folder in Finder (isolated runs report it without opening it). On Windows the app cannot open the folder yet and reports that it could not open.

### History and memory controls

Auto-sync is a default-On startup-only switch beside Garmin history. Its [hourly latest policy](sync-and-health.md#hourly-auto-sync) is independent of renderer visibility; it never imports older data automatically.

History limit On reveals required YYYY-MM-DD; Off hides/disables, preserves toggled draft but Off-and-Save clears saved limit. No manufactured date. Invalid saved text stays visible for correction; blank selects automatic discovery after reopen, not proven remote inception.

[Settings](settings.md) owns model/key/Memory controls; [memory](memory.md) owns use/privacy. Catalog and key controls persist through row edits/correction/reconciliation.

### First-run commit and retry

Native captures genuine absence once; corrupt/unsupported/crashed installations do not become blank. Finish validates local config and [checks the required Garmin key](garmin-auth.md#key-presence-and-replacement) before DB creation, then commits DB/settings separately and waits for owned readiness. No cloud model call, login or explicit Sync. Eligible hourly latest work starts only after backend readiness. Duplicate operations serialize.

Cancel/quit is not rollback. Retry reconciles exact committed DB identity or opens committed settings only. After DB-only commit/relaunch, select retained file as existing. Unknown versions remain untouched; use compatible build/forward fix, not deletion/permissions/env fallback.

### Save and live activation

Save [checks a newly entered Garmin key](garmin-auth.md#key-presence-and-replacement), then commits privately **before** live-applying only catalog, the shared provider-key slots and the Mapbox token. Require exact boot/generation/revision acknowledgment; admitted work retains its captured snapshot and Trainer choice is never rewritten. Everything else waits explicit quit/reopen.

No backend/busy/refusal means saved/not-applied; deadline/disconnect means saved/live outcome unknown. Reload reconciles metadata without replay. Unresolved uncertainty refuses another write; stale/invalid/precommit failure preserves prior bytes.

Restart notice requires confirmed durable commit and a field changed by this Save still differing from effective startup. Default-equivalent/repeated/live-only Saves with old pending state, or restoration to active values, do not prompt. Unknown commit/projection/failed reload suppresses notice but retains warnings. One notice dialog shows restart copy, a native `warning` (fixed allowlisted sentences, also kept in the status text) or both; it focuses OK, traps Tab, dismisses via OK/Escape, restores focus and never restarts. Dismissing it, or a clean ordinary Save or successful Cancel, closes Settings through `settings_close`: setup-only, hide-only, sharing the window-close cleanup, refused (Settings stays open) when Trainer is absent and never quitting. Close/reload clears a stale notice without closing. First-run Finish opens Trainer on readiness; an inconclusive key warning stays visible in Settings.

### Older settings files

Selection checks for v3, then v2, then v1, even if the file is unreadable, corrupt or aliased. Startup uses v2 read-only: explicit provider intent survives missing keys; the old auto setting captures determinable DeepSeek-first/OpenAI intent without ongoing fallback. An explicit Save exclusively publishes v3 and preserves the v2 file; an interrupted commit is reconciled, not retried blindly. Intervening edits require reloading the form.

Settings-file v1 is refused and left unchanged, never treated as a fresh install. To convert it, first open it with a compatible build at version 0.2.0 or earlier.

Builds before the Mapbox token refuse a settings file that contains it ("Settings provider slots unsupported; preserve originals."), leave the file unchanged and do not start first-run setup. Remove the Mapbox token in Settings and Save before installing an older build.

### Key intent and choice compatibility

Reads expose slot status, never keys. Fixed mask means presence, not a DOM secret/sentinel. Untouched/focus stays unchanged; typing/paste replaces; Backspace/Delete saved presence or emptying replacement clears. Absent-slot draft emptied stays unchanged. Save and Finish share these intents. Submit/error/cancel/close clear drafts without deletion; retry needs fresh entry. Failed metadata refresh disables editing/writes.

Before replacing old catalog inputs, preserve private immutable `selectionCompatibility:{database,catalog}`. First old-v3 overwrite exclusively archives exact bytes in `settings-v3-before-single-choice.json`; v1/v2 remain. Clear defaults, never reassign on deletion. Compatibility stays renderer-private and seeds only its matching DB once, never newly selected DB. Archive conflict/uncertainty refuses. Older incompatible builds must not write current state; source revert is not cutover authority.

### Private backend transport

One bounded private startup stdin frame carries catalog/keys/compatibility to owned Node; pipe stays open for liveness. No secret argv/env file/URL/renderer readback. Garmin becomes a process-owned capability, never live projection. Older activation formats remain supported as specified in code.

Live `/__desktop/live-settings` POST/GET requires owned port/auth and rejects browser Origin/Sec-Fetch. Closed projection max 96KiB, monotonic generation,2s receive/3s native deadlines, acknowledgment only after atomic publication. Missing slots delete credentials, not ambient fallback. Garmin fingerprint changes and frozen compatibility remain restart-only; no whole-config reload. Changed DB/identity fails closed. Activation sets umask 077; existing insecure objects are never adopted.

### Schema upgrades

Startup upgrades a database from Outbeat 0.1.1 (schema 26) or newer automatically, on macOS and Windows; a current one opens as before. Before anything changes, the backend takes the writer lock, lets SQLite finish any interrupted write, then writes a backup to `backups/<database>.schema-<from>-to-<latest>.backup.sqlite` beside the database, checks its integrity, foreign keys and version, and syncs it. The migration then runs in place in one transaction whose integrity, foreign-key and structure checks run before commit. `src/lib/db/schema-upgrade.ts` owns this, shared with `db:migrate`.

- **Nothing is lost on failure.** Without a verified backup there is no upgrade. A failed or killed upgrade leaves the previous data, and the next start recovers. A database that is in use, newer, damaged, unsupported or not Outbeat data is left unchanged, each with its own message.
- **What you see.** The startup window, and first-run setup, say that data is being upgraded. The 90-second startup limit does not run meanwhile, and quitting still works. Trainer then shows the backup path until you dismiss it.
- **Settings and setup** accept a supported older database under **Use existing data**; the next start upgrades it. Their checks are read-only.
- **The `backups` folder** is created private: owner-only on macOS, and with a current-user/SYSTEM access list on Windows where the drive has permissions. The folders above it are not checked, so a database on a shared drive or an exFAT drive can be upgraded. An existing `backups` folder is refused, with its own message, only if it is a link or not a folder, or: on macOS, if another account owns it or group or others can write to it; on Windows, if other accounts have access to it while the database file itself is private. Backup files are owner-only on macOS; on Windows they take the folder's access list.

Backups are kept until you delete them, one per version step; a repeated attempt replaces its own earlier one only after the new one is verified. A backup holds everything the database held then, including chats and Garmin data you delete later in the app. To remove that data too, delete the files in `backups`.

Older app versions refuse an upgraded database. To go back, quit, install the compatible older app, move the upgraded database aside and put a copy of the backup in its place; changes made since the upgrade are lost.

Saved conversation selection resolves beyond sidebar paging, otherwise stable most-recent; empty startup creates nothing and never imports browser selection. New chat starts a conversation explicitly. If there are no saved conversations, sending the first message with Send or Enter starts one and selects it. [History](conversation-history.md) owns replay/privacy and migration; domain deletion scopes remain separate.

## Optional ChatGPT subscription

[ChatGPT](chatgpt.md) owns registration/token/broker/epochs/recovery. Returning authorization reuses explicitly selected retained registration; New account/workspace is separate. Protected pending identity survives restart; unknown remote effects refuse fresh registration/replay. Connection commit, catalog Save and backend acknowledgment are distinct. Unsupported records preserve originals/unrelated routes. Ordinary smoke stays keyless; debug/release-probe refuse real credential owners. Fictional presentation grants no sign-in.

## Integrations and GUI execution

Cleared backend PATH=/usr/bin:/bin; official Garmin HTTPS/FIT needs no external tools. [Garmin connection](garmin-auth.md) owns native key entry/startup-only activation/Verify/recovery. Legacy token files stay unread and unchanged. Draft cancellation preserves saved connection/provider drafts. Browser key creation is operator-only; Key saved proves configuration, not validity. Never paste keys in chat.

Provider/chat/memory choices remain independent; missing key/funding/model/network/auth never silently substitutes. Ollama stays operator-owned. Debug can contain private context; redacted archives are not unrestricted model evidence.

## Lifecycle and local security

Native owns one fresh process group/ephemeral 127.0.0.1 listener (Windows [Job Object](windows.md#windows-mechanisms)). Private random readiness identity plus composition/DB-lease proof precedes Trainer; HTTP 200 is insufficient. Reject foreign Host/Origin/cross-site requests. Loopback is single-user, not protection from same-user processes.

On launch, blank or unreadable/unsupported settings open Settings. Missing Garmin key presence opens Settings at Garmin without starting the backend; [Garmin connection](garmin-auth.md) owns key validity. Otherwise a small startup window shows progress until the Trainer window opens. Startup is bounded at 90s. A startup failure or backend exit shows safe detail, **Open Settings** and **Quit**, without retrying. Closing startup before readiness quits the owned app.

Only local setup has Settings/auth IPC; local startup can read progress, open Settings and quit. Trainer/remote pages have none except admitted smoke's closed correlated results. Fixed ChatGPT usage opener is not generic; external navigation/new windows refuse. Second launch focuses the visible singleton window and ignores arguments, no second writer.

Quit stops hourly admission/timers and cooperatively cancels automatic Sync. It drains HTTP/Next≤5s and bounds owned-group termination≤8s; never stop Ollama/unrelated listeners. Host death closes liveness pipe. Cancellation is not rollback: committed turns/plans/checkpoints persist; unfinished work may remain. Force-kill or power loss releases the writer lock with the process. Relaunch reads stored state.

### Trainer window geometry

On macOS the first Trainer window fills the display's usable height, including its titlebar but excluding the menu bar and Dock; preferred width is 1280 logical points, reduced to fit. Subsequent launches restore its normal size and position before showing it. Changed or missing displays translate and constrain the saved frame to a current usable desktop; smaller chosen sizes stay smaller. Settings keeps its independent geometry.

Native stores this optional preference in private `trainer-window-v1.json` beside the explicitly selected Settings file, separate from credentials and SQLite. Settled normal frames are saved after a short debounce and flushed at normal exit; minimized, zoomed/fullscreen and temporary smoke viewport frames do not replace them. Debug and ordinary isolated roots never read or write the normal preference. Missing, malformed, unsupported or inaccessible state falls back onscreen without blocking startup; unsafe or unsupported existing files remain untouched.

## Validation and recovery

[Validation](validation.md) and [smoke](dev-bridge.md) own checks/evidence. Full desktop path:

```bash
CI=true npm run validate
npm run desktop:build
npm run desktop:test:native
```

Native tests need assembled resources. Actual ordinary smoke uses outside-checkout bundles/populated copies and affected setup/Save/restart/commit-uncertainty/saved-feature scenarios. Real keys need separate authority/operator entry; unavailable proof stays explicit. Keep inspected captures local.

On failure inspect version/privacy/paths, readonly integrity/schema and owners; rebuild bad resources/ABI for the affected platform. Source diagnostics do not read native settings. Do not share credentials/private paths/raw logs. Recovery needs compatible state/backups, not browser fallback/reset/env import/automatic downgrade.
