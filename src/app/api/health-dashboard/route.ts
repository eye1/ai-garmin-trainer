import { NextResponse } from "next/server";
import { localFailureResponse } from "../local-failure";
import { healthDashboard } from "@/lib/local-data/composition";
export { HEALTH_DASHBOARD_DAY_LIMIT } from "@/lib/local-data/application";

/**
 * Bounded read-only daily-health dashboard payload.
 *
 * Rows are returned newest-first from the existing normalized `daily_health`
 * table. The window is intentionally bounded: enough days for day browsing
 * and weekly/monthly rollup context, without unbounded dumps.
 */
export async function GET() {
  try {
    return NextResponse.json(healthDashboard());
  } catch (error) {
    return localFailureResponse("Read saved Health dashboard", error, 500);
  }
}
