# 0011 — Additional Garmin evidence: storage and interpretation

## Context

Beyond core activities and daily health, the app stores sleep detail, HRV, VO2 max, Body Battery, stress buckets, FIT running dynamics and lap heart-rate zones. These sources are sparse, can fail independently and must never be filled in by guesswork.

## Decision

- **Storage.** Scalars upsert with coalesce, so a missing value never erases a stored one. Child sets are replaced only when their source object was actually returned. A returned list, even an empty one, is the day's complete event set. An absent list preserves rows. Coverage is written in the same transaction as its data, and a later failed or empty read never demotes populated evidence. Extras never create days or activities.
- **Coverage states.** `populated` means evidence exists. `empty` means the source replied without it. `unavailable` means the source cannot supply it. `failed` means the read failed and nothing is inferred. No row means not imported, which is unknown, never empty or zero. Backfill leaves the source `undefined` for a group that was not part of the read and `null` when the source replied without it.
- **Interpretation.** Policy code reads child sets independently on their own keys. It never zero-fills, forward-fills or averages. A populated group does not imply that every field exists.
- **FIT semantics.** Cadence is cycles per minute, where one cycle is a stride for foot sports or a revolution for cycling, and the fraction is added and never doubled. Lap zones join on the lap's own `message_index`. A duplicate or unknown reference makes all lap zones unavailable rather than shifting time onto another lap. Zone time from samples uses only boundaries stored in the file, never today's zones, and is labelled an estimate.
- **Daily rows.** A dateless entry belongs to no day and is skipped.
- **Finality.** A reader that supplies coverage chronology selects coverage-based finality instead of upload-based finality.

## Consequences

- Views can distinguish "no data" from "not yet read".
- Every new evidence group needs the same coverage states and tests for the omitted-source case.
