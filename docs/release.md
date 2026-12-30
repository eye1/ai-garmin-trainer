# Release runbook

Published assets/checksums and exact binary source are on [GitHub Releases](../../../releases/latest), with immutable versioned notes in [`release-notes/releases/`](../release-notes/releases/). The routine release is for Apple Silicon Macs (macOS ARM64) only: an unsigned, non-notarized DMG, its checksum and `release.json`. It is not a PKG; minimum macOS 12.0 is not minimum-OS certification. Windows releases are paused. [0.3.2](https://github.com/eye1/ai-garmin-trainer/releases/tag/v0.3.2) is the last Windows version and will not receive updates or fixes. Source metadata marked prepared does not mean a candidate is published or Latest; use the provider's published tag/record for that fact. No updater, installer hook, service, login item or release worker.

## Release cut runbook

1. **Metadata PR:** fetch `origin/main` and tags; check provider state, pending notes, the last published Mac release and schema, and current advisories. From a clean task worktree, inspect [rendered disclosure](#rendered-disclosure-preflight) with `platforms: ["macos-arm64"]`, prepare with the same context, and run `release:check` / `release:notes:check`. Leave `release-notes/windows-preflight.json` unchanged. If the schema changes, [rehearse the upgrade](#existing-database-upgrades-and-recovery). Review the cut diff, merge through a checked PR with exact-head required CI, and record the merged SHA.
2. **Build:** keep a named task-owned build branch at that exact merged SHA in a clean physical checkout. Install locked dependencies/toolchains once and build below. The build checks provider state first: an existing tag, draft or release refuses rebuilding.
3. **Verify the DMG:** package the original producer once and verify the printed record without launching it. Check assembled payload, architecture, version, provenance, notices, redistribution, checksum and size. Routine metadata-only cuts do not repeat product suites, native/feature/screenshot campaigns or launched smoke.
4. **Publish and verify:** run status and draft plan, then draft execution and separate publish execution with identical inputs. Anonymously verify the published Latest, tag, source, body and channels, and download and hash all three assets. Retain the records and journals and close after delivery; no routine second documentation PR or installation question.

The operator's cut request supplies authority; there is no extra residual-risk/tuple approval pause. Failed guards, unsafe/changed source or bytes, unknown publication effects, provider/protection/review refusal and missing credentials stop. Never edit stamps, move tags or bypass a refusal. Release does not install/open/replace the operator app or change trust. Implementation/dependency/workflow changes need their own normal validation first, not concealment in metadata.

A routine cut diff contains only intended version/notes mirrors, promoted fragments and necessary truthful cut-time documentation. Already-delivered product changes since the prior tag do not by themselves require repeated feature QA: their development tasks own that evidence. Implementation/dependency/workflow/packaging changes need normal development validation before a routine cut, and known failures remain failures. Required hosted Validate is unchanged.

Readiness review covers npm/Cargo/Tauri version/locks, pending notes, prior release/schema/platform context, [redistribution conditions](redistribution.md) and current advisories. Inspect changed runtime/assembly/workflow/toolchain inputs proportionately; reuse unchanged reviewed rights/source material, but still verify the actual payload notices/sources. Inspect the Mac native dependency tree with `cargo metadata --filter-platform aarch64-apple-darwin`; report broader lock findings separately. Historical receipts/timings never qualify current bytes. Durable download links and immutable notes avoid latest-version prose churn; exceptional factual corrections still use a checked PR.

**Fresh-shell resumption:** keep the exact checkout, original bundle, record, scratch and reviewed commit/version/channel inputs. Run the same `npm run release -- verify` command in a fresh invocation, then `status` with identical inputs before further remote work. Shell lifetime is not identity: every invocation locks and rehashes original source, installed dependencies, actual toolchain, relevant environment, producer inventory and final artifact bytes. Nothing is restored from an environment dump or rebound to a new stamp. Unchanged inputs reuse the producer with zero build requests; only already-normalized duplicate PATH entries and excluded shell-launch variables are benign. Changed PATH order/npm/build configuration still refuses. Diagnostics identify changed categories or unknown context; restore the original inputs/evidence and verify again. Missing/corrupt evidence or unknown effects never authorize rebuilding/repackaging/republication. Before any new build, reconcile provider state and existing mount/effect journals. Run any needed installed-tree-mutating JS checks before building; a cold `npx knip` writes Jiti config cache under `node_modules/.cache/jiti` (Vitest writes its results under the ignored root `.vite-cache`). Ad hoc admission scripts run through `npm run`.

### Command reference

`$SCRATCH` is the canonical task root, not a category child; `$REPO` is the `REPOSITORY` constant in `scripts/desktop/release_metadata.py`; `$BUNDLE` is the physical canonical ordinary app, not a worktree alias. COMMIT/VERSION/channels are explicit reviewed values.

```bash
git fetch origin main --tags
npm run release:check
# After cut PR/CI/merge: COMMIT is its full merged SHA.
npm run release -- build --repository "$REPO" --commit "$COMMIT" --version "$VERSION" --scratch "$SCRATCH" --execute
npm run release -- package --scratch "$SCRATCH" --bundle "$BUNDLE" --execute
npm run release -- verify --scratch "$SCRATCH" --bundle "$BUNDLE" --record "$RECORD"
npm run release -- status --repository "$REPO" --commit "$COMMIT" --version "$VERSION" \
  --scratch "$SCRATCH" --bundle "$BUNDLE" --record "$RECORD" --prerelease no --latest yes
# Repeat identical inputs with draft (plan), draft --execute, publish --execute.
```

Run `build`, `package` and `verify` as plain `npm run release -- …`, without `-s` or `--silent`. Those flags add `npm_config_loglevel` to the npm environment, and the build-identity check hashes that environment, so `package` refuses a build made with them.

Run `build` through `publish --execute` in one script and one shell invocation to keep PATH, locale and toolchain consistent. An environment refusal that names PATH means it differed from the build; a separate tool call or terminal does not by itself prove PATH changed. When local build detail is available, the refusal describes added or removed positions or a change in order, never the directory values. Keep the script and its logs in task scratch. A draft or tag from an earlier attempt refuses `build`; remove an unpublished draft and its tag before rebuilding.

`status`/`draft`/`publish` recompute `selectedTuple`: repository/version/tag/full commit, notes/public-body hashes, channels, build identities and exact assets (name/size/SHA-256). It is not stored/accepted as input or approval. macOS-only selects three assets; a release set selects its declared assets plus the set.

Each scratch-backed invocation writes private `release-timing-<action>-<uuid>.json`: stages, UTC/monotonic durations, outcomes and error classes only. `incomplete` means killed/unknown effect. Record CI/waits/rework separately; timings are observations, not targets.

## Version and notes

`package.json` version is canonical. `release:check` verifies npm lock, root Cargo manifest/lock, Tauri, current versioned notes and all pending fragments. `Status: prepared` is source metadata, not live visibility/approval. Version0.1.0 is foundation history, not a download. Preparation changes no dependency versions or earlier notes.

Each change supplies a fragment per [fragment contract](../release-notes/README.md), not a shared Unreleased edit:

```bash
npm run release:notes:check
npm run release:notes:preview
npm run release -- preflight --version "$VERSION" --notes "$REVIEWED_TEXT_FILE" --preflight-context "$CONTEXT"
# Plan only unless --execute is supplied:
npm run release -- prepare --version "$VERSION" --notes "$REVIEWED_TEXT_FILE" --preflight-context "$CONTEXT" --execute
npm run release:check
```

Use an unused SemVer, optional prerelease but no build metadata/tag/path. Keep text/context outside the clean checkout. `prepare` validates all mirrors/fragments/context before writes, creates the versioned heading/status/warnings/categorized notes and mirrors, verifies them, then deletes only published required fragments. No-note/support files remain. Reviewed `--notes` text precedes, never replaces, generated changes; edit a fragment to change its wording. With no required fragments, notes say no changes recorded; bookkeeping is not a product entry.

Refusal preserves inputs; partial write failure needs Git inspection/restoration, not blind retry. Pending fragments are never deleted ahead of success. Real preparation/publication belongs to an explicitly scoped release task; tests use temporary repositories.

### Rendered disclosure preflight

`preflight --preflight-context "$CONTEXT"` checks current notes; an unused future `--version` composes exactly what preparation would write from reviewed text/fragments. Read-only/local: no build, artifact, provider, DB access, consumption or write. JSON `body` uses the actual macOS/release-set renderer with unresolved source/digest placeholders—not provenance, selected tuple, approval or eligibility. Inspect the text, not just exit code. Changed notes/fragments/context require another check; prepare revalidates independently.

Example macOS-only context. Replace the version and schemas with the reviewed values for the cut; omit `windowsHandsOn`:

```json
{
  "version": "0.3.3",
  "platforms": ["macos-arm64"],
  "baseline": {
    "commit": "d62db1337cb813c25235f628d2b6dd1614ed6eb6",
    "version": "0.3.2",
    "schema": 30
  },
  "schema": 32
}
```

Use the actual prior published Mac release. Its full commit must be locally available and an ancestor; fetch it explicitly if absent. Version and prior schema come from that Git object; current schema comes from `src/lib/db/migrations.ts`. Unknown, unsupported, contradictory or downgrade context refuses.

Assertions are narrow case-insensitive literals (bold ignored). Inspect the rendered notes for contradictions and include:

- **This release has no Windows build. [0.3.2](https://github.com/eye1/ai-garmin-trainer/releases/tag/v0.3.2) is the last Windows version.**
- Unsigned/not-notarized macOS warning and **minimum macOS 12.0 is not minimum-OS certification**.
- Databases are **upgraded automatically at startup** after a **verified backup**; earlier versions refuse upgraded data. **Bundled notices are not redistribution authorization**.
- Changed schema: `Version <baseline-version> uses schema <old>; this release uses schema <new>.` Include **automatic database upgrade**, **prior compatible app** and **database backup and settings**.
- Unchanged schema: `No database schema change: <old> → <new>.` Unknown is not unchanged; contradictory release-level declarations refuse. Intermediate migration references are not the release transition.

Historical notes/assets remain immutable. Disclosure checks perform no migration.

## Build versus downloaded runtime

[Desktop](desktop.md#build-and-run) and [Windows](windows.md#build-from-source-windows-x64-host) own toolchains. macOS packaging additionally uses built-in hdiutil/ditto/lipo/codesign inspection/Git; remote work needs operator-managed authenticated `gh`, never credential acquisition/permission bypass.

Downloads bundle Node/Next/SQLite and need no system Node/Rust/checkout or Garmin Python/uv/uvx. Historical0.1.3 prerequisites remain in its notes. Ollama stays operator-managed; the app installs no tools/models. Offline data needs no Garmin; real services need configured access/funding/network.

## Local build, package and verify

Use physical canonical task checkout/bundle, independent mutable build output and canonical scratch root. Managed packaging allocates bulk in disposable and diagnostics in evidence; outputs survive immediate completion, not scheduler expiry. No worktree/history deletion.

For local developer evidence, `npm ci`, `release:check`, `desktop:build`, then the package/verify commands above. Package never rebuilds/launches/signs/installs/rewrites the producer. It locks and verifies original v2 source/context/inventory, stages exclusively, and uses ditto/hdiutil without overwrite. DMG contains only Outbeat.app, no Applications alias/Finder automation.

Readonly non-browsing mount verification compares all bytes/modes/xattrs, app/version, ARM64 app/Node/SQLite, provenance, required notices and private exclusions. Report unsigned/linker-ad-hoc, not Developer ID; no trust/notarization/quarantine action. DMG above **140,000,000 bytes** refuses before record creation. Retained `size-report.json` reports DMG/app/runtime/Next/redistribution groups for diagnosis, not as a release asset. Raise the budget only through a reviewed measured breakdown.

`release.json` binds Git/dirty state, original build identities, metadata/notes and final DMG name/size/hash without local paths/env. Auxiliary assets are checksum and compact public record only. Dirty artifacts are local evidence, never remotely eligible by committing later.

When launched qualification is required, run native tests, `smoke:ordinary -- ... --release-record "$RECORD"`, affected features and separate `smoke:release`. The ordinary handoff re-admits the original producer under lock and rechecks digest/mounted payload before each boot/settlement, copying unchanged modes/xattrs to usual isolated roots. No imported-record trust, stamp rebind or producer fallback. Full two-instance assertions, preservation, masks and settlement remain; inspect every required image. Debug/probe/static results cannot substitute for final-payload smoke.

Detach only exact owned mounts, never force. Retain mount intent/observations, original failures and unknown effects; inspect exact receipts before separately authorized recovery. Never overwrite, blindly repeat create/attach/upload or delete ambiguous outputs. Preserve useful compact diagnostics before expiry.

## Exact-source release and GitHub operations

At every effect, require exact clean canonical HEAD/full reviewed merged SHA contained in `origin/main`, intended remote/version/prepared notes, unchanged source and artifact bytes. Untracked/deleted/dirty inputs refuse; a later main tip is not a substitute. Check before remote effects and after build/remote work. Build also reads provider state: existing tag/release/draft refuses rebuilding; reconcile the selected artifact instead.

`draft` is dry-run unless `--execute`. Execution creates immutable lightweight `v<version>` at the verified SHA, draft and exact assets, observing each effect. Explicit resume may reuse exact reconciled partial state. Conflicting/annotated tags, duplicate/extra/incomplete/different assets, changed body/channels or unknown/provider failure refuse. No force/tag move/clobber/delete/rebuild/permission automation.

Release-by-tag404 may hide a draft. The helper checks a bounded complete list and unique exact-tag draft ID; absence/ambiguity/truncation/changed ID/contradiction/transport refusal grants no creation/retry authority. Build preflight uses the same observation.

`publish --execute` separately uses identical inputs and explicit `--prerelease yes|no --latest yes|no`. Prerelease versions require yes/no; stable requires prerelease=no with explicit Latest choice. Before PATCH, verify tag/draft/body/warnings/exact asset set/sizes/digests and local bytes; absent provider digest uses bounded download/hash. Exact already-published state is observation, not republishing. Checksums prove integrity, not publisher authenticity.

Private journals are printed before effects, which are recorded unknown **before** requests. Timeout/auth/network/cancellation/lost response is not rollback. Preserve error/journal, then `status` with identical inputs reconciles exact IDs/hashes; matching is observed, conflict needs owner decision, unavailable stays unknown. No blind retry or remote worker. Public bodies contain notes/source/signing/digests, never scratch/DBs/paths/images. Mocked remote tests are not provider certification.

## When Windows releases resume

Use this path only for an explicitly authorized release including Windows. Nightly tests and manual `windows.yml` checks for Windows-specific or shared native changes continue during the pause, without release export. [Windows](windows.md) owns the installer test procedure and supported targets.

1. **Before cutting:** check the candidate schema against the prior published Mac release and the last Windows release (currently [0.3.2](https://github.com/eye1/ai-garmin-trainer/releases/tag/v0.3.2)). A Windows schema change stops for a separate operator decision: hosted checks exercise only a small synthetic database on Windows Server. The release preflight refuses a changed schema in a Windows context even after operator approval, so its code must change before such a release; do not substitute a newer Mac baseline to hide the Windows transition. Inspect the Windows native dependency tree as well (`cargo metadata --filter-platform x86_64-pc-windows-msvc`).
2. **Cut and freeze:** follow the [standard cut](#release-cut-runbook) but use `platforms: ["macos-arm64", "windows-x64"]`, the reviewed baseline and `windowsHandsOn: true` for the first release after the pause. For subsequent releases, set `windowsHandsOn` based on the [re-test triggers](windows.md#hands-on-re-test-triggers). An operator waiver for that release goes in task state, sets `windowsHandsOn: false` and allows no hands-on claim. Replace the Mac-only notice with the Windows disclosures below. Inspect [rendered disclosure](#rendered-disclosure-preflight), prepare with `--platform windows-x64` and the same context, and update `release-notes/windows-preflight.json` in the cut PR for the export check. Keep one exact merged SHA for both builds and the original Mac producer. macOS keeps artifact-only verification unless changes to implementation, dependencies, workflows or packaging require [final-DMG qualification](#local-build-package-and-verify).
3. **Qualify the candidate:** dispatch `windows.yml` with `release_export=true` on that SHA (provider head must match, event `workflow_dispatch`). Require `build`, `tests`, `server` and `win11` to pass and `upgrade` to pass or report exactly `unavailable: no prior Outbeat Windows release`. Inspect all twelve [Server and Windows 11 images](windows.md#installed-app-scenario-and-narrow-evidence-exception). Before expiry, use the [strict export consumer](windows.md#explicit-exact-candidate-release-export) for the exact run, attempt and artifact IDs and retain the sibling ZIP. No newest-run, wildcard or filename inference, or foreign producer-admission claim.
4. **Before any tag or draft:** to resume Windows releases, use the exact exported installer (verify its hash) for the [hands-on Windows 11 check](windows.md#hands-on-windows-11-check) and an upgrade from the last published Windows version. Exercise a database on a second drive and a large real database. Use only separately authorized copies of real data; verify the app opens them with history and settings intact and check the backup if startup upgrades the schema. Record each result in the release task; a failed or missing check stops publication. On subsequent releases with `windowsHandsOn: true`, require the exact candidate's passing hands-on check as well; changing the claim requires a new cut.

```bash
gh workflow run windows.yml --ref "$REVIEWED_REF" -f release_export=true
python3 scripts/desktop/windows_release_export.py download --source "$COMMIT" \
  --run "$RUN" --attempt "$ATTEMPT" --artifact "$ARTIFACT" --directory "$WINDOWS_DIRECTORY"
python3 scripts/desktop/windows_release_export.py verify --source "$COMMIT" --directory "$WINDOWS_DIRECTORY"
npm run release -- release-set --version "$VERSION" --scratch "$SET_DIRECTORY" \
  --platform-record "$MAC_RECORD" --platform-record "$WINDOWS_RECORD"
npm run release -- status --repository "$REPO" --commit "$COMMIT" --version "$VERSION" \
  --scratch "$SCRATCH" --bundle "$BUNDLE" --record "$MAC_RECORD" \
  --release-set "$SET_DIRECTORY/release-set.json" --platform-record "$MAC_RECORD" \
  --platform-record "$WINDOWS_RECORD" --prerelease no --latest yes
# Identical inputs: draft (plan), draft --execute, publish --execute.
```

5. **Publish and verify:** match the notes to the evidence before tag/draft. With no prior Windows release, disclose the lack of automated upgrade evidence. Publish exactly seven assets: the Mac DMG, checksum and `release.json`; unsigned Windows NSIS installer, checksum and `release-windows-x64.json`; and `release-set.json`. Apply [remote effect and reconciliation rules](#exact-source-release-and-github-operations) with current Mac producer admission, full set and live Windows attribution. Anonymously check release/Latest, lightweight tag, source, body and channels, and download and hash all seven assets; API metadata alone is insufficient. Retain accepted outputs in primary-workspace artifacts, not in the release assets (no receipt, import, ZIP, images or logs). Reconcile docs by checked PR if needed and distinguish its later SHA from binary source. No install, restart, trust change, migration, rollout or cleanup authority follows.

Windows notes also need these literal disclosures: **Windows 11 x64**, **no Authenticode verified publisher**, **automated checks on Windows 11 (ARM runner, emulated x64) and Windows Server 2025 x64**, **Windows 10 and Windows on ARM are not supported**, **Windows existing-database migration via the source CLI is not qualified**, and an unsigned warning. With `windowsHandsOn: true`, include **Windows 11 x64 was also hands-on tested on a real PC for this release**; with `false`, omit any mention of "hands-on". Legacy _Garmin Trainer_ upgrades remain unsupported.

`release-set.json` (schema 1) records an ordered, nonempty supported-platform list, shared repository, clean commit, version, tag and notes hash, plus each platform's target, signing, record/build/inventory/payload identities and asset names, sizes and hashes. The set checks exact records/assets via portable digests, not another host's producer admission; mixed identities, duplicate/unsupported platforms, name collisions, changed/malformed bytes or Windows notarization claims refuse. Omitted platforms are absent, not certified. The publisher selects exactly the declared assets plus the set; historical assets are never rewritten.

## Installing a published release — only after an actual authorized release

Installation is a separate explicit request, not a release completion criterion or a mandatory question at closure.

Users install and update with the user-run root [`install.sh`](../install.sh), documented in [README installation](../README.md#installation). It reads this repository's latest release, downloads the macOS DMG and its `.sha256` with curl, and installs only a matching download. It refuses while the app is running, stages the copy beside the target so a failed copy leaves the installed app unchanged, and replaces only that one app in `/Applications` or the directory given as its argument. It uses no sudo and never opens the app or touches databases, settings or backups. Same-site checksums do not authenticate the publisher. Release helpers never install or open the app.

Manual placement remains available:

1. Review exact repository/tag/source and signing/rights/upgrade warnings. Download DMG/checksum; run `shasum -a 256 -c Outbeat-<version>-macos-arm64.dmg.sha256`.
2. Mount and manually copy Outbeat.app to an explicitly chosen Applications destination, then eject normally.
3. macOS blocks the first launch of a copy downloaded in a browser. Allow that one app in System Settings → Privacy & Security → Open Anyway, or use `install.sh`, whose curl download carries no quarantine attribute; if macOS reports the app as damaged, only `install.sh` applies. Never globally disable Gatekeeper, strip quarantine, change trust, grant automation or acquire certificates to force launch. Policy refusal needs an approved distribution path.

On either route, separately approved replacement requires quitting owners and preserving prior compatible app/backups. Launch only when authorized, then [native setup](settings.md#first-run-and-settings). Private settings are plaintext and originals remain preserved; [adoption](desktop.md#explicit-private-state-adoption) owns details.

Developer synthetic evidence is not clean-machine/minimum-OS/Gatekeeper/singleton/trusted-input/real-service certification. App removal preserves external DBs/backups/settings/tokens/tools; no cleanup script or automatic deletion.

## Existing database upgrades and recovery

The installed app [upgrades an older database itself](desktop.md#schema-upgrades) at its first start, after a verified backup; users run nothing. Older versions then refuse the database. Going back means the compatible older app plus that backup, which loses later changes.

A macOS release that changes the schema rehearses the upgrade first, from matching source on an authored or authorized populated copy in registered disposable storage, not a filename-based ownership claim. Maintenance uses an explicit approved canonical process-env DB, never Settings/Keychain discovery:

```bash
DATABASE_PATH="$REHEARSAL_DB" npm run db:status -- --json
DATABASE_PATH="$REHEARSAL_DB" npm run db:migrate
DATABASE_PATH="$REHEARSAL_DB" npm run db:status -- --json
```

`db:migrate` shares the app's backup and migration code. It refuses dotenv/relative targets, takes the writer lock and writes `backups/trainer-schema-backup-*.sqlite`, verified before any change; current populated data may also receive a backup. Status is readonly/non-serving, not smoke proof. Verify integrity, foreign keys, schema, data preservation and compatible app behavior. Separately approve any change to an actual database.

Recover to a fresh disposable target first, or use a forward fix. Never downgrade, force old writers, overwrite newer settings/writes or blindly copy back. Preserve/reconcile newer work with its owner; versioned catalog/settings compatibility is independent.

Read the published release's versioned notes for its schema transition. Saved history stays offline, future Sync needs the official Personal API key; extra-data/snow backfill remains separate, not startup/install behavior. Releases up to 0.3.2 did not upgrade at startup, as their immutable notes say. The source CLI migration is not supported on Windows.
