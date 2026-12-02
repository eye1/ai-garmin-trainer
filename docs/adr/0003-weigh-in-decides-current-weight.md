# 0003 — A weigh-in decides current weight

## Context

Garmin exposes several weight sources: self-reported weigh-ins, the profile weight field and body-composition rows. They can disagree on the same date.

## Decision

When weigh-in data exists, the latest valid weigh-in is the current weight. It wins over the profile weight field and over body-composition rows on any date where they overlap. Body-composition rows alone do not change current-weight semantics; they only populate history.

## Consequences

- Current weight is predictable and does not flip between sources.
- A body-composition reading that is newer than the latest weigh-in does not become the current weight.
- Changing the priority is a product decision and needs a new decision record.
