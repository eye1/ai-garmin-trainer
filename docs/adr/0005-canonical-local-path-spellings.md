# 0005 — Canonical local path spellings

## Context

On Windows one object has many spellings: case differences, 8.3 short names, junctions, `subst` drives, verbatim `\\?\` prefixes and UNC or device paths. On macOS, `/var` and `/private/var` name the same place. Admission, ownership and lease decisions made on a non-canonical spelling can admit two writers or trust an alias.

## Decision

Local paths used for ownership, leases and private state must be the absolute, local, canonical spelling of an existing object. Windows accepts drive-letter absolute paths on fixed, removable or RAM volumes only. It refuses UNC, device, verbatim, relative-drive, forward-slash, alternate-stream, reserved-device and trailing dot or space names. Links and aliases are resolved to the final path before comparison, so all spellings share one lease. Source mode keeps conventional `/var` to `/private/var` parent semantics. The desktop preflight is stricter and independent.

Only at the process boundary, a bundled runtime path passed to Node uses the equivalent DOS spelling. In a Windows Server 2025 x64 check with a CommonJS entry path containing spaces, Node 22.24.0 rejected the verbatim spelling with `EISDIR`; Node 24.24.0 accepted both spellings. The boundary still sends DOS paths; UNC and device paths and all native identity checks stay untouched.

## Consequences

- Alias-based concurrent writer admission is closed.
- Tests and fixtures must build canonical paths, not lexical ones.
