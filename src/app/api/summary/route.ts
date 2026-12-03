import { NextResponse } from "next/server";
import { importSummary } from "@/lib/local-data/composition";
import {
  isGarminSyncRunning,
  syncSummaryWithAutoSync,
} from "@/lib/garmin/composition";

import { localFailureResponse } from "../local-failure";

export async function GET() {
  try {
    return NextResponse.json({
      ...importSummary(),
      ...syncSummaryWithAutoSync(),
      syncActive: isGarminSyncRunning(),
    });
  } catch (error) {
    return localFailureResponse("Read saved Garmin import summary", error, 500);
  }
}
