import {
  routeMetricPointColour,
  type RouteMetricScale,
} from "../../lib/analytics/route-metric-colour";

export const MAPBOX_STYLES = [
  {
    id: "outdoors",
    label: "Outdoors",
    url: "mapbox://styles/mapbox/outdoors-v12",
  },
  {
    id: "standard",
    label: "Standard dusk",
    url: "mapbox://styles/mapbox/standard",
  },
  {
    id: "satellite",
    label: "Satellite",
    url: "mapbox://styles/mapbox/satellite-streets-v12",
  },
  { id: "dark", label: "Dark", url: "mapbox://styles/mapbox/dark-v11" },
  { id: "light", label: "Light", url: "mapbox://styles/mapbox/light-v11" },
] as const;

export type MapboxStyleId = (typeof MAPBOX_STYLES)[number]["id"];

export const MAPBOX_TERRAIN_EXAGGERATION = 1.6;

export const MAPBOX_3D_PITCH = 50;

export const MAPBOX_DEM_SOURCE = "trainer-dem";
const TERRAIN_TILESET = "mapbox.mapbox-terrain-dem-v1";
export const MAPBOX_DEM_URL = `mapbox://${TERRAIN_TILESET}`;
const SATELLITE_TILESET = "mapbox.satellite";

export type MapboxFallbackReason =
  | "token"
  | "sdk"
  | "webgl"
  | "auth"
  | "quota"
  | "basemap"
  | "timeout"
  | "context"
  | "init";

export type MapboxSourceLimit = "quota" | "unavailable";

type MapboxFailure =
  | { kind: "fallback"; reason: MapboxFallbackReason }
  | { kind: "terrain" | "imagery"; reason: MapboxSourceLimit };

export function mapboxFallbackNote(reason: MapboxFallbackReason) {
  if (reason === "auth") return "Mapbox token refused; showing standard map.";
  if (reason === "quota") return "Mapbox rate limit; showing standard map.";
  return "Mapbox unavailable; showing standard map.";
}

type LonLatPoint = {
  lat: number;
  lon: number;
  elapsedSec: number;
  gradePct: number | null;
  heartRateBpm?: number | null;
  speedKmh?: number | null;
};

type KmMarker = { km: number; lat: number; lon: number };

const EARTH_RADIUS_METERS = 6_371_008.8;

const MIN_GRADIENT_STEP = 0.001;

function finite(value: number) {
  return Number.isFinite(value);
}

function usable(point: LonLatPoint) {
  return (
    finite(point.lat) &&
    finite(point.lon) &&
    Math.abs(point.lat) <= 90 &&
    Math.abs(point.lon) <= 180
  );
}

function haversineMeters(from: LonLatPoint, to: LonLatPoint) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const a =
    Math.sin(radians(to.lat - from.lat) / 2) ** 2 +
    Math.cos(radians(from.lat)) *
      Math.cos(radians(to.lat)) *
      Math.sin(radians(to.lon - from.lon) / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

function mapboxRoutePoints<Point extends LonLatPoint>(points: Point[]) {
  return points.filter(usable);
}

export function mapboxRouteLine(points: LonLatPoint[]) {
  return {
    type: "Feature" as const,
    properties: {},
    geometry: {
      type: "LineString" as const,
      coordinates: mapboxRoutePoints(points).map((point) => [
        point.lon,
        point.lat,
      ]),
    },
  };
}

export function mapboxRouteBounds(
  points: LonLatPoint[],
): [[number, number], [number, number]] | null {
  const usablePoints = mapboxRoutePoints(points);
  if (usablePoints.length < 2) return null;
  const lons = usablePoints.map((point) => point.lon);
  const lats = usablePoints.map((point) => point.lat);
  return [
    [Math.min(...lons), Math.min(...lats)],
    [Math.max(...lons), Math.max(...lats)],
  ];
}

export function mapboxLineGradient(
  points: LonLatPoint[],
  scale: RouteMetricScale,
): string | unknown[] {
  const usablePoints = mapboxRoutePoints(points);
  if (usablePoints.length < 2)
    return routeMetricPointColour(scale, usablePoints[0] ?? { gradePct: null });
  const distances = [0];
  for (let index = 1; index < usablePoints.length; index += 1)
    distances.push(
      distances[index - 1] +
        haversineMeters(usablePoints[index - 1], usablePoints[index]),
    );
  const total = distances[distances.length - 1];
  if (!Number.isFinite(total) || total <= 0)
    return routeMetricPointColour(scale, usablePoints[0]);
  const stops: Array<number | string> = [];
  let last = -1;
  usablePoints.forEach((point, index) => {
    const progress = Math.min(1, distances[index] / total);
    const isLast = index === usablePoints.length - 1;
    if (progress <= last) return;
    if (!isLast && progress < last + MIN_GRADIENT_STEP) return;
    stops.push(isLast ? 1 : progress, routeMetricPointColour(scale, point));
    last = isLast ? 1 : progress;
  });
  if (stops[stops.length - 2] !== 1) stops.push(1, stops[stops.length - 1]);
  return ["interpolate", ["linear"], ["line-progress"], ...stops];
}

export function mapboxMarkers(points: LonLatPoint[], kmMarkers: KmMarker[]) {
  const usablePoints = mapboxRoutePoints(points);
  const first = usablePoints[0];
  const last = usablePoints[usablePoints.length - 1];
  const feature = (
    kind: "start" | "finish" | "km",
    label: string,
    point: { lat: number; lon: number },
  ) => ({
    type: "Feature" as const,
    properties: { kind, label },
    geometry: { type: "Point" as const, coordinates: [point.lon, point.lat] },
  });
  return {
    type: "FeatureCollection" as const,
    features: [
      ...kmMarkers
        .filter((marker) => finite(marker.lat) && finite(marker.lon))
        .map((marker) => feature("km", String(marker.km), marker)),
      ...(first ? [feature("start", "Start", first)] : []),
      ...(last ? [feature("finish", "Finish", last)] : []),
    ],
  };
}

export function mapboxPosition(
  points: LonLatPoint[],
  elapsedSec: number | null,
) {
  const usablePoints = mapboxRoutePoints(points);
  const empty = {
    type: "FeatureCollection" as const,
    features: [] as object[],
  };
  if (elapsedSec === null || !finite(elapsedSec) || usablePoints.length < 2)
    return empty;
  const first = usablePoints[0].elapsedSec;
  const last = usablePoints[usablePoints.length - 1].elapsedSec;
  if (elapsedSec < first || elapsedSec > last) return empty;
  const nearest = usablePoints.reduce((best, point) =>
    Math.abs(point.elapsedSec - elapsedSec) <
    Math.abs(best.elapsedSec - elapsedSec)
      ? point
      : best,
  );
  return {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: {},
        geometry: {
          type: "Point" as const,
          coordinates: [nearest.lon, nearest.lat],
        },
      },
    ],
  };
}

