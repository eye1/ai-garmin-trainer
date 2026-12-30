# 0009 — Release packaging and publication constraints

## Context

Three release facts were learned from failures and are not obvious from the code.

## Decision

- The macOS ARM64 DMG has an accepted size budget of 140,000,000 bytes (measured plus headroom) and is created with ULMO compression (the measured 0.4.0 image was 23% smaller than with UDZO; the image format needs macOS 10.15 or later, below the app's macOS 12 minimum). Exceeding it stops packaging before a record exists. Raising it is a reviewed change with the new measured breakdown.
- GitHub can omit draft releases from the by-tag endpoint, even for their author. Absence is established from a complete bounded list. A 404 is never permission to create another release, and an exact draft is read again by its ID.
- The Windows uninstall step uses no `_?=` override. NSIS copies itself to the runner's temp directory and can remove its own uninstaller, so the invocation-owned job waits for the forwarded child as well as the exiting parent.

## Consequences

- A size increase needs a recorded reason, not a silent bump of the constant.
- Release tooling never creates a release from an unconfirmed absence.
