import { localFailureResponse } from "../local-failure";
import { NextResponse } from "next/server";
import { conversations } from "@/lib/chat/conversation-composition";
import type { StoredConversation } from "@/lib/chat/contracts";
import { catchUpCrossChatSummary } from "@/lib/memory/summary-composition";
import { noteLocalFailure } from "@/lib/diagnostics/local-failure";

function conversationSummary(item: StoredConversation) {
  return {
    id: item.id,
    title: item.title,
    ...(item.titlePending === undefined
      ? {}
      : { titlePending: item.titlePending }),
    ...(item.titleExcerpt === undefined
      ? {}
      : { titleExcerpt: item.titleExcerpt }),
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get("limit") ?? 40);
    return NextResponse.json({
      conversations: conversations
        .listConversations(limit)
        .map(conversationSummary),
    });
  } catch (error) {
    return localFailureResponse("List conversations", error, 500);
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      id?: string;
      title?: string;
    };
    await catchUpCrossChatSummary().catch((error: unknown) =>
      noteLocalFailure("Catch up memory before creating a conversation", error),
    );
    const conversation = conversations.createConversation(body);
    return NextResponse.json({
      conversation: conversationSummary(conversation),
      memoryNotice:
        "Memory catch-up was bounded to 8 seconds. This chat keeps only its available snapshot (or none); inspect Memory for pending/as-of/use and explicitly Refresh to adopt later work.",
    });
  } catch (error) {
    return localFailureResponse("Create conversation", error, 400);
  }
}