export function mapboxSelection(
  points: LonLatPoint[],
  interval: { start: number; end: number } | null,
) {
  const inside =
    interval &&
    finite(interval.start) &&
    finite(interval.end) &&
    interval.end > interval.start
      ? mapboxRoutePoints(points).filter(
          (point) =>
            point.elapsedSec >= interval.start &&
            point.elapsedSec <= interval.end,
        )
      : [];
  return {
    type: "FeatureCollection" as const,
    features:
      inside.length >= 2
        ? [
            {
              type: "Feature" as const,
              properties: {},
              geometry: {
                type: "LineString" as const,
                coordinates: inside.map((point) => [point.lon, point.lat]),
              },
            },
          ]
        : [],
  };
}

function fields(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function mapboxResourcePath(url: unknown) {
  if (typeof url !== "string") return "";
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol === "https:" &&
      (parsed.hostname === "api.mapbox.com" ||
        parsed.hostname.endsWith(".tiles.mapbox.com"))
    )
      return parsed.pathname;
  } catch {
    return "";
  }
  return "";
}

function tilesetPath(path: string, tileset: string) {
  return path === `/v4/${tileset}.json` || path.startsWith(`/v4/${tileset}/`);
}

export function classifyMapboxFailure(event: unknown): MapboxFailure | null {
  const { error, sourceId, source: sourceData, tile } = fields(event);
  const { status, url } = fields(error);
  if (status === 401 || status === 403)
    return { kind: "fallback", reason: "auth" };

  const source = fields(sourceData);
  const path = mapboxResourcePath(url);
  const sourceLimit = status === 429 ? "quota" : "unavailable";
  if (
    sourceId === MAPBOX_DEM_SOURCE ||
    (!sourceId && tilesetPath(path, TERRAIN_TILESET))
  )
    return { kind: "terrain", reason: sourceLimit };
  if (
    source.url === `mapbox://${SATELLITE_TILESET}` ||
    tilesetPath(path, SATELLITE_TILESET)
  )
    return { kind: "imagery", reason: sourceLimit };
  if (
    source.type === "raster" ||
    source.type === "raster-array" ||
    source.type === "raster-dem"
  )
    return null;

  const styleDocument = /^\/styles\/v1\/[^/]+\/[^/]+(?:\/draft)?$/.test(path);
  const vector = source.type === "vector";
  const vectorMetadata = vector && !tile;
  if (styleDocument || vectorMetadata)
    return { kind: "fallback", reason: status === 429 ? "quota" : "basemap" };
  if (
    status === 429 &&
    (vector ||
      (!tile && !path.startsWith("/fonts/") && !path.includes("/sprite")))
  )
    return { kind: "fallback", reason: "quota" };
  return null;
}
