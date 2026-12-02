# 0001 — Process-owned cells shared across the launcher and Next bundles

## Context

The desktop launcher and the compiled Next routes are separate bundles that run in one Node process. A module-level singleton is evaluated once per bundle, and again on development reloads, so state shared through a module is not shared. Some state must exist exactly once per process: the Garmin key capability, live configuration, the writer lease, summary lifetime and cancellation, the terrain-tuning store and the Wasm rasterizer, which refuses a second `initWasm()`.

## Decision

State that must be unique per process lives in a narrowly named, non-enumerable slot on the process, not in a module singleton. Each slot is installed only by the launcher, never by a passive import or read. The Garmin connection is set once per process and a later Save never replaces it. Passive reads and imports never start timers or acquire capabilities. Secrets are never written to `process.env`, build config or disk on a live Save.

## Consequences

- Route bundles, reloads and re-evaluated modules observe one owner, one listener and one lease.
- A new cross-bundle cell needs a named slot, a single installer and a test that two module instances see the same value.
- Changing a startup-only value requires a restart.
