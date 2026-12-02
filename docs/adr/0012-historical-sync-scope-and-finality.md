# 0012 — Historical sync scope, finality and coverage

## Context

Sync can move from a finite history limit to automatic discovery. An interrupted run, a changed limit or a day that is only partly uploaded must not leave gaps or mark data final too early.

## Decision

- Only date-limited progress that continues into automatic discovery is reconcilable. Every other mismatch is explained and never repaired.
- The finite-limit to automatic transition keeps family cursors, counters, unresolved dates and imported coverage. An activity window that the old limit clamped keeps that lower bound while paging, because page numbers belong to the original query. The history state moves to version 2 only while such a window exists, prior builds refuse it, and it returns to version 1 when the window ends. A weekly-steps hint that already reached below the old limit restarts just below it once.
- Once discovery finds an empty year, the automatic floor is never older than the oldest real evidence, so a stale chain of empty hints cannot stop the search decades too early.
- A newly observed upload cannot finalize an older download. An imprecise upload is an interval: its earliest instant must follow the day's end and its latest instant must precede the download. Uncertainty fails closed.
- Coverage evidence says whether a source read covered a whole local day. It never proves a watch upload, and an unknown or ambiguous interpretation is never guessed as full.

## Consequences

- Transitions are pure, idempotent functions of saved state, so an interrupted transition replays safely.
- A change to the discovery limits needs a new decision record.
