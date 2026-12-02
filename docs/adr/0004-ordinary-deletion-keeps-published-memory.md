# 0004 — Ordinary deletion keeps published generated memory

## Context

Generated memory and preferences are derived from chat history. Deleting a conversation invalidates the freshness of its sources, but revoking everything derived from it would erase memory the user still relies on.

## Decision

Ordinary chat or source deletion advances history and source freshness (`privacy_generation`) but does not revoke authority to use already published generated memory or preferences. The classification is row-local and never erases published text. A genuine source edit does revoke that authority. The conversation's own derived cleanup is scoped by a deletion marker that exists only inside the deleting transaction and is cleared by `endConversationDeletion`. A late candidate computed from deleted sources is refused while the prior publication stays.

## Consequences

- Deleting a chat never silently empties memory.
- A summary generated from now-deleted sources cannot be published afterwards.
- Any further deletion exception needs its own decision record.
