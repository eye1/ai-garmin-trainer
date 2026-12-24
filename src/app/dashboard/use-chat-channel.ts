import { useEffect, useRef } from "react";
import { acceptFailure } from "@/lib/diagnostics/accepted-failure";
import type { ChatStreamEvent } from "./contracts";
import { readJsonResponse } from "./transport";

type ChannelFrame =
  | { type: "ready"; channelId: string }
  | { type: "heartbeat" }
  | {
      type: "turn";
      conversationId: string;
      turnId: string;
      event: ChatStreamEvent;
    };

type Listener = {
  conversationId: string;
  event: (event: ChatStreamEvent) => void;
  disconnected: () => void;
};

const channelLost =
  "The local chat connection ended. Check saved messages and plan changes before retrying.";

function openChannel(onClose: () => void) {
  const controller = new AbortController();
  const listeners = new Map<string, Listener>();
  let resolve!: (id: string) => void;
  let reject!: (error: Error) => void;
  const channelId = new Promise<string>((ready, failed) => {
    resolve = ready;
    reject = failed;
  });
  let timeout: ReturnType<typeof setTimeout>;
  let identity: string | undefined;
  function disconnect() {
    if (controller.signal.aborted) return;
    clearTimeout(timeout);
    controller.abort();
    reject(new Error(channelLost));
    onClose();
    for (const listener of listeners.values()) listener.disconnected();
    listeners.clear();
  }
  function resetTimeout() {
    clearTimeout(timeout);
    timeout = setTimeout(disconnect, 20000);
  }
  function receive(frame: ChannelFrame) {
    resetTimeout();
    if (frame.type === "ready" && !identity && frame.channelId) {
      identity = frame.channelId;
      resolve(identity);
    } else if (frame.type === "turn") {
      const listener = listeners.get(frame.turnId);
      if (listener?.conversationId !== frame.conversationId || !identity)
        return;
      if (
        (frame.event.type === "start" || frame.event.type === "done") &&
        frame.event.conversationId !== frame.conversationId
      )
        return;
      if (frame.event.type === "done" || frame.event.type === "error")
        listeners.delete(frame.turnId);
      listener.event(frame.event);
    }
  }
  async function read() {
    const response = await fetch("/api/chat", { signal: controller.signal });
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get("content-type")?.includes("application/x-ndjson")
    )
      throw new Error(channelLost);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines)
          if (line.trim() && !controller.signal.aborted)
            receive(JSON.parse(line) as ChannelFrame);
      }
    } finally {
      reader.releaseLock();
    }
  }
  resetTimeout();
  read()
    .catch((error: unknown) => {
      if (!controller.signal.aborted)
        acceptFailure("caller-receives-failure", error);
    })
    .finally(disconnect)
    .catch((error: unknown) => acceptFailure("caller-receives-failure", error));
  return { channelId, controller, listeners, disconnect };
}

export function useChatChannel() {
  const current = useRef<ReturnType<typeof openChannel> | null>(null);
  useEffect(
    () => () => {
      current.current?.listeners.clear();
      current.current?.disconnect();
    },
    [],
  );

  function start(turnId: string, message: string, listener: Listener) {
    const channel = (current.current ??= openChannel(() => {
      current.current = null;
    }));
    channel.listeners.set(turnId, listener);
    const started = (async () => {
      const channelId = await channel.channelId;
      let response: Response;
      try {
        response = await fetch("/api/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            channelId,
            turnId,
            conversationId: listener.conversationId,
            message,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
          signal: channel.controller.signal,
        });
      } catch (error) {
        channel.disconnect();
        throw error;
      }
      if (response.status !== 202) {
        channel.listeners.delete(turnId);
        if (!response.ok) await readJsonResponse(response);
        throw new Error("The local chat did not acknowledge the request.");
      }
      return {
        channelId,
        titlePending: response.headers.get("x-chat-title-pending") === "true",
      };
    })();
    return {
      started,
      async cancel() {
        const { channelId } = await started;
        if (!channel.listeners.has(turnId)) return;
        const response = await fetch("/api/chat", {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ channelId, turnId }),
          signal: channel.controller.signal,
        });
        if (!response.ok) await readJsonResponse(response);
      },
    };
  }
  return { start };
}

export function chatChannelFailure() {
  return channelLost;
}
