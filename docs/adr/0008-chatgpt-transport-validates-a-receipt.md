# 0008 — The ChatGPT transport validates a receipt against the locked SDK

## Context

The subscription backend streams Responses events. The locked AI SDK has its own schema and silently drops or defaults what it cannot parse, and fetch in Node injects browser headers. Success cannot be inferred from HTTP 200, a first delta or end of stream.

## Decision

- Success requires a completed terminal event, a closed SSE shape and an exact receipt match with what the SDK emitted. Absent metadata never proves a non-stream body; JSON, EOF or SSE-looking prefixes are never accepted.
- Completed output items, collected in `output_index` order, are the receipt when the terminal event omits `output`.
- Only message and call items are restricted. Valid ignored and future event kinds are not drops. A typed upstream failure after the synchronous SDK handler is fallback output, not a handler exception, and this is never inferred for an unknown SDK throw.
- Where the SDK requires fields the protocol makes optional, the decoder supplies its own placeholders, and every usage field is replaced by actual observed presence before accounting. Raw presence is the authority for usage. Raw usage objects are never persisted.
- Cancellation may settle without an error event and is never accepted as completion. The native browser-header denial stays, because this private wire is not browser traffic.
- Several calls in one response are planning output only. The app executes them serially.
- Providers whose raw usage differs from the OpenAI shapes use SDK-normalized counts.

## Consequences

- An SDK upgrade must re-prove each branch against the receipt.
- Diagnostics carry closed structural facts only: no text, arguments, IDs or hashes.
