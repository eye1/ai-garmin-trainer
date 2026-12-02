# 0006 — App icons render from one full-bleed master

## Context

macOS draws a grey plate behind icons that are not full-bleed. Shipped icons must be byte-reproducible and must not change when the renderer or platform changes.

## Decision

`src/app/icon.png` is the single master: operator-approved full-bleed artwork used byte-for-byte. `node scripts/desktop/render_icons.mjs` produces `src-tauri/icons/icon.{png,icns,ico}` with the pinned resvg renderer. resvg rasterizes SVG only, so the PNG is embedded as a full-canvas image and every size is a resample of the untouched pixels. The script verifies the master's SHA-256, refuses any pixel with alpha below 255 and accepts only non-interlaced 8-bit RGB or RGBA. Nothing is downloaded and no platform tool is needed. A second run gives identical output.

## Consequences

- Replacing the artwork means replacing the master and its recorded hash in one reviewed change.
- A transparent margin is rejected rather than rendered.
