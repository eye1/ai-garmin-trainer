import { localFailureResponse } from "../../local-failure";
import { NextResponse } from "next/server";
import { conversations } from "@/lib/chat/conversation-composition";
import { safeConversationId } from "@/lib/chat/conversation-policy";
import type {
  StoredChatMessage,
  StoredConversation,
} from "@/lib/chat/contracts";

const DEFAULT_PAGE_LIMIT = 30;

type RouteContext = {
  params: Promise<{ conversationId: string }> | { conversationId: string };
};

async function paramsFrom(context: RouteContext) {
  return await context.params;
}

function apiMessage(message: StoredChatMessage, includeDebugTrace = false) {
  const grounding = includeDebugTrace
    ? message.grounding
    : message.grounding?.debugTrace
      ? (() => {
          const visibleGrounding = { ...message.grounding! };
          delete visibleGrounding.debugTrace;
          return Object.keys(visibleGrounding).length ? visibleGrounding : null;
        })()
      : message.grounding;
  return {
    id: message.id,
    conversationId: message.conversationId,
    role: message.role,
    content: message.content,
    grounding,
    createdAt: message.createdAt.toISOString(),
  };
}

function conversationSummary(item: StoredConversation) {
  return {
    id: item.id,
    title: item.title,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const { conversationId: rawConversationId } = await paramsFrom(context);
    const conversationId = safeConversationId(rawConversationId);
    const url = new URL(request.url);
    const loaded = conversations.loadConversationPage({
      conversationId,
      cursor: url.searchParams.get("cursor"),
      limit: Number(url.searchParams.get("limit") ?? DEFAULT_PAGE_LIMIT),
    });
    if (!loaded) {
      return NextResponse.json(
        { error: "Conversation not found" },
        { status: 404 },
      );
    }
    const { conversation, page, debugTraceEnabled } = loaded;
    return NextResponse.json({
      conversation: conversationSummary(conversation),
      conversationId,
      messages: page.messages.map((message) =>
        apiMessage(message, debugTraceEnabled),
      ),
      nextCursor: page.nextCursor,
      llmDebugTracesEnabled: debugTraceEnabled,
    });
  } catch (error) {
    return localFailureResponse("Read conversation", error, 500);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { conversationId: rawConversationId } = await paramsFrom(context);
    const conversationId = safeConversationId(rawConversationId);
    const body = (await request.json().catch(() => null)) as {
      title?: unknown;
    } | null;
    if (typeof body?.title !== "string") {
      return NextResponse.json(
        { error: "Conversation title must be a string" },
        { status: 400 },
      );
    }
    const conversation = conversations.renameConversation(
      conversationId,
      body.title,
    );
    if (!conversation) {
      return NextResponse.json(
        { error: "Conversation not found" },
        { status: 404 },
      );
    }
    return NextResponse.json({
      conversation: conversationSummary(conversation),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : undefined;
    if (
      message === "Conversation title cannot be empty" ||
      message ===
        "Conversation id must be a local opaque id with letters, numbers, dashes, underscores, dots, or colons only"
    )
      return NextResponse.json({ error: message }, { status: 400 });
    return localFailureResponse(
      "Rename conversation",
      error,
      500,
      "Check the saved title before retrying.",
    );
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { conversationId: rawConversationId } = await paramsFrom(context);
    const conversationId = safeConversationId(rawConversationId);
    const result = conversations.deleteConversation(conversationId);
    return NextResponse.json({
      ...result,
      conversations: result.conversations.map(conversationSummary),
    });
  } catch (error) {
    return localFailureResponse("Delete conversation", error, 500);
  }
}
