# Demo scenes

A scene is a reviewed JSON shot list for the real, isolated Outbeat app. It presents an owned copy of the ordinary build on [demo fixtures and keyless scripted chat](demo-fixtures.md). The default capture is the full app view, with no privacy mask and no macOS title bar. It needs no Screen Recording permission. The normal app, database, keys and settings are never targeted.

## Run a scene

From the physical checkout, use the same environment as `npm run desktop:build`:

```bash
npm run demo:scene -- --scene demo-fixtures/scenes/terrain-climb.json \
  --bundle "$bundle" --scratch "$scratch"
```

`$bundle` is the canonical ordinary Outbeat.app and `$scratch` the canonical owner-private task root. Finish lint and tests before the build: their caches can change `node_modules`, which the ordinary stamp verifies. Do not run them concurrently with capture. Frame captures also need `ffmpeg` on PATH. The runner prints the path to `manifest.json`; outputs go to a new scene folder under task scratch screenshots. With `--out <existing-local-directory>`, deliverables go only there (including the manifest), without overwriting existing names. A conflict refuses before launch; if another writer races or a render fails, completed or partial files can remain and there is no success manifest. Pick another directory for a fresh run. Do not commit or upload captures.

`--only <capture>` executes the actions through that capture and skips all other captures. It does not apply the skipped captures' typing or scrolling. Keep explicit actions for any state needed independently of a capture. A refusal or timeout stops without replaying the action; inspect retained run evidence. Ctrl-C or SIGTERM settles only the owned run and its replay service.

## Opt in to macOS window capture

Use the [native end-card example](../demo-fixtures/scenes/desktop-window.json) instead of the app-view example when you need the title bar:

```bash
npm run demo:scene -- --scene demo-fixtures/scenes/desktop-window.json \
  --bundle "$bundle" --scratch "$scratch" --window-capture
```

This path needs Xcode/Swift and macOS Screen Recording permission. `--window-capture` checks permission without prompting before launch. Add `--request-screen-recording` **only with the operator's approval** to ask macOS if permission is missing. If macOS refuses or requires relaunch, grant access to the invoking app in System Settings → Privacy & Security → Screen & System Audio Recording, then relaunch as needed. The OS grants permission to an app, not to an individual window; this runner limits its capture to its own Outbeat child. It never uses the full display, other windows, audio, microphone or global input.

`window-still` is a title-bar PNG (macOS 14+); `recording` is a silent H.264 MP4 for `durationMs` between 500 and 60,000 (macOS 15+). Leave the owned window open and on-screen through capture. A missing, ambiguous or replaced window stops the run, never retargets it. Native recording captures real time and may show the macOS recording indicator in the title bar; it does not step through the scene's other actions. Use `--only` to choose one capture without running the other. Output placement and no-overwrite rules are the same as for app-view captures.

## Author a scene

See the [examples](../demo-fixtures/scenes/) for the answer grid and highlighted column, elevation climb, weekly goals/points, progress charts, sleep stages and a desktop end card. The [schema](../scripts/demo/scene.ts) is authoritative. All examples use the fictional `outbeat-demo` dataset.

- `schemaVersion: 1`; `dataset` names a demo dataset; optional `anchor` pins day zero for relative fixtures. `viewport` is `wide`, `medium`, `narrow`, `wide-short`, `narrow-short` or `{ "width": 1180, "height": 760 }` (420–1440 wide, 600–960 high).
- `navigate` selects `trainer`, `activities`, `health`, `sleep`, `training-plan` or `progress`. `activity` uses the bare fixture `id`; the app selection checks the matching `demo-` ID. `terrain` takes the one-based `section` in the selected activity. `table` takes `chat-answer` (latest answer) or `weekly-points`, `axis: row|column`, and a one-based `index` (body row or column). The highlight lives only in the demo renderer.
- `scroll` takes `region: chat|activity|plan|health` and `position` from 0 to 1. `chat-text` sets up to 512 UTF-16 code units; `chat-submit` waits for the rendered scripted answer. An unmatched question fails without contacting a live provider. `settle` waits for `durationMs` up to 5,000; use it for visual settling, not as proof that an action succeeded.
- `capture` needs a unique slug `name` and `kind: still|frames|window-still|recording`. The native kinds require [explicit opt-in](#opt-in-to-macos-window-capture). A still is `<name>.png`. Frames take `durationMs`, optional `fps` (default 24) and `width` (default 2120 px). Optional `pace` is `{ "kind": "typing", "text": "..." }` or `{ "kind": "scroll", "region": "plan", "from": 0, "to": 0.4 }`. The runner advances that state and waits for paint before each snapshot; frame timing describes playback, not wall-clock recording. Sleep and progress scenes suppress their transient pointer tooltips/cursors so they cannot cover the plotted series. Unscripted chart/CSS animations and timestamps are not frame-clock-controlled.
- JPEG names start at `<name>-000.jpg`; sequences with more than 999 frames use four digits. Each sequence has exactly `round(durationMs × fps / 1000)` frames, with a scene-wide limit of 1,200 frames. The manifest supplies the frame count, fps, dimensions and names for Remotion plus build-driving scene metadata and source `HEAD`.

Only native-admitted demo runs can use the scene actions or unmasked snapshots; ordinary and debug smoke still use their own closed, masked evidence routes. Fixture/scene/script edits do not change the ordinary bundle fingerprint, but the runtime/build inputs and current driver identity are still verified.
