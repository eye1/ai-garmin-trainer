# Demo fixtures and scripted chat

Developer-only tooling that opens the real Outbeat app on deterministic, presentable data, for screenshots, demos and promo video. To render a shot list, use [demo scenes](demo-scenes.md). It changes no product behavior. The fixtures are text files in this public repository, so they hold only invented or sanitized data. Nothing here ships: [release exclusion](#release-exclusion) is tested.

## What it is

| Part                | Where                                      | Job                                                                                                   |
| ------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Dataset             | `demo-fixtures/datasets/<name>/`           | One JSON file per profile, activity, stream, health day, plan week, chat, memory item and the summary |
| Chat script         | `demo-fixtures/chat/<name>.json`           | Model answers the app replays: tool calls and text                                                    |
| Schema and builder  | `scripts/demo/schema.ts`, `build.ts`       | Validates the files and builds a verified database plus keyless settings                              |
| Replay and recorder | `scripts/demo/chat_replay.py`, `record.py` | A loopback model stand-in, and a proxy that records a real run to a script                            |
| Open command        | `scripts/demo/open_demo.py`                | Launches the ordinary build on a demo dataset and keeps it open                                       |
| Mock overlay        | Any local JSON file, plus `--overlay`      | A one-off patch or a fully synthetic dataset, with no repository change ([overlays](#mock-overlays))  |

The committed fictional dataset is `outbeat-demo`. The authored smoke recipe (`smoke_recipe.ts`) is separate and keeps its own data, version and contracts; both share the build and publish helpers in `scripts/desktop/smoke_database.ts`.

## Commands

```bash
npm run demo:build -- --dataset outbeat-demo --scratch "$scratch" [--anchor 2026-11-30] [--overlay mock.json]...
npm run demo:open  -- --dataset outbeat-demo --bundle "$bundle" --scratch "$scratch" [--anchor 2026-11-30] [--overlay mock.json]...
npm run demo:record -- --upstream https://api.example.com/v1 --model <id> --out demo-fixtures/chat/<name>.json
```

`$scratch` is the canonical allocator-returned task root (owner-only `0700`); `$bundle` is a current physical `npm run desktop:build` ordinary app. Run plain npm from the physical task checkout.

**`demo:build`** validates every file, migrates in memory, inserts with prepared statements, checks schema, integrity, foreign keys, finite numbers and the dataset's declared coverage, then exclusively publishes `<scratch>/demo-<uuid>/{app.sqlite, settings-v3.json, provenance.json}` (`0600`, directory `0700`). An existing destination refuses. The settings are keyless: they select the Ollama route, a replay URL and one `Scripted demo` model entry, and enable Memory and the saved summary with local deterministic embeddings and no extraction call, so the Memory view shows the fixture summary, preferences and items with no network.

**`demo:open`** builds, starts the replay server, and launches an owned copy of the ordinary bundle through the existing ordinary admission: owned HOME-neutral state root, owned online database copy, no operator singleton, settings, keys or Garmin access. It presents the window (`presentNaming`), verifies the hydrated renderer, prints a handle file (`demo-handle.json`, `0600`, holding the run identity and bridge capability for a driver such as scene capture), then stays open until Ctrl-C or SIGTERM. It disposes only the run copy, the replay server and what it created; the operator's normal app is never targeted. An invalid fixture refuses before any launch.

**`demo:record`** is a loopback proxy. Point the app's Ollama base URL at the printed address and ask your questions; each model answer is written, in order, as a script turn (`match.equals` the question). Stop it with Ctrl-C to write the file. The upstream must be `https`. The key comes from the `--key-env` variable (default `DEMO_RECORD_API_KEY`) or one line on stdin, only at run time: it is never written to a script, settings or log. Redirects are refused and an existing `--out` is never overwritten. A recording against a paid or online provider needs the operator to name the provider and model and approve the spend at that moment; tests use an owned loopback fake upstream.

## Mock overlays

Need different data for one shot, such as another answer, an extra night or more weeks? **Write an overlay; do not open a task.** An overlay is one small JSON file in a folder you own (the workspace `artifacts/` or task scratch). Pass it with `--overlay <file>` (repeatable, applied in order) to `demo:build`, `demo:open` or `demo:scene`. Promote data into the committed fixtures only when it is reusable.

An overlay is data only: no code, no templates evaluated at run time, no network and no writes into `demo-fixtures/`. It is read like a fixture (regular file, no link, at most 4 MiB, no repeated key, the [sanitization denylist](#sanitization-checklist)), merged on the raw records, and then checked by the same schemas and cross-checks. Every refusal names the overlay file and the field inside it, for example `mock.json → activities.tempo-run.sport`. A scene's own overlay applies first, then each `--overlay` file.

| Key                                                                    | Meaning                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`, `description`                                         | `1`, and an optional note                                                                                                                                                                                                                                                                          |
| `base`                                                                 | A dataset name, or `null` for an **empty base**. Default: the dataset of the scene or `--dataset`. Only the first overlay sets it.                                                                                                                                                                 |
| `dataset`                                                              | Header fields to set. An empty base needs `requires` (the screens it covers, enforced as usual); `timeZone`, `model` and the date mode default to UTC, `outbeat-demo-script` and relative. A dataset patch never renames or changes the date mode, and the anchor stays `--anchor`/scene `anchor`. |
| `profile`, `generalPlan`, `summary`                                    | Shallow-merged singletons. `generalPlan` and `summary` take `null` to remove.                                                                                                                                                                                                                      |
| `activities`, `streams`, `health`, `weekly`, `conversations`, `memory` | Items by key. A new key adds a **complete** item; an existing key is shallow-merged (arrays replaced whole); `null` removes it (an activity takes its stream along). Health keys are a day offset such as `"-3"` or an ISO date; weekly keys are a `weekOffset` or a Monday.                       |
| `generate.activities[]`                                                | Seeded, summary-only outings: `seed`, `from`/`to` (offsets or ISO dates, at most 400 days), `perWeek` or `weekdays` (0 = Monday), and `sports[]` (`sport`, `weight`, `name`, `hours`, `durationMin`, `distanceKm`, `avgHeartRate`). Ids are `gen-…`.                                               |
| `generate.health[]`                                                    | Seeded health days with a plausible sleep night: `seed`, `from`/`to` and optional `sleepHours`, `restingHeartRate`, `hrvMs`, `stressAvg`, `bodyBatteryMorning`, `steps` ranges.                                                                                                                    |
| `generate.weekly`                                                      | The [`weekly-series.json`](#fixture-format) shape.                                                                                                                                                                                                                                                 |
| `chat.turns[]`, `chat.base`                                            | Scripted turns. New turns are **prepended** so they win the first match; a turn with an existing `id` replaces that turn in place. `chat.base` names another committed script, or `null` for only the overlay turns (the default for an empty base). Tables are ordinary Markdown in `text`.       |

A scene step must still fit the overlaid data: a `table` mark needs that many columns in your answer, and a `chat-submit` `until: pending` capture needs the turn to keep a tool step and its delays, so copy the committed turn's steps and change only the text. Patching `sleepScore` does not change `sleepDetail`; patch both for a consistent night.

An authored or patched item beats a generated one with the same id or day. Overlay chat answers are mocks: they are checked for schema and denylist, not for numbers matching the data (committed turns keep that check). A scene may carry an inline `overlay` object, or `{ "file": "<path relative to the scene>" }`.

Each build records `overlays: [{ source, sha256 }]` in `provenance.json` and the scene `manifest.json`: the overlay's absolute path (or `scene-inline`) and the SHA-256 of its canonical JSON. Without an overlay the key is absent and the output is unchanged.

Committed examples are in `demo-fixtures/overlays/examples/`, which [never ships](#release-exclusion) and is built by a test:

- `synthetic-week.json`: an empty base, generated outings, sleep and weekly history, a saved chat and an inline table answer. Run it with `--dataset synthetic-demo` (any slug names the build).
- `extra-night-and-answer.json`: patches `outbeat-real-demo` with a changed sleep night, a replaced sleep answer and one added outing.
- `more-weeks.json`: adds eight older weeks of plans and reviews to `outbeat-real-demo`.

```bash
npm run demo:scene -- --scene demo-fixtures/scenes/promo-rest-health.json \
  --overlay demo-fixtures/overlays/examples/extra-night-and-answer.json --bundle "$bundle" --scratch "$scratch"
```

## Real-data import

`demo:import` (`scripts/demo/real_import.ts`) turns an operator-approved selection from the operator's own Outbeat database into fixture files. It is developer-only and never targets the operator's running app.

```bash
npm run demo:import -- candidates --source "$db" --home "$home" --scratch "$scratch" [--from YYYY-MM-DD] [--to YYYY-MM-DD]
npm run demo:import -- import     --source "$db" --home "$home" --scratch "$scratch" --selection "$selection"
npm run demo:import -- check      --home "$home" --dataset <name>
```

- **Read-only source.** The original is opened read-only, copied by an online (WAL-consistent) backup into private scratch, and fingerprinted (files and row counts) before and after. Any difference fails the run. Only a database at the current schema version is accepted. The backup copy is removed afterwards.
- **Home exclusion (hard rule).** `$home` is an owner-only (`0600`) JSON file `{ "lat", "lon", "radiusMeters" }` outside the repository, such as under the workspace's ignored `artifacts/`. A missing file blocks the run. An activity whose route starts or ends within the radius is never listed or imported. A route that only passes the radius is flagged `passesNearHome` for the approver. Output reports counts such as "home check passed: N excluded", never the coordinates. `check` re-runs the rule on the written fixtures.
- **Selection.** `candidates` lists activities as an opaque `ref`, date, sport, size and a start area rounded to 0.1°. The approver picks refs and gives each a neutral name in a selection file `{ dataset, activities: [{ ref, name }], health?: { from, to } }`. `import` writes `activities/`, `streams/` and `health/` into `demo-fixtures/datasets/<dataset>/`, refusing to overwrite a file; the dataset's `dataset.json`, `profile.json` and chat remain authored.
- **What is mapped.** Fixture ids are slugs of the neutral names and dates become offsets from the newest included day, so no real id, date, device, account, raw payload, free text or real split key is written. Source labels are kept only when they look like Garmin codes (`AEROBIC_BASE`). Streams are thinned to the cap. Zero heart rates are omitted.

## Fixture format

Every file has `schemaVersion: 1`; unknown keys, duplicate keys, non-finite numbers, a `0` heart rate (use `null` or omit) and a missing or dangling reference refuse with the file and field. File names are stable slugs (the file name equals the item `id`), so diffs stay reviewable. `scripts/demo/schema.ts` is the format; read it for each field.

- `dataset.json`: `name` (= folder), `dates` (`absolute` ISO dates, or `relative` offsets such as `{ "dayOffset": -3, "time": "07:30" }` and `{ "weekOffset": -1 }` from an `anchor` that defaults to the build day, so "this week" always looks current), `timeZone`, `model.modelId`, `chatScript`, and `requires`: the screens the dataset must cover. A build fails if a required screen has no data.
- `profile.json`, `general-plan.json`, `summary.json`.
- `activities/<id>.json`, with optional `laps`, `heartRateZones` and a `snow` block of lift/run splits; `streams/<id>.json` with `columns` and `rows` (route, heart rate, speed, altitude, grade). Each stream is capped at **1,500 points** (`STREAM_POINT_CAP`), thinned by the author so charts and maps look unchanged.
- `health/<n>.json` (one civil day, with optional sleep, HRV, stress, Body Battery and VO₂ max detail), `weekly/<n>.json` (plan, review and KPI sets with assessments), `conversations/<id>.json`, `memory/<id>.json`.
- `weekly-series.json` (optional, relative datasets): a compact generator for weekly history. It names an inclusive `weeks` range of past `weekOffset`s, a KPI template, a per-week `achievement` pattern (cycled, oldest first) with a bounded seeded `spread`, and plan and review title and body templates with `{week}`, `{theme}`, `{percent}`, `{points}` and `{total}`. The loader expands it into ordinary weekly records that pass the same schema, so the output is deterministic. A `weekly/*.json` file for the same week overrides the generated one. Write plans and reviews as fiction, never from real data.
- `generated.json` (optional): committed seeded generators `{ "schemaVersion": 1, "activities": [...], "health": [...] }` in the [overlay generator format](#mock-overlays). `outbeat-real-demo` uses it for fictional outings from 1 August, so its monthly numbers look like an active hiker's. Authored files win over generated items.
- `dataset.json` `model.label` (optional): the demo-renderer label of the model picker, "Outbeat coach" by default.

Each fixture id becomes a deterministic, Garmin-like numeric activity id (eleven digits, hashed from the fixture id, collision-checked per dataset); it is not a real Garmin id. Scenes and chat scripts keep naming activities by fixture id. A script writes `demo-<id>` in `garminId` arguments, and the build resolves it to the numeric id in a private copy of the script that the replay serves. Hard-coded numeric ids and unknown references refuse.

## Chat scripts

A script is an ordered list of turns. A turn has a `match` on the latest user text (exactly one of `equals`, `contains`, `regex`, all case-insensitive) and ordered `steps`: `toolCalls` (real tool names and JSON arguments; the app executes them against the demo database) or `text`, each with optional `delayMs`. The first matching turn wins, so keep a specific `match` ahead of a broader one. End each turn with a `text` step. Chat titles are answered locally without consuming a script.

A data answer runs a `runReadOnlySql` step against the demo database, then states a Markdown table of the values it returns. State only numbers the fixtures produce at the scene's `anchor`; `tests/demo-fixtures.test.ts` runs each scripted query and checks that every returned number appears in the answer. A mismatch is a fixture bug: fix the text, not the check.

A question that no turn matches gets an explicit HTTP 422 `demo_script_no_match`, which the app shows as a provider error. There is never a live-model fallback and the replay server makes no network call. Requests with `stream: true` are refused, as the app does not stream. Both replay and recorder bind loopback only.

## Standing authority

Any task may add, edit or update demo fixtures and chat scripts when its work needs them, as reviewable text through its normal PR. A task that breaks a fixture (a schema change, say) fixes it. **New real-data fixtures need operator approval of the sanitized list first.**

## Sanitization checklist

Committed fixtures are public. Before any real-derived data is committed, confirm every item:

- No device or account identifier, serial, MAC, email, user or owner id, or real Garmin id: ids are synthetic, derived from fixture ids. The builder refuses fields named like these (`deviceId`, `serialNumber`, `garminId`, `email`, `token`, `apiKey`, `password`, `payload`, `raw`, `fit` and similar).
- No raw API payload, FIT file or path to one, and no token or key of any kind.
- Routes are not a real home, workplace or other identifying place: shift, rotate or replace them, and drop the start and end of a route near them.
- Names, notes, chat text and memory contain no real person, address, phone or employer.
- Dates are shifted or relative; nothing is copyable back to an account.
- A person (the operator) has reviewed the sanitized list and the diff.

The denylist is a safety net for accidents, not proof of sanitization.

## Release exclusion

`.gitattributes` marks `/demo-fixtures` (including the example overlays), `/scripts/demo` and the demo tests `export-ignore`, so `git archive` omits them. `tests/demo-release-exclusion.test.ts` proves that on a tree that contains them, that the assembly script and `src/` never name a fixture path, and that an assembled `src-tauri/resources` holds none. Nothing under `src/` imports a fixture.
