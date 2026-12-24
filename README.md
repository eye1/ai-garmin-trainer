# Outbeat

https://github.com/user-attachments/assets/42663b86-bad4-40a0-816e-f81630457860

**Your hikes. Your goals. An AI trainer to talk it through.**

Outbeat is a free, open-source desktop app for hikers and anyone who would rather be outside. It works with Garmin watches, runs on Mac and Windows 11, keeps your history in a local database on your computer and uses the AI model you choose.

- **Talk to your trainer.** Ask about any hike, week or season in plain words. The trainer looks through everything your watch recorded and does the math.
- **Set your own goals.** Tell the trainer what you want to achieve and it suggests goals for the week, each worth points. Your Garmin data fills in the score, and the trainer goes through the week with you.
- **Every hike, remembered.** Route, heart rate and pace, with each climb and descent split out. Pick any part of a hike and see it on every chart.
- **Rest counts too.** Sleep, resting heart rate and HRV sit next to your days out.

You need a Garmin Connect account and one AI model provider.

- **Apple Silicon Mac:** run this in Terminal:

  ```bash
  curl -fsSL https://raw.githubusercontent.com/eye1/ai-garmin-trainer/main/install.sh | bash
  ```

- **Windows 11 (x64):** download `Outbeat-<version>-windows-x64-setup.exe` from the [latest release](../../releases/latest) and run it. The installer is unsigned, so Edge or Windows may warn first: see [installation step 1](#installation).

Then follow the [installation steps](#installation).

[Website](https://eye1.github.io/ai-garmin-trainer/) · [Install](#installation) · [Releases](../../releases/latest) · [Watch on YouTube](https://youtu.be/Vc9oaMy8aYg) · [Privacy](#privacy) · [Status and limits](#status-and-limits)

_An independent open-source project, not affiliated with or endorsed by Garmin. Formerly AI Trainer for Garmin Connect._

## Why it is different

I use Garmin for hiking and navigation, but wanted a plan built around my own goals: climbing, longer outings, strength and consistency. So I built my own trainer that uses the data my watch already records.

- **Anything measurable can be a goal.** Like 1,000 m of climbing or a two-and-a-half-hour outing. The app checks each goal against your Garmin data, with lines like "Weekly ascent: 1,068 / 1,000 m → 20/20", and the trainer drafts the next week with you.
- **No mystery numbers.** The app adds no readiness or recovery number of its own. The only points are the ones for goals you agreed, and when the trainer compares or ranks, it says what it counted and what was missing.
- **It never asks for your Garmin password.** You create a key in Garmin Connect and paste it in. The app uses Garmin's official Personal API and can only read.
- **Your history lives on your computer.** There is no account to create and no server behind the app. Only what a question needs is sent to the AI model you chose.
- **Use the AI you already pay for.** Sign in with your ChatGPT subscription, bring an OpenAI, DeepSeek, OpenRouter or Anthropic (Claude Console) key, or run a local model with Ollama. The app never switches models on its own.

It is an independent app, not an interface to Garmin Coach or Garmin's suggested workouts: you build your own weekly plan with the AI. It works alongside Garmin Connect, not instead of it. Your watch still syncs to Garmin; this app reads a copy, uses that data to answer your questions and check your goals, and never writes anything back.

### Things you can ask

- "Am I actually getting fitter? Compare my heart rate on similar hikes two years ago and now."
- "Compare my snowboard seasons. A season runs November to May."
- "Give me July and August side by side: steps, kilometres, ascent, calories and active time."
- "We're two-thirds through the month. Am I on track to beat last month's ascent?"
- "Yesterday's hike felt much harder than it should have. Look at the week before it and tell me why."
- "Where on today's hike did my heart rate climb the most, and was it the steep part?"
- "Sync my data, go through last week's goals with me and suggest goals for next week."

## Installation

You need:

- an Apple Silicon Mac (the build targets macOS 12 or later; that minimum is not tested certification) or a Windows 11 x64 PC;
- a Garmin Connect account with data from a Garmin device;
- one AI model provider from the [table below](#choose-a-model).

1. **Install.**
   - **Mac:** run this in Terminal:

     ```bash
     curl -fsSL https://raw.githubusercontent.com/eye1/ai-garmin-trainer/main/install.sh | bash
     ```

     [`install.sh`](install.sh) downloads the [latest release](../../releases/latest), verifies its published checksum and copies the app to Applications. It needs no `sudo` and does not touch your data. To install the DMG by hand instead, see the [release guide](docs/release.md).

   - **Windows 11:** download `Outbeat-<version>-windows-x64-setup.exe` from the [latest release](../../releases/latest) and run it. It installs for your user only, without administrator rights, and needs the Microsoft Edge WebView2 Runtime that Windows 11 includes. Because the installer is unsigned, Edge may say it "isn't commonly downloaded" and offer only Delete: open the arrow next to **Delete** and choose **Keep anyway**. If Windows then shows "Windows protected your PC", choose **More info**, then **Run anyway**. Never turn off Windows protection to get past these warnings. [Windows notes](docs/windows.md)

2. **Open the app:** from Applications on a Mac, or from the Start menu on Windows.
3. **Follow the first-run Settings.** Create a new database, then add a model provider. [Settings](docs/settings.md#first-run-and-settings) explains each step.
4. **Connect Garmin.** Create a Personal API key in Garmin Connect (Settings → Personal API key), paste it into Connect Garmin, finish, then quit and reopen the app. [Garmin connection](docs/garmin-auth.md) has the details.
5. **Import your data.** Open Sync and choose Sync latest, then Import older data for your history. A long history can take several runs.
6. **Ask.** Pick a model under the chat box and ask your first question.

![Garmin connection settings showing that a key is saved, without exposing it](docs/screenshots/connect-garmin.png)

### Choose a model

| Provider             | What you need                         | Good to know                                                                                                                                                    |
| -------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ChatGPT subscription | A ChatGPT plan; sign in from Settings | Uses your plan's usage, with no API key. [ChatGPT access](docs/chatgpt.md)                                                                                      |
| OpenAI API           | An API key                            | Billed by OpenAI per use, separately from a ChatGPT plan                                                                                                        |
| DeepSeek             | An API key                            | Billed by DeepSeek per use                                                                                                                                      |
| OpenRouter           | An API key                            | Privacy and reliability depend on the model. [OpenRouter](docs/local-runtime.md#opt-in-openrouter-chat)                                                         |
| Anthropic API        | A Claude Console API key              | Billed per use, or from the monthly API credits of a Max, Ultra or Team plan. [Anthropic API](docs/local-runtime.md#anthropic-api-console-key-and-plan-credits) |
| Ollama               | Ollama running on this computer       | Chat requests stay on your computer. You install and manage Ollama and its models yourself                                                                      |

There is no default model and no automatic fallback. How well the trainer works depends on the model: it must call tools reliably, which small local models may not do.

### Upgrading

There is no auto-update. Quit the app, then install the new release the same way: on a Mac run the install command again, on Windows run the new installer over the old one. Either way the app is replaced and your data is kept. Keep the previous installer and a copy of your settings if you may want to go back. The app is named Outbeat; versions up to 0.1.6 were named _AI Trainer for Garmin Connect_ (up to 0.1.4, _Garmin Trainer_). On a Mac, the installer removes those earlier apps after installing Outbeat, which uses the same data and settings; remove the old Dock pin or Login Item once. Upgrading from the old _Garmin Trainer_ Windows program is not supported. A copy installed by hand is not replaced automatically: do not run both names together. See [installing a release](docs/release.md#installing-a-published-release--only-after-an-actual-authorized-release).

When a new version needs a newer database format, it backs up your database and upgrades it at the next start; you do nothing. The backup stays in the `backups` folder beside the database until you delete it. Older app versions can't open an upgraded database; the release notes say when the format changes. [Database upgrades](docs/desktop.md#schema-upgrades)

## What is inside

### Weekly plans and goals

![Trainer chat going through last week's goals (weekly ascent, long outing, days out) and drafting the next week](docs/screenshots/chat.png)

Plan each week with the trainer in chat. You agree a handful of goals, each with the points it is worth. At the end of the week the trainer reviews it with you and drafts the next one. Say "draft only, do not save" when you want to discuss a plan without saving it.

![The current week's goals, what the watch has measured so far and the points earned, with the week's plan notes](docs/screenshots/weekly-plan.png)

The app fills in what you actually did from your Garmin data where it can, and shows each goal, its result and its points in one grid. A General Plan holds your longer-term direction.

![Points earned each week over three months, and weekly ascent compared with each week's goal](docs/screenshots/weekly-progress.png)

Progress charts show each goal, week by week, over the last one to twelve months. You don't enter anything by hand: every time you sync, the app re-measures this week and last week from the new Garmin data and updates the points.

### Activities

![A hike with its summary, intensity minutes, Garmin's training effect and heart-rate, elevation and speed charts](docs/screenshots/activity.png)

Search your activities and open any of them: heart rate, elevation and speed charts, time at each effort level (heart-rate zones), laps, a route map and Garmin's training effect.

![A hike split into climbs, descents and rolling sections, with one steep climb selected, the section sliders and each section's distance, ascent, grade, duration, pace and average heart rate](docs/screenshots/terrain-sections.png)

Hikes and walks are split into climbs, descents and flatter sections, each with its distance, ascent, grade, pace and average heart rate. The sections are estimated from elevation data. Use the sliders to change how short a section can be and how much the grade must change to split a climb or descent. Select a section to mark it on the heart-rate, elevation and speed charts and the route map. The trainer reads the same breakdown, so you can ask where on the route your heart rate climbed.

![A resort snowboard day listed run by run, with lift totals and heart rate per run](docs/screenshots/snow-runs.png)

Resort skiing and snowboarding days are listed run by run, with lift totals.

### Health

![Seven days of calories, sleep stages and sleep score side by side](docs/screenshots/health.png)

Compare seven days side by side, or switch to weekly and monthly averages: sleep and sleep stages, HRV, stress, Body Battery, resting heart rate, VO2 max, calories, steps and intensity minutes. Missing data is shown as missing, never as zero.

## Privacy

- **Stored on your computer:** your Garmin data, chats, plans and profile, in a database file at a location you choose. The app has no account, telemetry or server of its own.
- **What the delete actions erase.** **Clear chats and Profile** erases all chats, your Profile and the generated memory summary, and keeps Garmin data and preferences you added in Memory. **Delete imported Garmin data** erases that data and the generated memory summary, and keeps chats, Profile and added preferences.
- **Upgrade backups keep deleted data.** A database upgrade leaves a backup beside the database. It still holds chats and Garmin data you delete later, until you delete the files in its `backups` folder.
- **Sent to Garmin:** read-only requests to Garmin's Personal API with your key. The app never asks for your Garmin email, password or verification code.
- **Sent to the AI model:** your question plus bounded context: your profile, the conversation and the data the trainer looks up for it. With supported models, requested activity-panel images (including route maps) may also be sent. With a cloud provider this leaves your computer. Chat titles and memory use a model you select separately, even when chat uses local Ollama. Your Garmin key, the database file and raw activity files are never sent.
- **Sent to OpenTopoMap:** opening an activity with a route loads map tiles, so the map server sees which area you are viewing.
- **Sent to Mapbox, only if you save your own Mapbox token:** opening an enlarged route map loads Mapbox's map library, tiles and terrain under your token, so Mapbox sees the area you are viewing and your IP address, and collects usage data under its terms. Without a token nothing is sent to Mapbox.
- **Your API keys stay on your computer** in a settings file that only your user account can open. Like many developer tools' config files, it is not encrypted, so it is as safe as your user account and your backups. [Key storage](docs/garmin-auth.md#storage-and-privacy)
- **Memory across chats is off by default.** Deleting one chat keeps saved memory. See [Memory](docs/memory.md) for what clears it.
- **Local debug traces** can contain your chats and Garmin data. Do not share them.

Run the app only for yourself on your own computer. It has no sign-in, and other programs running as your user can reach it; never expose it over a network or tunnel.

## Status and limits

- **Early software.** Version 0.x, built by one developer.
- **Apple Silicon Macs and Windows 11 x64.** Every release includes both. The Windows installer is checked automatically on Windows 11 and Windows Server 2025 before release; Windows 10 and Windows on ARM are not supported. See [Windows limits](docs/windows.md).
- **Unsigned.** The downloads are not signed or notarized, so macOS and Windows SmartScreen may warn before the first start.
- **Garmin's Personal API is new.** It may change, keys can expire or be revoked, and its rate limits are not fully documented. [Garmin access risk](docs/garmin-risk.md)
- **Personal use only.** Garmin offers the Personal API to individuals for their own data. Hosting this app for other people or sharing a key is not supported.
- **Read-only.** The app does not send workouts, plans or settings to Garmin or to your watch.
- **Not medical advice.** Answers come from an AI model and can be wrong, even when they cite your data. [How the trainer is instructed](docs/coaching-instructions-and-sources.md)

Found a bug? Open an [issue](../../issues). Never paste keys, debug traces or database files into an issue or a screenshot.

## Build from source

On a Mac, install Git, Node 22 or later with npm, the Xcode Command Line Tools, Rust and Python 3.12 ([pinned versions](docs/validation.md#local-tool-setup)).

```bash
git clone https://github.com/eye1/ai-garmin-trainer.git
cd ai-garmin-trainer
npm ci
npm run desktop:build
open 'src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Outbeat.app'
```

On Windows, build on a Windows 11 x64 PC: see [Windows build](docs/windows.md#build-from-source-windows-x64-host).

The app is configured only in its Settings; `.env.example` documents variables for maintenance scripts, not for the app. [Desktop](docs/desktop.md) covers the build, private storage and recovery, and how to [use an existing database](docs/desktop.md#explicit-private-state-adoption).

`npm run validate` runs the quality checks, tests and build after the pinned tool setup. A passing build does not show that Garmin or a model provider works; [validation](docs/validation.md) explains what each check proves.

## Documentation

Read the guide that owns the area you are changing:

- [Architecture](docs/architecture.md), [design](docs/design-choices-and-boundaries.md), [component index](docs/component-responsibilities.md). Decisions that are not obvious from the code: [architecture decision records](docs/adr/README.md).
- [Settings](docs/settings.md), [desktop](docs/desktop.md), [runtime and models](docs/local-runtime.md), [ChatGPT](docs/chatgpt.md).
- [Sync and Health](docs/sync-and-health.md), [Garmin fields and backfill](docs/garmin-extra-data.md), [key handling](docs/garmin-auth.md).
- [Memory](docs/memory.md), [summary protocol](docs/cross-chat-summary.md), [conversation history](docs/conversation-history.md).
- [Training Plan](docs/training-plan.md), [KPIs](docs/weekly-kpis.md), [coaching and sources](docs/coaching-instructions-and-sources.md).
- [UI design and copy](docs/ui-design-and-copy.md).
- [Testing](docs/testing.md), [guardrails](docs/project-guardrails.md), [validation](docs/validation.md), [developer duties](docs/developer-process.md).
- [Smoke playbook](docs/dev-bridge.md), [smoke inputs](docs/smoke-inputs.md). Discover commands: `npm run smoke:help -- search <terms>`.
- [Release](docs/release.md), [release notes](release-notes/releases/), [note format](release-notes/README.md), [redistribution](docs/redistribution.md), [readiness and data lifecycle](docs/source-beta-readiness.md).

## License

Own code/assets: [Apache-2.0](LICENSE). Dependencies, names/logos/maps retain their terms; [license scope](docs/redistribution.md#first-party-license).

Garmin and Garmin Connect are trademarks of Garmin Ltd. or its subsidiaries. ChatGPT and OpenAI are trademarks of OpenAI. This project is not affiliated with, endorsed by or sponsored by either company.
