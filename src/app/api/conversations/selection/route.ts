import { NextResponse } from "next/server";
import { conversations } from "@/lib/chat/conversation-composition";
import { localFailureResponse } from "../../local-failure";

export function GET() {
  try {
    return NextResponse.json(conversations.resolveSelection());
  } catch (error) {
    return localFailureResponse("Read conversation selection", error, 500);
  }
}

export async function PUT(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    !("conversationId" in body)
  ) {
    return NextResponse.json(
      { error: "Expected only conversationId" },
      { status: 400 },
    );
  }
  try {
    const selected = conversations.selectConversation(body.conversationId);
    return selected
      ? NextResponse.json(selected)
      : NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  } catch (error) {
    const invalid =
      error instanceof Error && error.message.startsWith("Conversation id");
    if (invalid)
      return NextResponse.json(
        { error: "Invalid conversation id" },
        { status: 400 },
      );
    return localFailureResponse(
      "Save conversation selection",
      error,
      500,
      "Reload the selection before retrying.",
    );
  }
}
