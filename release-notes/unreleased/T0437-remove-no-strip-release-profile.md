---
task: T0437
pr: pending
category: Internal
release_note_required: false
reason: Release build profile change only; the app's behavior and its operator-visible output are unchanged.
---

- Removes the no-strip release profile workaround; release builds use Cargo's default stripping.
