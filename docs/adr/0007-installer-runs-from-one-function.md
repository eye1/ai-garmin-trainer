# 0007 — The installer runs from one function called on its last line

## Context

`install.sh` is fetched with `curl | bash`. A download that is interrupted mid-script would otherwise execute a truncated prefix.

## Decision

All work lives in `main`, which is called on the last line, so a partial download cannot execute half of the script. The installer checks a single process name, because the executable kept its name when the app was renamed. It also removes the earlier bundle names, which share the current app's data and identifier.

## Consequences

- New installer logic goes inside `main` or a function it calls.
- Retiring a former bundle name from the list is a user-visible decision.
