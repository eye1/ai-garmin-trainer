import { NextResponse } from "next/server";
import {
  normalizeTerrainTuning,
  TERRAIN_TUNING_DEFAULTS,
  TERRAIN_TUNING_RANGES,
} from "@/lib/analytics/terrain-tuning";
import {
  readTerrainTuning,
  writeTerrainTuning,
} from "@/lib/local-data/composition";
import { localFailureResponse } from "../local-failure";

export function GET() {
  return NextResponse.json({
    current: readTerrainTuning(),
    defaults: TERRAIN_TUNING_DEFAULTS,
    ranges: TERRAIN_TUNING_RANGES,
  });
}

export async function PUT(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch (error) {
    return localFailureResponse("Read terrain tuning request", error, 400);
  }
  const reset =
    body !== null &&
    typeof body === "object" &&
    Object.keys(body).length === 1 &&
    Object.hasOwn(body, "reset") &&
    (body as { reset: unknown }).reset === true;
  const tuning = reset ? TERRAIN_TUNING_DEFAULTS : normalizeTerrainTuning(body);
  if (!tuning) {
    return NextResponse.json(
      {
        error:
          "Send both terrain tuning values on their allowed steps, or reset to defaults.",
      },
      { status: 400 },
    );
  }
  return NextResponse.json(writeTerrainTuning(tuning));
}
