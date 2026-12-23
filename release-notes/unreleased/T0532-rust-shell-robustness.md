---
task: T0532
pr: pending
category: Fixed
release_note_required: true
---

- Closing Settings no longer loses a ChatGPT sign-in while it is being refreshed.
  - Also fixed: an unexpected sign-in reply no longer blocks ChatGPT until restart, and a window move no longer makes a settings save refuse.
  - A private copy of keys left by an interrupted save is now removed by the next save in the same folder.
