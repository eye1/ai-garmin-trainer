import { NextResponse } from "next/server";
import { analyzeActivityTerrain } from "@/lib/local-data/composition";
import { localFailureResponse } from "../../../local-failure";

export async function GET(
  _request: Request,
  context: { params: Promise<{ garminId: string }> },
) {
  try {
    const { garminId } = await context.params;
    const analysis = analyzeActivityTerrain(garminId.trim());
    if (analysis.reason === "invalid_activity_id") {
      return NextResponse.json({ error: "Invalid Garmin ID" }, { status: 400 });
    }
    if (analysis.reason === "unknown_activity") {
      return NextResponse.json(
        { error: "No imported activity with that Garmin ID" },
        { status: 404 },
      );
    }
    return NextResponse.json(analysis);
  } catch (error) {
    return localFailureResponse("Read activity terrain", error, 500);
  }
}
