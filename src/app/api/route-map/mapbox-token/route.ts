import { NextResponse } from "next/server";
import { mapboxAccess, mapboxToken } from "@/lib/map-access/composition";

export const dynamic = "force-dynamic";

const MAPBOX_TOKEN_REQUEST_HEADER = "x-trainer-map-token";

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function refused(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  return (
    request.headers.get(MAPBOX_TOKEN_REQUEST_HEADER) !== "1" ||
    (site !== null && site !== "same-origin")
  );
}

export function HEAD(request: Request) {
  if (refused(request)) return new NextResponse(null, { status: 403, headers });
  return new NextResponse(null, {
    status: mapboxAccess().configured ? 204 : 404,
    headers,
  });
}

export function GET(request: Request) {
  if (refused(request))
    return NextResponse.json(
      { error: "Same-origin map request required." },
      { status: 403, headers },
    );
  const token = mapboxToken();
  return token
    ? NextResponse.json({ token }, { headers })
    : NextResponse.json(
        { error: "No Mapbox token saved." },
        { status: 404, headers },
      );
}
