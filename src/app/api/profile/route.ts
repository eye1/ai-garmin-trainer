import { NextResponse } from "next/server";
import { trainerProfile } from "@/lib/profile/composition";
import type { TrainerProfile } from "@/lib/profile/contracts";

import { localFailureResponse } from "../local-failure";

export async function GET() {
  try {
    return NextResponse.json(trainerProfile.read());
  } catch (error) {
    return localFailureResponse("Read local Profile", error, 500);
  }
}

export async function POST(request: Request) {
  let body: Partial<TrainerProfile>;
  try {
    body = await request.json();
  } catch (error) {
    return localFailureResponse("Read Profile save request", error, 400);
  }
  try {
    return NextResponse.json({ ok: true, profile: trainerProfile.save(body) });
  } catch (error) {
    return localFailureResponse(
      "Save local Profile",
      error,
      500,
      "Reload saved state before retrying.",
    );
  }
}
