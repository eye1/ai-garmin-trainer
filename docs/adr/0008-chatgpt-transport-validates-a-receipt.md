# 0008 — The ChatGPT transport validates a receipt against the locked SDK

## Context

The subscription backend streams Responses events. The locked AI SDK requires some fields the protocol makes optional, such as a function call item id and usage totals, and it silently drops what it cannot parse. Fetch in Node injects browser headers. Success cannot be inferred from HTTP 200, a first delta or end of stream.

## Decision

- One decoder. The transport validates each SSE event against its closed shapes and emits the SDK stream parts from those validated events. The SDK still builds the request; its response parser never determines text, tool calls, finish or usage.
- Success requires a completed terminal event, a closed SSE shape and a terminal output that agrees with the streamed text and calls. Absent metadata never proves a non-stream body; JSON, EOF or SSE-looking prefixes are never accepted.
- Completed output items, collected in `output_index` order, are the terminal output when the terminal event omits `output` or leaves it empty.
- Optional protocol fields are honoured, never invented: a call without an item id is identified by its call_id, and absent usage is reported as absent, never as 0.
- Events are never rewritten or re-serialized with placeholder values.
- Only message and call items are restricted. Valid ignored and future event kinds are ignored.
- Cancellation may settle without an error event and is never accepted as completion. The native browser-header denial stays, because this private wire is not browser traffic.
- Several calls in one response are planning output only. The app executes them serially.
- Providers whose raw usage differs from the OpenAI shapes use SDK-normalized counts.

## Consequences

- The receipt comparison and dropped-event counting are retired. New failures carry no receipt or dropped field; earlier stored diagnostics remain readable.
- An SDK upgrade no longer changes the transport's decoding; the decoder's own tests protect the stream-part contract.
- Diagnostics carry closed structural facts only: no text, arguments, IDs or hashes.
