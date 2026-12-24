import { noteLocalFailure } from "@/lib/diagnostics/local-failure";
import { validTimeZone } from "@/lib/weekly/calendar";
import { after, NextResponse } from "next/server";
import {
  prepareChatTurn,
  completeConversationTitle,
} from "@/lib/chat/composition";
import { conversations } from "@/lib/chat/conversation-composition";
import { safeConversationId } from "@/lib/chat/conversation-policy";
import {
  jsonResponse,
  safeChatFailureMessage,
  streamingResponse,
} from "./delivery";

import {
  cancelChannelTurn,
  openChatChannel,
  startChannelTurn,
} from "./channel";

function isChannelIdentity(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value)
  );
}

export function GET(request: Request) {
  return openChatChannel(request.signal);
}

export async function DELETE(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  if (
    !body ||
    typeof body !== "object" ||
    !("channelId" in body) ||
    !("turnId" in body) ||
    !isChannelIdentity(body.channelId) ||
    !isChannelIdentity(body.turnId)
  )
    return NextResponse.json({ error: "Invalid chat turn" }, { status: 400 });
  cancelChannelTurn(body.channelId, body.turnId);
  return new Response(null, { status: 204 });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      conversationId?: string;
      message?: string;
      stream?: boolean;
      timeZone?: string;
      channelId?: unknown;
      turnId?: unknown;
    };
    const conversationId = safeConversationId(body.conversationId);
    const debugTraceEnabled = conversations.isDebugTraceEnabled();
    const latestMessage =
      typeof body.message === "string" ? body.message.trim() : "";
    if (!latestMessage) {
      return NextResponse.json(
        { error: "Message is required" },
        { status: 400 },
      );
    }

    if (body.timeZone !== undefined && !validTimeZone(body.timeZone))
      return NextResponse.json({ error: "Invalid timezone" }, { status: 400 });
    const shared = body.channelId !== undefined || body.turnId !== undefined;
    const prepare = () =>
      prepareChatTurn(conversationId, latestMessage, body.timeZone);
    let turn;
    if (shared) {
      if (!isChannelIdentity(body.channelId) || !isChannelIdentity(body.turnId))
        return NextResponse.json(
          { error: "Invalid chat turn" },
          { status: 400 },
        );
      turn = startChannelTurn(
        body.channelId,
        body.turnId,
        prepare,
        debugTraceEnabled,
      );
      if (!turn)
        return NextResponse.json(
          {
            error:
              "The chat connection ended or that turn was already submitted. Check the conversation before retrying.",
          },
          { status: 409 },
        );
    } else {
      turn = prepare();
    }
    if (turn.titleAdmitted)
      after(async () => {
        try {
          await completeConversationTitle(turn);
        } catch (error) {
          noteLocalFailure(
            "Complete background chat title; excerpt retained",
            error,
          );
        }
      });
    let response: Response;
    if (shared) {
      response = new Response(null, { status: 202 });
    } else if (body.stream === true) {
      response = streamingResponse({
        ...turn,
        requestSignal: request.signal,
        debugTraceEnabled,
      });
    } else {
      response = await jsonResponse(turn, debugTraceEnabled, request.signal);
    }
    if (turn.titleAdmitted)
      response.headers.set("x-chat-title-pending", "true");
    return response;
  } catch (error) {
    return NextResponse.json(
      { error: safeChatFailureMessage(error) },
      {
        status:
          error instanceof Error && error.message === "conversation_text_limit"
            ? 400
            : error instanceof Error &&
                error.message === "conversation_busy_retry_after_current_turn"
              ? 409
              : 500,
      },
    );
  }
}
