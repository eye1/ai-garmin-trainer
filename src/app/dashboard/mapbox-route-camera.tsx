type RoutePoint = { lat: number; lon: number; altitudeMeters: number | null };

type Coordinate = [lon: number, lat: number];
type GroundPoint = {
  coordinate: Coordinate;
  x: number;
  y: number;
  altitude: number | null;
};
type Offset = { x: number; y: number; heights: number[] };
type Viewport = {
  width: number;
  height: number;
  padding: { top: number; right: number; bottom: number; left: number };
};

const RAD = Math.PI / 180;
const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6_371_008.8;
const MAX_MERCATOR_LAT = 85.051129;
const MAX_FIT_ZOOM = 18;
const MARKER_CLEARANCE = 12;
const DEFAULT_MAPBOX_FOCAL_LENGTH_RATIO = 1.5;
const NEAR_CAMERA_MARGIN = 0.75;
const UPHILL_ZOOM_TIE = 0.12;
const UNLOADED_TERRAIN_ZOOM_MARGIN = 0.13;
const UPHILL_OFFSETS = [0, -15, 15, -30, 30, -45, 45];

function normalizeBearing(angle: number) {
  return ((((angle + 180) % 360) + 360) % 360) - 180;
}

function centroid(points: GroundPoint[]) {
  let x = 0;
  let y = 0;
  for (const point of points) {
    x += point.x;
    y += point.y;
  }
  return { x: x / points.length, y: y / points.length };
}

function wideAxis(points: GroundPoint[]) {
  const mean = centroid(points);
  let xx = 0;
  let xy = 0;
  let yy = 0;
  for (const point of points) {
    const east = point.x - mean.x;
    const north = mean.y - point.y;
    xx += east * east;
    xy += east * north;
    yy += north * north;
  }
  const nearSymmetric = Math.hypot(yy - xx, 2 * xy) <= 0.15 * (xx + yy);
  if (nearSymmetric) return null;
  return Math.atan2(2 * xy, yy - xx) / (2 * RAD);
}

function groundPoints(route: readonly RoutePoint[]): GroundPoint[] {
  const points: GroundPoint[] = [];
  for (const { lon, lat, altitudeMeters } of route) {
    if (!(Math.abs(lon) <= 180 && Math.abs(lat) <= 90)) continue;
    const mercatorLat = Math.max(
      -MAX_MERCATOR_LAT,
      Math.min(MAX_MERCATOR_LAT, lat),
    );
    const rawX = lon / 360;
    const x = points.length ? rawX + Math.round(points[0].x - rawX) : rawX;
    const y = -Math.asinh(Math.tan(mercatorLat * RAD)) / (2 * Math.PI);
    const altitude =
      altitudeMeters !== null &&
      altitudeMeters >= -500 &&
      altitudeMeters <= 9000
        ? altitudeMeters
        : null;
    points.push({ coordinate: [lon, mercatorLat], x, y, altitude });
  }
  return points;
}

export function routeCameraGeometry(route: readonly RoutePoint[]) {
  const points = groundPoints(route);
  if (points.length < 2) return null;
  let west = Infinity;
  let east = -Infinity;
  let north = Infinity;
  let south = -Infinity;
  for (const { x, y } of points) {
    west = Math.min(west, x);
    east = Math.max(east, x);
    north = Math.min(north, y);
    south = Math.max(south, y);
  }
  const span = Math.hypot(east - west, south - north);
  if (span < 1e-9) return null;
  const x = (west + east) / 2;
  const y = (south + north) / 2;
  const center: Coordinate = [
    normalizeBearing(x * 360),
    Math.atan(Math.sinh(-y * 2 * Math.PI)) / RAD,
  ];
  const metersPerWorld = EARTH_CIRCUMFERENCE * Math.cos(center[1] * RAD);
  const elevated = points
    .filter(
      (point): point is GroundPoint & { altitude: number } =>
        point.altitude !== null,
    )
    .sort((a, b) => a.altitude - b.altitude);
  const last = elevated.length - 1;
  let pitch = 50;
  let uphill: number | null = null;
  let axis: number | null = null;
  let minAltitude = 0;
  let maxAltitude = 0;
  let centerAltitude = 0;
  if (last >= 1) {
    minAltitude = elevated[0].altitude;
    maxAltitude = elevated[last].altitude;
    const relief =
      elevated[Math.ceil(last * 0.95)].altitude -
      elevated[Math.floor(last * 0.05)].altitude;
    pitch = relief < 50 ? 33 : relief < 250 ? 47 : 58;
    const nearest = elevated.reduce((a, b) =>
      Math.hypot(a.x - x, a.y - y) <= Math.hypot(b.x - x, b.y - y) ? a : b,
    );
    centerAltitude = nearest.altitude;
    if (relief >= 50 && last >= 3) {
      const low = centroid(
        elevated.filter(
          (point) => point.altitude <= elevated[Math.floor(last / 4)].altitude,
        ),
      );
      const high = centroid(
        elevated.filter(
          (point) =>
            point.altitude >= elevated[Math.ceil((3 * last) / 4)].altitude,
        ),
      );
      if (
        Math.hypot(high.x - low.x, high.y - low.y) >=
        Math.max(25 / metersPerWorld, span * 0.2)
      ) {
        uphill = Math.atan2(high.x - low.x, low.y - high.y) / RAD;
      }
    }
    if (uphill === null) axis = wideAxis(points);
  }
  return {
    points,
    center,
    x,
    y,
    metersPerWorld,
    pitch,
    uphill,
    axis,
    minAltitude,
    maxAltitude,
    centerAltitude,
  };
}

