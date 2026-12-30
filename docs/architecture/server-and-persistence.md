# Architecture: server, persistence and raw payloads

Part of [architecture](../architecture.md).

## Main server and operational components

HTTP routes translate requests/results through feature composition; loopback binding is required and is not an app sign-in boundary. Read the changed area's [architecture guide](../architecture.md#area-guides), not a duplicate component inventory:

- Chat/provider/tool execution: [AI and chat](ai-and-chat.md).
- SQL/math and scoped deletion: [analytics and local data](analytics-and-local-data.md).
- Import/normalization: [Garmin](garmin.md).
- Profile/memory/plans: [personalization](personalization-and-plans.md).
- Native lifecycle/private state: [desktop](../desktop.md).
- Readiness and developer checks: [validation](../validation.md), [guardrails](../project-guardrails.md), [source readiness](../source-beta-readiness.md).

## Persistence owners

Storage adapters use the shared lazy SQLite connection in `db/connection.ts`, which applies ordered migrations and compatibility DDL. [Capability owners](../project-guardrails.md#capability-owners) lists approved direct driver users. Composition binds named capabilities from their feature owners, not a shared storage namespace. Feature applications own policy through synchronous ports; storage owns SQL and row decoding, not prompts or provider calls.

- `conversation-repository`: messages/conversations, pagination, grounding and monotonic message timestamps.
- `conversation-history`: admission/completion journals, segments/CAS, integrity/privacy and durable local-compaction spend. Generation holds no transaction. [Conversation history](../conversation-history.md) owns migration and compatibility.
- `conversation-lifecycle`: one atomic deletion—messages, soft deletion of semantic rows matching conversation ID **and** conversation kind, then conversation—even for a missing target. Chat application selects fallback. Saved/non-conversation memory is outside this scope.
- `training-plan-repository`: singleton SQL/ISO conversion; feature rules own normalization/review/guarded edits.
- `profile-repository`: Profile persistence; no retired proposal/confirmation writer facade.
- `local-data-lifecycle`: exact bulk scopes and rollback; [local-data](analytics-and-local-data.md#local-data-application-and-adapters) owns their exclusions.
- Garmin data has separate owners for activities, detail writes and coverage, activity read models, daily health, athlete baseline and body metrics. `sync-state-repository` owns checkpoints and run records; `import-summary-repository` assembles counts and coverage. Local-data policy interprets selected rows.
- `app-metadata-repository` owns shared key/value persistence. Model selection initializes `ai.chat_model.choice` once from prior intent while preserving original preference bytes.

Storage may depend on plain feature contracts/policy, never AI runtime. Conversation lifecycle depends on pure ID validation, not the reverse. [Bulk deletion](analytics-and-local-data.md#local-data-application-and-adapters) has different scopes from single-conversation deletion. Schema changes require explicit copy rehearsal and must upgrade from every supported schema, since [startup runs them](../desktop.md#schema-upgrades) on users' data. `persistence-ownership.test.ts` covers shared visibility, deletion/rollback and route fallback; history/memory/plan/migration suites cover integration.

A migration step already on `main` never changes, whether it is SQL or TypeScript; add a new schema version and pin its SQL in [`migration-sql.test.ts`](../../tests/migration-sql.test.ts), which checks only the SQL.

## Raw payload and evidence boundary

Normalized facts coexist with a local `garmin_raw_payload` archive. `raw-payload-repository` calls `redactGarminRawPayload` **before** persistence, removing credential/token/auth/cookie/command/environment/path-like fields. The archive is not general model/SQL-tool/renderer/public-artifact input. Bounded analysis bundles have their own redaction/evidence limits. Never put raw FIT, credentials, precise streams or private chat into task/PR evidence.

Ordinary chat displays synthesized prose and a generic local-data marker. Grounding retains ordered tool metadata; local debug is a separate explicit private surface. Failures disclose bounded truthful limitations, not invented facts or raw dumps.
