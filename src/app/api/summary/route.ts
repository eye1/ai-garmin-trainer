import { NextResponse } from "next/server";
import { importSummary } from "@/lib/local-data/composition";
import { isGarminSyncRunning, syncSummary } from "@/lib/garmin/composition";

import { localFailureResponse } from "../local-failure";

export async function GET() {
  try {
    return NextResponse.json({
      ...importSummary(),
      ...syncSummary(),
      syncActive: isGarminSyncRunning(),
    });
  } catch (error) {
    return localFailureResponse("Read saved Garmin import summary", error, 500);
  }
}
