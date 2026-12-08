import { localFailureResponse } from "../local-failure";
import { NextResponse } from "next/server";
import { listActivitiesForDashboard } from "@/lib/local-data/composition";

function activityLabel(activity: {
  name: string | null;
  sport: string;
  startedAt: Date;
}) {
  const date = activity.startedAt.toISOString().slice(0, 10);
  return activity.name?.trim() || `${activity.sport} on ${date}`;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const page = listActivitiesForDashboard({
      query: url.searchParams.get("q"),
      limit: Number(url.searchParams.get("limit") ?? 100),
      offset: Number(url.searchParams.get("offset") ?? 0),
    });
    return NextResponse.json({
      activities: page.activities.map((activity) => ({
        garminId: activity.garminId,
        name: activity.name,
        label: activityLabel(activity),
        sport: activity.sport,
        date: activity.startedAt.toISOString().slice(0, 10),
        startedAt: activity.startedAt.toISOString(),
        durationSec: activity.durationSec,
        calories: activity.calories,
        distanceMeters: activity.distanceMeters,
        snowRunDistanceMeters: activity.snowRunDistanceMeters,
        elevationGainMeters: activity.elevationGainMeters,
        avgHeartRate: activity.avgHeartRate,
        detailStatus: activity.detailStatus,
      })),
      nextOffset: page.nextOffset,
      totalApprox: page.totalApprox,
      limit: page.limit,
      offset: page.offset,
    });
  } catch (error) {
    return localFailureResponse("Search saved activities", error, 500);
  }
}
