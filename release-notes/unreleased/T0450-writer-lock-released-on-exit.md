---
task: T0450
pr: pending
category: Fixed
release_note_required: true
---

- Outbeat starts normally after it was cut off without quitting (a crash, a forced restart, or a sleeping or powered-off PC), instead of refusing with "Database writer admission refused".
  - A leftover `trainer.sqlite.trainer-writer` file from an earlier version is ignored and can be deleted.
