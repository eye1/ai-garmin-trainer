# 0002 — Source clock text stays local to its source

## Context

Garmin supplies calendar days as local wall-clock text, instants as GMT or epoch milliseconds, and older stored rows as zone-less text. Interpreting any of these in the host time zone silently shifts data. A calendar day can also be 23 or 25 hours long.

## Decision

- Wall-clock text without a zone stays local to its source and is never read as UTC or in the host zone. Where an instant is required, it is derived from the source's own offset pair.
- An activity's calendar day is the date in Garmin's local start text, stored as `local_date`. Showing, searching, grouping, looking up and joining to daily health use it.
- The activity start instant (`started_at`) is one exception to the first rule: import reads Garmin's local start text in the importing computer's zone. It serves ordering, KPI week windows, the split heart-rate clock proof and Garmin request windows. It is not a calendar day.
- An upgrade that fills `local_date` for rows without it takes the host-local date of `started_at`, which reverses the import reading.
- Day coverage is judged from local timestamps for the day boundaries and GMT timestamps for the real instants. A 23- or 25-hour day is validated from the offset difference, not from an 86,400,000 ms duration.
- FIT lap times are UTC. Zone-less stored lap text from earlier readers is compared as UTC within two seconds. A missing or unparseable time never matches a present one.
- Split heart rate is derived at read time from stored samples inside the split's own measured window. Split instants are explicit-zone ISO. Zone-less stored sample times count as UTC only when the first row exactly equals the activity start. A sample covers the half-open span up to the next sample, clipped to the split end, and is held for at most the shared bridge limit. Missing or invalid heart rate is unsupported time, never zero or interpolated. Support under the minimum fraction makes the result unavailable. Splits are never linked to Garmin laps.

## Consequences

- Activity days, day coverage and split timing do not depend on the machine's time zone or daylight-saving rules. `started_at` does: it reflects the zone of the computer that imported the activity, and so can the KPI week of an activity near a week boundary.
- A day filled by the upgrade stays wrong for an activity imported in a zone other than the upgrading computer's, until Garmin's text is read again.
- A rejected time makes the activity unavailable instead of bridging through erased evidence.
- A new reader or normalizer must label the time basis of every timestamp it emits.
