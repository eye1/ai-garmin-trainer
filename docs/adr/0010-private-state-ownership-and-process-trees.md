# 0010 — Private state, ownership and process-tree rules

## Context

The native host and its Node backend share private files, locks and a process tree on macOS and Windows. GUI launches can inherit a permissive umask, Windows has no umask or signals, and a crashed host must not leave state or children behind.

## Decision

- **Private from creation.** Files are private when created, not after a chmod. Unix uses `0600` and `0700`. Windows uses protected or inherited DACLs naming only the current user, SYSTEM or Administrators, set on directories so descendants' files inherit them. The backend runs with an owner-only umask. Existing files' permissions are never changed.
- **Pinned traversal.** A directory is pinned by handle. No component may be a link or reparse point, and every component must be a safe ancestor. Creation is exclusive and never replaces an existing object. Per-directory locks are exclusive and fail closed under contention. They are released on handle close, including process death, and are never stolen.
- **Liveness without signals.** An isolated smoke host on macOS or Windows requires a stdin pipe held open by its runner. If that pipe closes, the host shuts down its owned runtime. The host in turn holds open the backend stdin pipe; EOF signals host loss or, on Windows, graceful quit. On Windows the host shares its kill-on-close job with the backend, so host exit after settlement ends every owned descendant.
- **Settle, then stop.** On SIGKILL no exit hook runs. The process synchronously settles its exact leases, then stops its owned group in the same callback. A child may keep its tree alive after host loss, so it can settle owned state before its descendants stop.
- **Database writer lock is OS-held.** The single-writer guard is an exclusive SQLite lock on `<database>.trainer-lock`, held for the writer's lifetime. It needs no exit hook: the OS releases it when the process ends, so a crash, kill or power loss never leaves a lock that blocks the next start. The file may remain and carries no ownership.

## Consequences

- Tests model parent-swap and held-handle races per platform.
- Node filesystem access is restricted by the `node:fs` group in [`capabilityOwners`](../../scripts/architecture-policy.mjs).
