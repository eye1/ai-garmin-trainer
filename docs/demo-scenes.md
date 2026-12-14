# Demo scenes

A scene is a reviewed JSON shot list for the real, isolated Outbeat app. It presents an owned copy of the ordinary build on [demo fixtures and keyless scripted chat](demo-fixtures.md). The default capture is the full app view, with no privacy mask and no macOS title bar. It needs no Screen Recording permission. The normal app, database, keys and settings are never targeted.

## Run a scene

From the physical checkout, use the same environment as `npm run desktop:build`:

```bash
npm run demo:scene -- --scene demo-fixtures/scenes/terrain-climb.json \
  --bundle "$bundle" --scratch "$scratch"
```

When invoking from a Bash tool, set its timeout above the whole scene lifecycle, including startup, cleanup and up to 900 seconds for each `map-state` wait.

For app-view smoke, add `--quiet` to leave the owned WebView nonactivating. It cannot be combined with native window capture or a Screen Recording request. Quiet snapshots show rendered app content, not foreground focus or native window chrome.

Run a scene that needs the live Mapbox map presented, without `--quiet`: one with `--mapbox-token-file`, `map-state: mapbox` or any `map-control` step. A nonactivating WebKit window may stop drawing the WebGL map, so Mapbox never becomes ready and the scene waits on the loading or standard map. The presented window comes to the front and can interrupt the operator. Quiet stays right for keyless, `synthetic-invalid` fallback, standard-map and inline-card checks.

An app-view still larger than the bridge's [PNG size bound](smoke/protocol.md#transport-and-privacy) is refused with `Bridge status 409: PNG bound`, and the run stops without that image. A detailed live Mapbox map at the `wide` viewport on a Retina display can exceed it. For such a shot, use [window capture](#opt-in-to-macos-window-capture) when Screen Recording access is already granted, or capture every build you compare at the same smaller viewport.

Use plain `npm run`, never `npm run -s`: `-s` adds `npm_config_loglevel` to the environment, which the ordinary build identity binds, so the capture refuses. The refusal names the differing variable (never its value).

`$bundle` is the canonical ordinary Outbeat.app and `$scratch` the canonical owner-private task root. Finish lint and tests before the build: their caches can change `node_modules`, which the ordinary stamp verifies. Do not run them concurrently with capture. Frame captures also need `ffmpeg` on PATH. The runner prints the path to `manifest.json`; outputs go to a new scene folder under task scratch screenshots. With `--out <existing-local-directory>`, deliverables go only there (including the manifest), without overwriting existing names. A conflict refuses before launch; if another writer races or a render fails, completed or partial files can remain and there is no success manifest. Pick another directory for a fresh run. Do not commit or upload captures.

