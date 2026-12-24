# Windows 11 x64

Windows 11 x64 is a supported platform. Every regular release ships an unsigned per-user installer, `Outbeat-<version>-windows-x64-setup.exe`, next to the macOS ARM64 DMG, built once by GitHub Actions from the same merged commit. Releases up to 0.1.4 used the _Garmin Trainer_ name; upgrading from that legacy Windows program is not supported.

**Tested basis.** Each release's exact installer passes automated GitHub-hosted checks on Windows 11 (ARM runner, the x64 app under emulation) and Windows Server 2025 x64, plus an upgrade from the previous Outbeat Windows release when one exists. An operator runs the [hands-on check](#hands-on-windows-11-check) on real x64 Windows 11 when a [re-test trigger](#hands-on-re-test-triggers) applies, unless the operator waives it for that release; release notes claim a hands-on test only for a release that actually had one.

**Not supported:** Windows 10, Windows on ARM as a target platform (the ARM runner only emulates the x64 app), code signing, auto-update, upgrades from the legacy _Garmin Trainer_ Windows program, and existing-database migration through the source CLI on Windows. A release that includes Windows and changes the database schema stops for a separate operator decision: the app [upgrades the data at startup](desktop.md#schema-upgrades), but that has no hands-on Windows proof yet.

## What is the same

[Desktop](desktop.md) owns the private single-user Tauri/loopback Next/Node/SQLite product. Schemas/defaults/formats are shared; no automatic cross-machine data transfer. Settings/keys/tokens are owner-private plaintext, not encryption against same-user/admin processes or backups. Integrations remain separately configured.

## Windows mechanisms

- **Private state:** handle-relative no-reparse opens, pinned parents/file-ID identity, exclusive creation and identity-checked deletion. New objects get protected current-user/SYSTEM DACLs; insecure/foreign existing objects refuse, never repair. Renames replace only when authorized; current-user directory locks release on exit.
- **Paths:** canonical local drive-letter paths only. Refuse UNC/network/device/relative-drive paths, slash spellings, alternate streams, reserved names, trailing dots/spaces and case/8.3/junction/subst aliases.
- **Processes:** start suspended inside kill-on-close Job Objects. Quit drains via the liveness pipe then ends the owned tree; host death ends the tree, and the OS releases the backend's writer lock. Never stop by name, port or parent PID. Child PATH is the system directory; Garmin requires no external Python/uv/uvx.
- **Writers:** the same OS-held writer lock as macOS, an exclusive SQLite lock on `<database>.trainer-lock` next to the canonical database path ([Desktop](desktop.md)). The OS releases it when the owning process ends, so a leftover file never blocks the next start. An exclusive no-sharing open of the database also refuses other open owners.
- **ChatGPT:** a private pipe sends the official URL to native route validation and `ShellExecuteExW`. The app creates no shell/argument/env/file carrier, but Windows passes the URL on the default browser's own command line. Usage uses the same fixed opener.
- **UI:** File → Settings/Exit; native WebView2 Ctrl+Z/Y/X/C/V/A, without a clipboard proxy. Activity images use installed Segoe UI/Consolas; missing fonts fail, never download/bundle.

## Build from source (Windows x64 host)

Releases are built only by `windows.yml`; a local build is for development.

Install Git, Node 22/npm, Python 3.12 (`python`), Rust 1.98/MSVC with Visual Studio C++ tools, 7-Zip in `Program Files\7-Zip`, and WebView2 Runtime.

```powershell
$env:PYTHONUTF8 = "1"
npm ci
npm run desktop:build
```

Native-host only: pinned Node 22.24.0 archive verification, in-memory Node/SQLite ABI probe and locked app build produce `src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\Outbeat_<version>_x64-setup.exe`. Identity binds platform/source/dependencies/toolchain/inventory, installer and extracted payload. Neither host produces/verifies the other's platform.

## Unsigned per-user installer

Installs without elevation under `%LOCALAPPDATA%\Outbeat`, with shortcuts/uninstaller but no service, startup entry, updater or login item. SmartScreen may warn/refuse: do not disable protections or bypass trust. Missing WebView2 stops before installation; the installer never downloads it.

Uninstall preserves DB/settings/tokens in `%APPDATA%\com.codexa.garmin-trainer.desktop`; the stock delete-data option is removed. Installing a newer release over an older one replaces the program and keeps private state; the [upgrade check](#upgrade-check) covers the previous Outbeat release to the candidate, including a schema upgrade when the schema changed. A silent upgrade leaves previous-version files that the new release no longer ships in the program directory; the check reports them and uninstall leaves only them. Downgrades are unsupported; silent/update downgrade refusal is a contract, not normal-use proof. **Windows existing-database migration via the source CLI is not qualified** because maintenance retains POSIX uid/mode assumptions.

## Package and verify without installing

```powershell
$REL = "$PWD\src-tauri\target\x86_64-pc-windows-msvc\release"
npm run release -- package --platform windows-x64 --execute --bundle $REL --scratch <private-scratch>
npm run release -- verify --platform windows-x64 --bundle $REL --scratch <private-scratch> --record <printed release-windows-x64.json>
```

Keep the build's npm environment, through plain `npm run` (not `-s`); direct `release.py` context mismatches refuse. Package copies the stamped installer to `Outbeat-<version>-windows-x64-setup.exe` and creates checksum/record, never rebuilds/relabels. Release sets still read the historical `AI-Trainer-for-Garmin-Connect-` and `Garmin-Trainer-` names. Package already runs these payload checks before it writes the record; `verify` repeats them later against a stored record. Both validate member names before owned 7-Zip extraction, then exact payload/x64 PE/resources/licenses/private exclusions, and never execute the installer. No macOS size budget applies.

## On-demand execution

`windows.yml` is manual-only and non-required in protection; PRs/pushes allocate nothing. One dispatch runs every check; `build` and the shared `tests` workload start together, then the three installed checks run in parallel on the built installer. The [Windows nightly](validation.md#windows-tests-nightly) calls only the shared tests, without the installer or installed checks.

| Job       | Runner                                  | Needs   | Does                                                                                                                                                      |
| --------- | --------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build`   | `windows-2025`                          | —       | Build, package with payload verification, backend smoke and the candidate hand-over                                                                       |
| `tests`   | 2 × `windows-2025`, then `ubuntu-24.04` | —       | Release/identity contracts and focused JS/TS in one job; production resources probe and locked native tests in parallel; both must pass the tests verdict |
| `server`  | `windows-2025`                          | `build` | The [installed scenario](#installed-app-scenario-and-narrow-evidence-exception) on Server 2025 x64                                                        |
| `win11`   | `windows-11-arm`                        | `build` | The same installed scenario on Windows 11 with the **same x64 installer** under emulation                                                                 |
| `upgrade` | `windows-2025`                          | `build` | The [upgrade check](#upgrade-check) from the previous Outbeat Windows release                                                                             |
| `export`  | `windows-2025`                          | all     | Only with `release_export=true`; see [release export](#explicit-exact-candidate-release-export)                                                           |
| `verdict` | `ubuntu-24.04`                          | all     | Always runs: each job's actual result, runner label and timing in the run summary; any failed, skipped or cancelled check fails it                        |

`build` hands its exact verified release triple to `server`, `win11`, `upgrade` and `export` through a run-scoped artifact kept one day (no private data). Consumers accept it only when the record names the tested source and current version and the installer's extracted payload reproduces the record's payload identity with x64 binaries; this is portable identity, not producer admission. Nothing is built on the ARM runner; its x64 Node and Python run only the scenario harness.

```bash
gh workflow run windows.yml --ref <branch>
gh run list --workflow windows.yml --event workflow_dispatch --branch <branch> --limit 5
gh run view <run-id> --json headSha,event,status,conclusion,url,jobs
```

Default `release_export=false` omits the binary export, **not any check**. `-f release_export=true` adds the export, not publication. Then, before dependencies/Rust/resources/native builds, the [rendered preflight](release.md#rendered-disclosure-preflight) checks `release-notes/windows-preflight.json`, which the cut updates for the release being exported. Between cuts that context describes the previous Windows release, so ordinary runs skip this step; a stale or contradictory context refuses an export early.

Dispatch resolves once to immutable `github.sha`; every job's checkout/HEAD/`TESTED_SOURCE` must match. Compare provider `headSha` with the intended head. Later branch pushes require a new explicitly requested run; absent automatic Windows checks are not green evidence.

**Windows 11 host.** The scenario admits a host only through its explicit `--host` selector: `windows-server-2025-x64` needs a native x64 Server, `windows-11-arm64-x64-emulation` needs a native ARM64 client build ≥ 22000 on an ARM64 runner. Anything else refuses before installation. If WebView2/Tauri cannot run the x64 app under emulation there, the job fails; that stops for an operator decision and is never relabeled as passing.

## Installed-app scenario and narrow evidence exception

`npm run smoke:windows -- --host <host> --candidate <triple>` installs the exact handed-over installer in `server` and `win11`. Locally, on the producer's own host, `--producer`/`--record` admits the original build instead. It refuses non-hosted/non-Windows, dirty/mismatched source, existing registration/program/app-data/shortcuts, aliases, changed payload or missing WebView2. NSIS uses `/S /NS /D=<exclusive-runner-program-directory>`, with `/D` last and unquoted, including spaces. Installer/uninstaller start suspended in an invocation-owned job; wait for all descendants, including the forwarded temporary uninstaller. Timeout settles only that job. Installed bytes must match the payload; only generated `uninstall.exe` is additionally admitted and inventoried.

The ordinary app uses schema-v2 admission, run-local ACL/file-ID/namespace owners, explicit settings/app-data/WebView/temp/DB roots and ownership stdin pipe. Never replace HOME/USERPROFILE or select normal singleton/settings. In-memory authored input drives actual hydrated Trainer/Sync/Profile navigation, controlled Goals Save, shutdown and fresh-boot restart/readback. Reject wrong-run/stale-boot access and preserve unrelated Profile fields.

Mandatory JS/file-publication and native input/settings/validator/backend preflights complement, never replace, installed/UI proof. The native test's Python fixture and the installed and upgrade scenarios allocate fresh children of the runner user's canonical `%LOCALAPPDATA%\Temp`: shared runner scratch can have ancestor ACLs that private-state admission correctly refuses. Native tests use isolated unmodified resources outside checkout, canonical paths with spaces, GUI/no-console and private TEMP/TMP; source/tests own those mechanics. Node's equivalent DOS entry spelling changes no native resource identity or ownership check. Diagnostics expose fixed codes/booleans/counts only, never raw text/paths/private state; validator stderr is capped at 64KiB, classified then discarded. Failure probes never warm/retry admission. Settlement covers all owned WebViews, including hidden setup.

Six Trainer/Sync/Profile × wide 1280×850/narrow 420×850 logical own-WebView PNGs use `CapturePreview`, hide-by-default geometry masks and confirmed restoration before private publication. Native/image dimensions must agree; unsupported DPI refuses rather than stretches. Bounded PNG framing/CRC/deflate/filter/nonuniform-pixel checks do not replace individual inspection. Failure/timeout never publishes raw pixels.

After native/backend/WebView/endpoints/writer/namespace settlement, rerun the exact same-version installer. Verify unchanged payload, registration/shortcuts, synthetic DB/settings and app-data marker, then uninstall. Verify program/uninstall-registration removal, no `/NS` shortcuts and preserved synthetic state/marker. Stock `Software\codexa\Outbeat` install-location metadata remains inventoried unchanged, not falsely reported deleted. Never adopt/delete unrelated state. Synthetic data expires with the runner; no primary access/copy-back.

**Upload exception:** successful complete scenarios alone may upload exactly six masked synthetic PNGs and one closed sanitized source/runtime/scenario manifest, explicitly named, with three-day requested retention. No binaries, DB/sidecars, settings/keys/tokens, descriptors/capabilities, raw/unverified captures or logs. Public-repository artifacts must be disclosure-safe; retention is not privacy or immediate erasure. Other images, including macOS, remain no-upload.

Each scenario host uploads its own artifact (`windows-installed-render-server-…` and `windows-installed-render-win11-…`). Download the exact run/attempt/source artifact via Actions, not a mirror; treat ZIP/manifest as untrusted:

```bash
python3 scripts/desktop/windows_smoke_evidence.py --archive <downloaded.zip> \
  --directory <new-task-evidence-directory> --source <40-char-tested-SHA> \
  --run <GitHub-run-id> --attempt <run-attempt> --host <windows-server-2025-x64|windows-11-arm64-x64-emulation>
```

The destination must be absent. Validate exact members/types/bounds before exclusive extraction, then manifest/identities/hashes/PNGs. **Open all six images individually** and retain source/run/boot/view/preset/hash plus textual layout/masking/defect findings before expiry. Missing/expired images need fresh evidence. Never commit/mirror them. Masked blanks conceal data; own-WebView pixels prove neither chrome/focus/trusted input nor real services. Current manifest schema 3 binds the host, OS, architecture and host-specific limits; schemas 1 and 2 remain historical, not new-candidate qualification.

## Upgrade check

The `upgrade` job selects the newest published stable release older than the candidate that carries the Outbeat Windows triple; legacy _Garmin Trainer_ installers are never selected. With none, it reports the fixed outcome `unavailable: no prior Outbeat Windows release`: not a pass, and the release has no automated upgrade evidence. The job itself still completes, because a failed job would make the run ineligible for export; read the outcome from its summary, its warning annotation and the verdict, never from the job's green status. An incomplete prior triple refuses.

Otherwise, on a fresh Server 2025 x64 runner it downloads the prior triple, checks provider size/digest, checksum and record, refuses a prior schema that startup cannot upgrade, and checks the prior installer's payload against its record. It installs the prior release, saves a synthetic Goals value through the prior app (database built by that release's own seed code, app-data marker), installs the exact candidate over it and verifies: every candidate program file exact and only unchanged prior files left over, registration naming the candidate version, preserved database/settings/marker, the candidate app reading back the saved Goals, then the candidate schema with every user row kept and, when the schema changed, a verified backup of the prior one, owned settlement and the preserving uninstall. Nothing is uploaded.

## Explicit exact-candidate release export

`release_export=true` separately permits four public-safe files only after `build`, `tests`, `server` and `win11` succeeded and `upgrade` succeeded or reported exactly the no-prior-release outcome; any other failed, skipped or cancelled check blocks the export. The `export` job uploads: installer, `.exe.sha256`, `release-windows-x64.json` and `windows-release-export.json`. The closed v1 receipt binds source/run/attempt, installer/payload/member digests/sizes, the Server scenario-manifest digest and passed outcomes. No private data or images. Artifact name binds run/attempt/full source; observe actual expiry despite three-day requested retention. This transports the exercised installer, never rebuilds/publishes it.

```bash
python3 scripts/desktop/windows_release_export.py download --source <SHA> \
  --run <id> --attempt <attempt> --artifact <id> --directory <fresh-canonical-task-destination>
python3 scripts/desktop/windows_release_export.py verify --source <SHA> --directory <destination>
```

The consumer checks live successful manual workflow/attempt/head/artifact, provider ZIP digest/size, exact safe bounded regular members, exclusive extraction and checksum/record/readback. Retain directory, sibling ZIP and import correlation: requalification compares current members with the live provider-attributed archive; editable receipt booleans confer nothing. Missing/expired/mismatched evidence refuses, never choose another run or rebuild after a tag. Foreign evidence is portable digests plus attributed native run, not local producer admission.

[Dual-platform release](release.md#dual-platform-candidate-and-publication-procedure) owns set assembly, original macOS admission, seven-asset publication and recovery. Receipt/import/ZIP/images are not release-set assets; download grants no installation/data authority.

## Proposed manual development feedback path (design only)

**No fast mode is implemented.** Both `release_export` values retain full qualification. Proposed `windows-dev.yml`, **Windows development feedback — nonqualifying**, is manual-only/non-required: no PR/push/schedule/workflow-call trigger. Bind immutable `github.sha` across checkout/HEAD/summary; use Server 2025 x64, existing pinned tools, contents-read, no secrets/services, fresh job state and only lock-keyed npm download cache. No shared writable build output/verification cache.

Proposed workload: toolchain facts, locked npm install, release/disclosure/identity/private-file/process tests, production resources/Node-SQLite probe, focused platform/ownership/renderer JS, locked native tests and synthetic packaged-backend smoke. Report actual stage/verdict/queue/runner times with failed/skipped/unavailable distinct; timeout stops rather than reducing coverage into success.

Omit release/NSIS build, producer/package/final-installer qualification and every installed scenario/image/record/set/export/import/publication stage above. No `release_export` input, upload, candidate/qualification output or minted successful installed manifest/record. Always state **Development feedback only — not release qualification**. Resources or development receipts cannot substitute for the full workflow's current final installer, source/run/attempt, strict download and individual image inspection; real services, normal onboarding/trusted input/chrome remain unqualified and it gives no Windows 11 evidence.

Before implementation, prove manual least privilege, immutable source, useful workload enrollment and refusal/absence of qualification/export routes. Release consumers reject this workflow, missing manifest and forged/copied claims. Integration observes honest failed/skipped summaries and qualification only from a separate full success. Design grants no implementation/dispatch authority.

## Hands-on Windows 11 check

An operator installs and exercises the **exact candidate installer** on real x64 Windows 11 (a rented Windows 365 Cloud PC or another real PC). The PC never builds or produces assets. Run every item and record pass or fail:

1. Get the candidate installer and its `.sha256` from the release task (the verified export of the `windows.yml` run); compare `Get-FileHash -Algorithm SHA256 <installer>` with it.
2. Run the installer. Note what SmartScreen shows for the unsigned installer and continue only through its own options: Edge's download check (Delete arrow → Keep anyway) and, when launching, "More info → Run anyway"; never disable protection. Only a browser download carries the mark that triggers these checks; record an uploaded or copied installer as "not shown (not downloaded)", not as a pass.
3. Install completes without elevation; Outbeat appears in the Start menu. Before testing further, confirm this is the candidate build. Windows has no About window, so run `(Get-Content "$env:LOCALAPPDATA\Outbeat\resources\provenance.json" | ConvertFrom-Json).source` in PowerShell and check that it equals the candidate's source SHA (on macOS, About → Build shows its first seven characters). A different value means an earlier install is still in place: reinstall the candidate.
4. First run opens Settings at the Data step.
5. In Provider, ChatGPT sign-in opens the default browser and completes.
6. Enter a Garmin Personal API key (see the key choice below) and Finish opens Trainer.
7. Sync latest completes.
8. Send one chat message and get an answer.
9. Save a weekly plan.
10. Open the Health and Activity views.
11. Typing, copy and paste work in chat and Settings.
12. Quit (File → Exit) and reopen; the startup window hands off to Trainer without opening Settings. The saved chat, plan and settings are there.
13. After quitting, Task Manager shows no Outbeat, `node.exe` or WebView2 process left from the app.

**Returning logs from a Windows 365 browser client.** Zip the files on the Cloud PC's local disk, copy the zip to Downloads, then download it through the client's "File download" panel. Writing a zip straight to the redirected drive can truncate it.

**Garmin key choice.** On a Microsoft-hosted Cloud PC the operator chooses between their own key (risk accepted) and a separate key revoked afterwards; record the choice, never the key.

**Record** (in the release task, never in the repository): per-item pass/fail with a short note for each fail; Windows edition, version and build number (`winver`); PC type; the installer SHA-256, which must equal the candidate record; the key choice; the date. Screenshots stay private and are never committed or uploaded. A failed item stops the release for an operator decision.

### Hands-on re-test triggers

A release needs a new hands-on check when, since the last hands-on-tested release, any of these happened. The operator may waive it for a specific release, recorded in the release task; a waived release sets `windowsHandsOn: false`, makes no hands-on claim and relies on the automated checks:

- Native Windows behavior changed: Windows modules, the installer template (`src-tauri/windows/installer.nsi`), platform process/path/private state, or shared startup/window behavior that changes what Windows users see or do.
- A Windows bug was reported that the automated checks cannot reproduce.
- Microsoft shipped a new major Windows 11 feature update (for example 25H2 → 26H2).

Otherwise the release relies on the automated checks, and its notes must not imply a hands-on test.

## Evidence and limits

Rely on actual job outcomes and individually inspected current-head captures, not build/backend-only health. The automated scenario uses no credentials or private services. Not covered by automation: real SmartScreen/normal onboarding/menus/keys/focus/trusted input/window chrome and real ChatGPT/Garmin access; the hands-on check covers these only for the release it tested. Synthetic DOM actions are not OS input. The full ordinary macOS runner remains platform-specific.
