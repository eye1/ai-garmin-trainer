// The operator's private home location and the hard route rule built on it.
// The coordinates live only in an owner-private file outside the repository.
// Nothing here ever returns, logs or throws them: messages carry counts only.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { z } from "zod";

export type Home = { lat: number; lon: number; radiusMeters: number };
export type RoutePoint = { lat: number; lon: number };

const homeFile = z.strictObject({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  radiusMeters: z.number().min(200).max(50_000),
});

const EARTH_RADIUS_METERS = 6_371_000;

/** Great-circle distance in meters (haversine). */
function distanceMeters(a: RoutePoint, b: RoutePoint): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Reads the private home file. A missing, unreadable, linked, group/world
 * accessible or repository-internal file blocks the import: without a verified
 * home the hard exclusion cannot run.
 */
export function loadHome(path: string, repositoryRoot: string): Home {
  if (!isAbsolute(path))
    throw new Error("The home file path must be absolute.");
  let info;
  try {
    info = lstatSync(path);
  } catch {
    throw new Error(
      "Home file missing: the import is blocked until the operator supplies the private home file.",
    );
  }
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error("The home file must be a regular file, not a link.");
  if ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())
    throw new Error("The home file must be owner-only (mode 0600).");
  const inside = relative(realpathSync(repositoryRoot), realpathSync(path));
  if (!inside.startsWith("..") && !isAbsolute(inside))
    throw new Error("The home file must live outside the repository.");
  const parsed = homeFile.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success)
    throw new Error(
      "The home file must be { lat, lon, radiusMeters } with a radius of 200 to 50000 m.",
    );
  return parsed.data;
}

export type RouteVerdict = {
  hasRoute: boolean;
  startsNearHome: boolean;
  endsNearHome: boolean;
  /** Some point is near home although the start and end are not (flagged, not excluded). */
  passesNearHome: boolean;
};

/** Judges a route, in recorded order, against the home radius. */
export function judgeRoute(
  points: Iterable<RoutePoint>,
  home: Home,
): RouteVerdict {
  const near = (point: RoutePoint) =>
    distanceMeters(point, home) <= home.radiusMeters;
  let first: boolean | null = null;
  let last = false;
  let anyNear = false;
  for (const point of points) {
    const isNear = near(point);
    first ??= isNear;
    last = isNear;
    anyNear ||= isNear;
  }
  if (first === null)
    return {
      hasRoute: false,
      startsNearHome: false,
      endsNearHome: false,
      passesNearHome: false,
    };
  return {
    hasRoute: true,
    startsNearHome: first,
    endsNearHome: last,
    passesNearHome: !first && !last && anyNear,
  };
}

/** Hard rule: an activity that starts or ends near home never leaves the machine. */
export const mustExclude = (verdict: RouteVerdict) =>
  verdict.startsNearHome || verdict.endsNearHome;
