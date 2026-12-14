# Settings, model choice and memory options

Native Settings is available from the app menu even without a backend. [Desktop](desktop.md#explicit-private-state-adoption) owns storage/adoption/recovery; this page explains controls.

## First run and Settings

Blank installation: **Data → Provider → Connect Garmin → Review**.

1. Create new DB at unused private destination, or select compatible existing SQLite. Use canonical absolute paths/private parents. Existing data becomes writable: rehearse a WAL-consistent populated copy and follow [adoption](desktop.md#explicit-private-state-adoption) before primary cutover. Startup never creates/migrates existing selection.
2. Add models/keys. Storage is owner-private **plaintext**, not encryption. Fixed key mask means presence, not saved value/length. Untouched keeps, typing replaces, Backspace/Delete on saved mask marks removal. See [older settings files](desktop.md#older-settings-files) for compatibility and recovery.
3. Enter your required [Garmin Personal API key](garmin-auth.md#desktop-connect-garmin).
4. Finish checks the key and local setup, then separately commits the database and settings before opening Trainer. It doesn't call your model provider or start a manual sync. Failure does not erase committed resources; Retry opens committed config, or after DB-only interruption select the retained file as existing.

No env-file/old-pointer import. Invalid/unsupported saved state is not blank-install authority; originals remain.

### Catalog and provider controls

Add/remove literal Model IDs grouped by ChatGPT subscription, OpenAI API, DeepSeek, Ollama, OpenRouter and Anthropic API. Keys shared per provider, valid old aliases hidden/preserved. No default/first-option/fallback; explicit Trainer choice even with one eligible entry. [Runtime](local-runtime.md#runtime-trainer-model-preference) owns compatibility.

[ChatGPT](chatgpt.md) uses native browser authorization, retained-versus-new connection and independent credential/catalog commits, not API/Codex keys. Ollama daemon/models stay operator-managed with a loopback endpoint under **Chat connection**. [OpenRouter](local-runtime.md#opt-in-openrouter-chat) is explicit opt-in with privacy/reliability limits. [Anthropic API](local-runtime.md#anthropic-api-console-key-and-plan-credits) takes a Claude Console key. Catalog edits keep key controls mounted.

### Route maps

**Mapbox token** is optional. Enter your own Mapbox public token (`pk.…`); secret tokens (`sk.…`) and other values are refused before Save. With a token, the enlarged Route map opens in Outdoors 3D and offers 2D and other styles (Standard dusk, Satellite, Dark and Light). In 3D, the opening view and **Fit** frame the whole route at an angle suited to its shape and elevation. In 2D, **Fit** frames the route with north up. Right-drag to rotate and tilt, or click the compass to point north without refitting.

If 3D terrain is unavailable, the route stays in Mapbox in 2D. If Satellite imagery is unavailable, choose another style. If Mapbox refuses the token or the base map can't load, a short note explains the switch to the standard map. Without a token, Outbeat uses the standard map directly.

The token is stored with the provider keys, applies live after Save and is never shown again, sent to the trainer or written to traces. Only the enlarged map reads it, through a same-origin no-store request. [Privacy](../README.md#privacy) lists what Mapbox receives.

### Save and activation

Save commits privately, then live-applies **only catalog/shared provider keys and the Mapbox token**. Inspect Applied/saved-not-applied/unknown. Reload reconciles without replay; Trainer choice is preserved. DB/Garmin/Auto-sync/endpoints/memory need explicit quit/reopen. Restart-required notice appears for this confirmed Save's effective startup changes, not unchanged/repeated/live-only edits with old pending state or restoration to active values. Dismissal does not restart; Save never starts backend/live DB/account switch. [Activation](desktop.md#save-and-live-activation) owns uncertainty.

When Trainer is open, a completed **Save settings** or **Cancel edits** closes Settings; reopen it from the app/File menu. A restart notice or warning is shown first. Refused, failed or uncertain Saves, a failed reload or close, and Settings opened before Trainer starts stay open.

## Garmin access in Settings

If the key is missing or needs reconnecting, Outbeat opens Settings at Garmin and does not start Trainer. Add the key, Save, then quit and reopen Outbeat. [Garmin connection](garmin-auth.md) explains key checks, replacement and recovery. [Hourly auto-sync](sync-and-health.md#hourly-auto-sync) owns eligible latest refreshes.

**Auto-sync** defaults On and refreshes latest data hourly after history import completes, only while the app runs. Off prevents automatic work; manual Sync stays available. Save, then quit and reopen to apply.

Garmin history → Limit how far back reveals required Import from date. Otherwise explicit Sync uses bounded automatic discovery. Off-and-Save/reopen restores automatic mode; [date rules](desktop.md#history-and-memory-controls) preserve drafts/invalid-date correction. [Sync](sync-and-health.md) owns progress; [extra data](garmin-extra-data.md) owns fields/backfill.

## Trainer model selector

Model (accessible **Trainer model**) lists eligible activated entries, omitting missing-key cloud and retaining eligible keyless Ollama. Unavailable saved choice remains warned, never replaced. Configure/confirm live apply, then Retry model availability. Selection affects future turns only and persists per DB; no Reset/default. Eligibility is not funding/install/readiness, exposes no keys and changes no summary/title choice.

Profile & data owns Profile/imported facts/debug/deletion; Sync owns verification/import/detail maintenance; Memory is separate.

## Cross-chat memory and debug traces

Defaults: Remember across chats **Off**, independent memory/title model **Unselected**, advisory generated target **6000** characters (1000–20000). Preferences are separate; target is not maximum. Save then reopen. Native On does not undo immediate Trainer Disable; Summary Off does not disable titles. Selected model may receive context; smaller is often sufficient.

[Memory](memory.md) owns controls, [summary](cross-chat-summary.md) protocol/privacy/usage. Legacy embedding and extraction fields are no longer in Settings. Existing saved values stay in the private settings file. Ollama chat remains independent.

Local persistence and memory failures identify the operation and safe cause. The local process log can include structured codes and validation rules; it does not include saved data, credentials, or arbitrary upstream error text. On an uncertain outcome, reload saved state rather than repeating the action blindly.

Chat explains provider failures using safe information such as HTTP status, the failing stage, and documented error types. Local provider diagnostics retain those details without logging arbitrary upstream message text, which can contain credentials or echo your request.

Debug traces are always enabled and may contain private Garmin/chat/tool context. Keep local; never include in screenshots/support artifacts. A rejected or failed weekly, KPI, recipe or General Plan save is always kept in the trace, whatever its position in the turn, with its structured code/path/rule (or exception class and safe message); weekly, KPI and recipe saves also keep their full input so the refusal can be reproduced. Other tool results keep the existing planning-context omissions.
