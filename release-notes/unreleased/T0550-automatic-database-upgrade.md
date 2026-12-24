---
task: T0550
pr: pending
category: Changed
release_note_required: true
---

- Outbeat now upgrades your database by itself. On the first start of a new version it backs the database up, checks the backup and upgrades it, then tells you where the backup is. You run no commands.
  - Works for data from version 0.1.1 or newer. Older app versions can't open upgraded data; to go back, use the older app with the backup.
  - Backups stay until you delete them, and still hold chats and Garmin data you delete later.
