import { NextResponse } from "next/server";
import { deleteLocalData } from "@/lib/local-data/composition";

import { localFailureResponse } from "../local-failure";

export async function POST(request: Request) {
  let scope: "chat-profile" | "garmin-all";
  try {
    ({ scope } = await request.json());
  } catch (error) {
    return localFailureResponse("Read local deletion request", error, 400);
  }
  try {
    const result = deleteLocalData(scope);
    if (result) return NextResponse.json(result);
    return NextResponse.json(
      { error: "unknown deletion scope" },
      { status: 400 },
    );
  } catch (error) {
    return localFailureResponse(
      "Delete selected local data",
      error,
      500,
      "Reload saved state before retrying.",
    );
  }
}
