# Architecture decision records

Each file records one decision as Context, Decision and Consequences. A rule that a guide already owns lives in that guide, not here.

| ADR                                                       | Decision                                                         |
| --------------------------------------------------------- | ---------------------------------------------------------------- |
| [0001](0001-process-owned-cells-across-bundles.md)        | Process-owned cells shared across the launcher and Next bundles  |
| [0002](0002-source-clock-text-and-split-heart-rate.md)    | Source clock text is never read in the host time zone            |
| [0003](0003-weigh-in-decides-current-weight.md)           | A weigh-in decides current weight                                |
| [0004](0004-ordinary-deletion-keeps-published-memory.md)  | Ordinary deletion keeps published generated memory               |
| [0005](0005-canonical-local-path-spellings.md)            | Canonical local path spellings                                   |
| [0006](0006-app-icons-from-full-bleed-master.md)          | App icons render from one full-bleed master                      |
| [0007](0007-installer-runs-from-one-function.md)          | The installer runs from one function called on its last line     |
| [0008](0008-chatgpt-transport-validates-a-receipt.md)     | The ChatGPT transport validates a receipt against the locked SDK |
| [0009](0009-release-packaging-and-publication.md)         | Release packaging and publication constraints                    |
| [0010](0010-private-state-ownership-and-process-trees.md) | Private state, ownership and process-tree rules                  |
| [0011](0011-additional-garmin-evidence.md)                | Additional Garmin evidence: storage and interpretation           |
| [0012](0012-historical-sync-scope-and-finality.md)        | Historical sync scope, finality and coverage                     |

Add a record with the next number and a short slug, then list it here. Do not put task IDs in a record's rule text.
