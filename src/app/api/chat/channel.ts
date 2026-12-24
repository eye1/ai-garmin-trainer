import { noteLocalFailure } from "@/lib/diagnostics/local-failure";
import type { PreparedChatTurn } from "@/lib/chat/turn";
import { deliverChatEvents } from "./delivery";

type OwnedTurn = { stop: (notify: boolean) => void };
type Channel = {
  turns: Map<string, OwnedTurn>;
  started: Set<string>;
  send: (frame: object) => void;
};

const channels = new Map<string, Channel>();
const headers = {
  "content-type": "application/x-ndjson; charset=utf-8",
  "cache-control": "no-store, no-transform",
};

export function openChatChannel(signal: AbortSignal): Response {
  const channelId = crypto.randomUUID();
  const turns = new Map<string, OwnedTurn>();
  const encoder = new TextEncoder();
  let disconnect: ((closeStream: boolean) => void) | undefined;
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        let closed = false;
        function send(frame: object) {
          if (closed) return;
          if ((controller.desiredSize ?? 0) <= 0) {
            disconnect?.(true);
            return;
          }
          controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`));
        }
        const heartbeat = setInterval(() => send({ type: "heartbeat" }), 5000);
        const onAbort = () => disconnect?.(true);
        disconnect = (closeStream) => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          signal.removeEventListener("abort", onAbort);
          channels.delete(channelId);
          for (const turn of turns.values()) turn.stop(false);
          if (closeStream) controller.close();
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        channels.set(channelId, { turns, send, started: new Set() });
        send({ type: "ready", channelId });
      },
      cancel() {
        disconnect?.(false);
      },
    },
    { highWaterMark: 1024 * 1024, size: (chunk) => chunk.byteLength },
  );
  return new Response(stream, { headers });
}

export function startChannelTurn(
  channelId: string,
  turnId: string,
  prepare: () => PreparedChatTurn,
  debugTraceEnabled: boolean,
): PreparedChatTurn | undefined {
  const channel = channels.get(channelId);
  if (!channel || channel.started.has(turnId)) return;
  const turn = prepare();
  channel.started.add(turnId);
  const { conversationId } = turn;
  const controller = new AbortController();
  const current = turn.assertCurrent;
  turn.assertCurrent = () => {
    controller.signal.throwIfAborted();
    current?.();
  };
  const owned: OwnedTurn = {
    stop(notify) {
      channel.turns.delete(turnId);
      controller.abort();
      try {
        turn.abandon?.();
      } catch (error) {
        noteLocalFailure("Release interrupted chat admission", error);
      }
      if (notify)
        channel.send({
          type: "turn",
          conversationId,
          turnId,
          event: {
            type: "error",
            code: "aborted",
            retryable: true,
            message:
              "Response cancelled. Check any already saved changes before retrying.",
          },
        });
    },
  };
  channel.turns.set(turnId, owned);
  deliverChatEvents(
    turn,
    debugTraceEnabled,
    controller.signal,
    (event) => {
      if (channel.turns.get(turnId) !== owned) return;
      if (event.type === "done" || event.type === "error")
        channel.turns.delete(turnId);
      channel.send({ type: "turn", conversationId, turnId, event });
    },
    controller.signal,
  ).catch((error: unknown) => {
    noteLocalFailure("Settle shared chat delivery", error);
    if (channel.turns.get(turnId) === owned) owned.stop(true);
  });
  return turn;
}

export function cancelChannelTurn(channelId: string, turnId: string): void {
  channels.get(channelId)?.turns.get(turnId)?.stop(true);
}
