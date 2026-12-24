export function controlledNdjson() {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const response = Promise.resolve(
    new Response(
      new ReadableStream<Uint8Array>({
        start(nextController) {
          controller = nextController;
        },
      }),
      { headers: { "content-type": "application/x-ndjson" } },
    ),
  );
  return {
    response,
    push(event: unknown) {
      controller?.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
    },
    pushRaw(chunk: string) {
      controller?.enqueue(encoder.encode(chunk));
    },
    close() {
      controller?.close();
      controller = null;
    },
  };
}

export function withChatChannel(
  fetchFixture: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>,
) {
  const channelId = "authored-channel";
  let stream = controlledNdjson();
  const active = new Map<string, (event: Record<string, unknown>) => void>();
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== "/api/chat") return fetchFixture(input, init);
    if (init?.method === "DELETE") {
      const { turnId } = JSON.parse(String(init.body));
      active.get(turnId)?.({
        type: "error",
        code: "aborted",
        message: "Cancelled",
        retryable: true,
      });
      return new Response(null, { status: 204 });
    }
    if (init?.method !== "POST") {
      stream = controlledNdjson();
      const ownedStream = stream;
      init?.signal?.addEventListener("abort", () => ownedStream.close(), {
        once: true,
      });
      stream.push({ type: "ready", channelId });
      return stream.response;
    }
    const { conversationId, turnId } = JSON.parse(String(init.body));
    const ownedStream = stream;
    let terminal = false;
    const emit = (event: Record<string, unknown>) => {
      if (init.signal?.aborted || terminal) return;
      terminal = event.type === "done" || event.type === "error";
      if (terminal) active.delete(turnId);
      ownedStream.push({
        type: "turn",
        conversationId,
        turnId,
        event: { conversationId, ...event },
      });
    };
    active.set(turnId, emit);
    const response = await fetchFixture(input, init);
    if (!response.ok) return response;
    if (response.headers.get("content-type")?.includes("application/json")) {
      const { messages } = await response.json();
      for (const message of messages ?? []) {
        if (message.role === "assistant")
          emit({ type: "done", assistantMessage: message });
        else emit({ type: "start", userMessage: message });
      }
      if (!terminal)
        emit({
          type: "error",
          code: "fixture_ended",
          message: "End of test turn",
          retryable: true,
        });
    } else if (response.body) {
      const decoder = new TextDecoder();
      let buffer = "";
      response.body
        .pipeTo(
          new WritableStream<Uint8Array>({
            write(value) {
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split("\n");
              buffer = lines.pop() ?? "";
              for (const line of lines) if (line) emit(JSON.parse(line));
            },
            close() {
              if (buffer.trim()) emit(JSON.parse(buffer));
              if (!terminal && !init.signal?.aborted) {
                ownedStream.close();
              }
            },
          }),
        )
        .catch((error: unknown) =>
          emit({
            type: "error",
            code: "fixture_failed",
            message: String(error),
          }),
        );
    }
    return new Response(null, { status: 202, headers: response.headers });
  };
}
