---
task: T0561
pr: pending
category: Fixed
release_note_required: true
---

- Activities near midnight now show the day they happened where you recorded them, and chat and the Health view use your computer's local date as today.
  - The database upgrade sets the days of existing activities from your computer's current time zone, so one recorded while travelling can stay a day off until Outbeat reads it from Garmin again.
