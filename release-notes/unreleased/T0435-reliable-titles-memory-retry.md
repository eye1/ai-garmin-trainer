---
task: T0435
pr: pending
category: Fixed
release_note_required: true
---

- Chat titles are now generated reliably on ChatGPT plan and reasoning models, and a chat that kept its first-message text offers a visible **Generate title** button.
  - Memory retries a temporary provider failure up to three times before pausing; a paused memory now shows a notice in the chat and a dot on Memory.
  - Title and memory provider failures leave a small private record you can find from Settings → Diagnostics.
