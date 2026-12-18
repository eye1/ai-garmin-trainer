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

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      conversationId?: string;
      message?: string;
      stream?: boolean;
      timeZone?: string;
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
    const turn = prepareChatTurn(conversationId, latestMessage, body.timeZone);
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
    if (body.stream === true) {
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