Add `--overlay <file>` (repeatable) to render the same scene on different data, such as another answer, an extra night or more weeks, with no repository change. A scene can also carry an `overlay`, inline or as `{ "file": "<path relative to the scene>" }`. See [mock overlays](demo-fixtures.md#mock-overlays). The manifest lists each applied overlay's source and SHA-256. Scene validation (an `activity` id, a `terrain` section, History weeks) sees the overlaid dataset.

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

See the [examples](../demo-fixtures/scenes/). The `promo-*` scenes run on the sanitized real-data `outbeat-real-demo` dataset and cover the shot types of the Outbeat promo: hook stills, ask and answer with a pending frame and a highlighted column, climb descent, all-year search and snow runs, goals history with marks, weekly progress with read-outs and plan tabs, Health daily and monthly, and the end card. The other examples use the fictional `outbeat-demo`. The [schema](../scripts/demo/scene.ts) is authoritative, and a refusal names the file and field before any launch.

- `schemaVersion: 1`; `dataset` names a demo dataset; optional `anchor` pins day zero for relative fixtures. Optional `"mapboxToken": "synthetic-invalid"` saves a fixed fictional Mapbox token that Mapbox refuses, to show the route map fallback; `--mapbox-token-file <file>` saves the one Mapbox public token from an owner-only file in the run copy's settings, so a scene can show the live Mapbox map; the value is never printed or written to the manifest. A scene whose answers name months or dates should set `anchor`. `viewport` is `wide`, `medium`, `narrow`, `wide-short`, `narrow-short` or `{ "width": 1180, "height": 760 }` (420–1440 wide, 600–960 high).
- `navigate` selects `trainer`, `activities`, `health`, `sleep`, `training-plan` or `progress`. `activity` uses the bare fixture `id`; the runner resolves the activity's numeric id, selects it, then clears the search text, which would otherwise show the id. `terrain` takes the one-based `section` in the selected activity.
- **Plan:** `plan-tab` (`current`, `next`, `general`, `history`, `progress`) clicks the real tab, after a `training-plan` or `progress` navigation. `history-week` opens the one-based Nth History week (1–12, within the weeks the dataset has). `progress-period` is `1m`, `2m`, `3m`, `6m` or `12m`, on the Progress tab. `health-period` is `daily`, `weekly` or `monthly`, after navigating to `health`.
- **Search:** `activity-search` types text (up to 100 characters) into the activity search after navigating to `activities`; the frame `pace` `{ "kind": "activity-search", "text": "..." }` types growing prefixes of it and captures the list narrowing.
- **Enlarge:** `enlarge` presses the real expand icon of the Activity widget `heart-rate`, `elevation`, `speed`, `route` or `zones` and waits for its modal; `enlarge-close` presses its Close button. With the route map enlarged, `route-metric` (`grade`, `hr-zone`, `speed` or `plain`) presses that Route colour button and waits until it is selected; an unavailable metric refuses. `map-control` (`two-d` or `three-d`) presses the enlarged Mapbox map's 2D or 3D button. If terrain is unavailable, `three-d` refuses. `map-control` also supports `rotate` (a fixed right-drag in the owned WebView), `north` (focus and press the compass after rotation), and `fit` (press Fit after rotating away from a fitted view). The compass checks that the bearing changes, points north, or returns to the bearing before the drag, respectively. These steps do not exercise trusted hardware input. `map-state` waits until the enlarged map shows `mapbox` ([presented runs only](#run-a-scene)), the `fallback` note or the `standard` map without a note; it allows up to 15 minutes, so an operator can save or remove a Mapbox token in the run's own Settings window meanwhile. A demo run admits a saved Mapbox token but no provider keys. `viewport` (`width` 420–1440, `height` 600–960) resizes mid-scene, for example to a narrow width after navigating.
- **Marks:** `table` takes `chat-answer` (latest answer) or `weekly-points`, `axis: row|column`, and a one-based `index`. `cell-mark` marks one `weekly-points` cell by one-based `row` and `column`; `total-mark` marks the Total row. Each replaces the earlier mark. The highlight lives only in the demo renderer.
- **Read-outs:** `readout` shows the real tooltip of the one-based `point` on the `achievement` chart (Progress tab) by moving a pointer over it. The demo renderer hides chart tooltips and cursors otherwise, so a read-out is the only time one shows. `readout-clear` removes it.
- **Chat:** `chat-text` sets up to 512 UTF-16 code units. `chat-submit` waits for the rendered scripted answer, or with `"until": "pending"` stops at the pending state once a tool step has completed, so a capture shows the model-call and tool counters. A following `chat-answer` waits for the answer. An unmatched question fails without contacting a live provider.
- `scroll` takes `region: chat|activity|plan|health` and `position` from 0 to 1. `settle` waits for `durationMs` up to 5,000; use it for visual settling, not as proof that an action succeeded.
- `capture` needs a unique slug `name` and `kind: still|frames|window-still|recording`. The native kinds require [explicit opt-in](#opt-in-to-macos-window-capture). A still is `<name>.png`. Frames take `durationMs`, optional `fps` (default 24) and `width` (default 2120 px). Optional `pace` is `{ "kind": "typing", "text": "..." }` (chat composer), `{ "kind": "activity-search", "text": "..." }` or `{ "kind": "scroll", "region": "plan", "from": 0, "to": 0.4 }`. The runner advances that state and waits for paint before each snapshot; frame timing describes playback, not wall-clock recording. Unscripted chart/CSS animations and timestamps are not frame-clock-controlled.
- JPEG names start at `<name>-000.jpg`; sequences with more than 999 frames use four digits. Each sequence has exactly `round(durationMs × fps / 1000)` frames, with a scene-wide limit of 1,200 frames. The manifest supplies the frame count, fps, dimensions and names for Remotion plus build-driving scene metadata and source `HEAD`.

## What the shots show

Demo runs present the app as a product shot. Only the demo renderer does this; the app and ordinary runs are unchanged.

- Activity ids are numeric ([fixture ids](demo-fixtures.md#fixture-format)).
- The model picker shows "Outbeat coach", or the dataset's `model.label`.
- The Plan header shows the dataset's `timeZone` with no "device now" text, because the renderer reports that zone to the page.

Only native-admitted demo runs can use the scene actions or unmasked snapshots; ordinary and debug smoke still use their own closed, masked evidence routes. Every action above is refused in any other run. Fixture/scene/script edits do not change the ordinary bundle fingerprint, but the runtime/build inputs and current driver identity are still verified.
