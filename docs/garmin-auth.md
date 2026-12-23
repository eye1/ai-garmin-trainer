# Garmin connection and private key handling

Garmin data comes only from Garmin's official **Personal API** over HTTPS, read with your own **Personal API key**. The app does not sign in with your Garmin email/password, does not handle MFA and does not need Python, uv or uvx.

## Desktop: Connect Garmin

1. Create a key in Garmin Connect (**Settings → Personal API key**, `https://connect.garmin.com/app/settings/personalApiToken`). You sign in and create it in your own browser; the app never automates or observes that session. The Settings link opens that fixed page through the native host.
2. Open **Settings** from the native app menu → **Connect Garmin** (**Replace Garmin key** when one is saved) and paste the key into **Garmin Personal API key**.
3. Select **Finish** to check the key and complete first run. For an existing installation, select **Save**, then explicitly quit and reopen Outbeat. Save never switches the running connection or an active import.

A key is required to open Trainer. The connection summary and key control share one Garmin section; **Key and private storage details** stays collapsed until opened. In ordinary Settings, **Back — keep saved connection**, Cancel and closing Settings discard the typed draft without saving.

### Key presence and replacement

Settings shows presence only: **Key saved**, **Not connected** or **Reconnect needed**. A saved key is never shown again; the field shows a mask. Leaving the field untouched keeps the saved key, typing replaces it, and deleting the masked value clears it on Save. A blank field or the mask never becomes key data or a silent removal. Clearing a key requires re-entry the next time Outbeat opens; it never deletes saved history.

**Save** and first-run **Finish** check each newly typed key. A definite rejection (HTTP 401/403) prevents saving. If Garmin refuses the key exchange with HTTP 400, Outbeat saves the key with a warning: Garmin did not accept it, but the reply does not establish why. A network issue, rate limit or timeout also saves with a warning. Untouched or cleared keys are not checked. Startup, opening Settings and reading status do not check the key.

**Key saved** reports configuration, not ongoing validity. Garmin may expire or revoke a key. Use **Sync → Garmin maintenance → Verify connection** to check the active connection later.

### Storage and privacy

The key is stored in the native owner-private settings file under platform app data (`settings-v3.json`; `0600` in a private directory on macOS, a protected current-user/SYSTEM access list on Windows; pinned no-follow reads, revision-checked atomic writes). This is **plaintext, not encryption**: same-user and privileged processes and backups can read it. The native host passes it to the bundled checker and the owned backend through private stdin, never argv, environment, extra files or logs; the backend keeps it in a process-owned capability that trainer chat, the model, SQL tools, HTTP responses, debug traces and raw archives cannot read. Live provider/catalog updates never carry it. Never paste the key into chat, screenshots, issues or support artifacts.

If Sync or Verify connection says Garmin did not accept your key, check the key and its end date in Garmin Connect. If needed, create a new key and use native **Settings → Replace Garmin key → Save**, then quit and reopen Outbeat. The key may have expired or been revoked; if a new key gets the same response, the problem may be on Garmin’s side. Auto-sync waits for you to resolve this; chat shows when the last successful sync finished, if known. Rate limits and network/service failures do not show that the key is invalid.

Sync errors and local diagnostics may identify the affected endpoint category, HTTP status or response-read stage; they never contain raw Garmin responses, headers, keys or tokens. See [native lifecycle and recovery](desktop.md) and [Garmin access risk](garmin-risk.md).

## Existing installations from the unofficial connector

Earlier builds used an unofficial connector with saved token files. On upgrade, Settings shows **Reconnect needed**: create a Personal API key and save it. Saved history, provider settings and chat are preserved; Trainer opens after you save a key and reopen Outbeat. The old token directory and its files are kept exactly as they were: they are not read, refreshed, converted, moved or deleted, and nothing falls back to them. Their old settings entries stay as inert compatibility metadata in the preserved settings file and are never forwarded to the backend. Delete old token files yourself only when you no longer need them for an older build.

## Maintenance CLIs

The non-serving source CLIs (`doctor`, `db:status`, `db:migrate`) never read native Settings, the Garmin key or token files and never contact Garmin. There is no terminal Garmin sign-in command.
