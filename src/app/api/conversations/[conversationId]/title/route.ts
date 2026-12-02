import { NextResponse } from "next/server";
import { localFailureResponse } from "../../../local-failure";
import { safeConversationId } from "@/lib/chat/conversation-policy";
import { generateConversationTitleNow } from "@/lib/chat/composition";

type RouteContext = {
  params: Promise<{ conversationId: string }> | { conversationId: string };
};

export async function POST(_request: Request, context: RouteContext) {
  try {
    const { conversationId } = await context.params;
    const result = await generateConversationTitleNow(
      safeConversationId(conversationId),
    );
    if (result.status === "generated")
      return NextResponse.json({ title: result.title });
    return NextResponse.json(
      {
        error:
          result.status === "busy"
            ? "A title is already being generated."
            : result.status === "ineligible"
              ? "This chat already has a title."
              : "Title unavailable right now. The current title was kept.",
        reason: result.status,
      },
      { status: result.status === "unavailable" ? 503 : 409 },
    );
  } catch (error) {
    return localFailureResponse("Generate conversation title", error, 500);
  }
}
