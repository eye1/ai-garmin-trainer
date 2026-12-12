import { localFailureResponse } from "../../../local-failure";
import { NextResponse } from "next/server";
import {
  activitySupplement,
  getActivityDashboardDetail,
} from "@/lib/local-data/composition";
import {
  dashboardActivity,
  dashboardLap,
  dashboardSupplement,
} from "@/lib/local-data/dashboard-projection";
import { mapboxAccess } from "@/lib/map-access/composition";

type RouteContext = {
  params: Promise<{ garminId: string }> | { garminId: string };
};

async function paramsFrom(context: RouteContext) {
  return await context.params;
}

export async function GET(_request: Request, context: RouteContext) {
  try {
    const { garminId: rawGarminId } = await paramsFrom(context);
    const garminId = String(rawGarminId ?? "").trim();
    if (!garminId) {
      return NextResponse.json(
        { error: "garminId is required" },
        { status: 400 },
      );
    }
    const dashboard = getActivityDashboardDetail(garminId);
    if (!dashboard) {
      return NextResponse.json(
        { error: `No imported activity with Garmin ID ${garminId}` },
        { status: 404 },
      );
    }
    return NextResponse.json({
      activity: dashboardActivity(dashboard.activity),
      terrainSections: dashboard.terrainSections,
      detail: dashboard.detail,
      charts: dashboard.charts,
      route: dashboard.route,
      heartRateZones: dashboard.heartRateZones,
      laps: dashboard.laps.map(dashboardLap),
      supplement: dashboardSupplement(activitySupplement(garminId)),
      mapbox: mapboxAccess(),
    });
  } catch (error) {
    return localFailureResponse("Read activity dashboard", error, 500);
  }
}