type RouteGeometry = NonNullable<ReturnType<typeof routeCameraGeometry>>;
type Terrain = {
  center: number | null;
  elevations: readonly (number | null)[];
};

function frameFor(view: Viewport) {
  const { width, height, padding } = view;
  const halfWidth =
    width / 2 - Math.max(padding.left, padding.right) - MARKER_CLEARANCE;
  const halfHeight =
    height / 2 - Math.max(padding.top, padding.bottom) - MARKER_CLEARANCE;
  if (!(halfWidth > 0 && halfHeight > 0 && Number.isFinite(width + height)))
    return null;
  return {
    halfWidth,
    halfHeight,
    focalLength: DEFAULT_MAPBOX_FOCAL_LENGTH_RATIO * height,
  };
}

type Frame = NonNullable<ReturnType<typeof frameFor>>;

function fitZoom(
  offsets: Offset[],
  frame: Frame,
  bearing: number,
  pitch: number,
  includeFlat: boolean,
) {
  const cosB = Math.cos(bearing * RAD);
  const sinB = Math.sin(bearing * RAD);
  const cosP = Math.cos(pitch * RAD);
  const sinP = Math.sin(pitch * RAD);
  const { focalLength: f, halfWidth, halfHeight } = frame;
  let worldSize = 512 * 2 ** MAX_FIT_ZOOM;
  for (const { x, y, heights } of offsets) {
    const right = x * cosB + y * sinB;
    const down = y * cosB - x * sinB;
    const limit = (height: number) => {
      const vertical = down * cosP - height * sinP;
      const depth = -down * sinP - height * cosP;
      const extent = Math.max(
        (Math.abs(right) * f) / halfWidth - depth,
        (Math.abs(vertical) * f) / halfHeight - depth,
        -depth / NEAR_CAMERA_MARGIN,
      );
      if (extent > 0) worldSize = Math.min(worldSize, f / extent);
    };
    if (includeFlat) limit(0);
    for (const height of heights) limit(height);
  }
  return Math.max(0, Math.log2(worldSize / 512));
}

export function fitRouteCamera(
  geometry: RouteGeometry,
  viewport: Viewport,
  exaggeration: number,
  terrain?: Terrain,
) {
  const frame = frameFor(viewport);
  if (!frame) return null;
  const {
    points,
    center,
    pitch,
    uphill,
    axis,
    metersPerWorld,
    minAltitude,
    maxAltitude,
    centerAltitude,
  } = geometry;
  const offsets = points.map(({ x, y, altitude }) => ({
    x: x - geometry.x,
    y: y - geometry.y,
    heights: (altitude === null ? [minAltitude, maxAltitude] : [altitude]).map(
      (meters) => ((meters - centerAltitude) * exaggeration) / metersPerWorld,
    ),
  }));
  const acrossFrame =
    frame.halfWidth >= frame.halfHeight / Math.cos(pitch * RAD);
  const candidates =
    uphill !== null
      ? UPHILL_OFFSETS.map((offset) => normalizeBearing(uphill + offset))
      : [
          axis === null
            ? 0
            : normalizeBearing(axis + (acrossFrame ? 90 : 0)) % 180,
        ];
  const fits = candidates.map((bearing) =>
    fitZoom(offsets, frame, bearing, pitch, true),
  );
  const best = Math.max(...fits);
  const choice = fits.findIndex((zoom) => zoom >= best - UPHILL_ZOOM_TIE);
  const bearing = candidates[choice];
  let zoom = fits[choice];
  if (terrain?.center != null) {
    const terrainCenter = terrain.center;
    const loaded = offsets.flatMap(({ x, y }, i) => {
      const elevation = terrain.elevations[i];
      return elevation == null
        ? []
        : [{ x, y, heights: [(elevation - terrainCenter) / metersPerWorld] }];
    });
    zoom = Math.min(zoom, fitZoom(loaded, frame, bearing, pitch, false));
  }
  if (
    terrain?.center == null ||
    terrain.elevations.some((elevation) => elevation == null)
  )
    zoom = Math.max(0, zoom - UNLOADED_TERRAIN_ZOOM_MARGIN);
  return { center, bearing, pitch, zoom };
}
