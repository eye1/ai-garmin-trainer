import { describe, expect, it } from "vitest";
import {
  fitRouteCamera,
  routeCameraGeometry,
} from "@/app/dashboard/mapbox-route-camera";

const wide = {
  width: 1200,
  height: 650,
  padding: { left: 48, right: 48, top: 98, bottom: 112 },
};
const narrow = { ...wide, width: 350 };
const climb = (direction: 1 | -1) =>
  [0, 100, 200, 300, 400].map((altitudeMeters, i) => ({
    lon: 12,
    lat: 46 + direction * i * 0.003,
    altitudeMeters,
  }));
const fit = (points: Parameters<typeof routeCameraGeometry>[0], view = wide) =>
  fitRouteCamera(routeCameraGeometry(points)!, view, 1.6)!;

describe("fitted Mapbox route camera", () => {
  it.each([
    [1, 0],
    [-1, 180],
  ] as const)(
    "looks uphill for direction %i independently of point order",
    (direction, expected) => {
      const points = climb(direction);
      const camera = fit(points);
      expect(
        Math.cos(((camera.bearing - expected) * Math.PI) / 180),
      ).toBeGreaterThan(0.7);
      expect(camera.pitch).toBe(58);
      const reversed = fit([...points].reverse());
      expect(reversed.bearing).toBeCloseTo(camera.bearing);
      expect(reversed.zoom).toBeCloseTo(camera.zoom);
    },
  );

  it("looks uphill even when an out-and-back finishes where it started", () => {
    const points = climb(-1);
    const shaped = [...points, ...points.slice(0, -1).reverse()];
    expect(Math.cos((fit(shaped).bearing * Math.PI) / 180)).toBeLessThan(-0.7);
  });

  it("uses a shallow long-axis view for flat routes and accounts for viewport shape", () => {
    const points = climb(1).map((point, i) => ({
      ...point,
      altitudeMeters: 100 + i,
    }));
    expect(fit(points).pitch).toBe(33);
    expect(Math.abs(fit(points).bearing)).toBeCloseTo(90);
    expect(fit(points, narrow).bearing).toBeCloseTo(0);
  });

  it("holds north for an almost round, weak-direction loop", () => {
    const route = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
      lon: Math.cos((i * Math.PI) / 4) * 0.01,
      lat: Math.sin((i * Math.PI) / 4) * 0.0105,
      altitudeMeters: i % 2 ? 110 : 100,
    }));
    expect(fit([...route, route[0]]).bearing).toBe(0);
    expect(fit([...route].reverse()).bearing).toBe(0);
  });

  it("uses north and the previous 3D pitch for missing or invalid altitude", () => {
    const points = climb(1).map((point, i) => ({
      ...point,
      altitudeMeters: [20, Infinity, NaN, null, 90_000][i],
    }));
    expect(fit(points)).toMatchObject({ bearing: 0, pitch: 50 });
  });

  it("backs off flat framing when the target projection would crop elevated terrain", () => {
    const points = climb(1).map((point) => ({
      ...point,
      altitudeMeters: null,
    }));
    const geometry = routeCameraGeometry(points)!;
    const elevations = [0, 0, 0, 0, 1600];
    const flat = fitRouteCamera(geometry, wide, 1.6, {
      center: 0,
      elevations: elevations.map(() => 0),
    })!;
    const high = fitRouteCamera(geometry, wide, 1.6, {
      center: 0,
      elevations,
    })!;
    const projectedY = (zoom: number) => {
      const pitch = (high.pitch * Math.PI) / 180;
      const pixelsPerMeter =
        (512 * 2 ** zoom) /
        (2 *
          Math.PI *
          6_371_008.8 *
          Math.cos((high.center[1] * Math.PI) / 180));
      const north =
        (((points[4].lat - high.center[1]) * Math.PI) / 180) *
        6_371_008.8 *
        pixelsPerMeter;
      const height = elevations[4] * pixelsPerMeter;
      const f = wide.height * 1.5;
      return (
        wide.height / 2 -
        (f * (north * Math.cos(pitch) + height * Math.sin(pitch))) /
          (f + north * Math.sin(pitch) - height * Math.cos(pitch))
      );
    };
    expect(projectedY(flat.zoom)).toBeLessThan(wide.padding.top);
    expect(projectedY(high.zoom)).toBeGreaterThan(wide.padding.top);
    expect(high.zoom).toBeLessThan(flat.zoom);
    expect(high.bearing).toBe(flat.bearing);
  });

  it("also reserves height with no loaded DEM, using the route profile rather than sea level", () => {
    const points = [0, 1, 2, 3, 4].map((i) => ({
      lon: 12,
      lat: 46 + i * 0.003,
      altitudeMeters: i === 4 ? 3500 : 1500,
    }));
    const flat = points.map((point) => ({ ...point, altitudeMeters: 1500 }));
    const high = fit(points);
    expect(high.zoom).toBeLessThan(fit(flat).zoom);
    expect(
      fit(
        points.map((point) => ({
          ...point,
          altitudeMeters: point.altitudeMeters - 1000,
        })),
      ).zoom,
    ).toBeCloseTo(high.zoom);
  });

  it("handles the date line, invalid positions and unusable padded frames", () => {
    const before = { lat: 46, lon: 179.99, altitudeMeters: null };
    const after = { lat: 46, lon: -179.99, altitudeMeters: null };
    expect(fit([before, after]).zoom).toBeGreaterThan(12);
    expect(
      routeCameraGeometry([before, before, { ...after, lat: NaN }]),
    ).toBeNull();
    expect(routeCameraGeometry([])).toBeNull();
    expect(
      fitRouteCamera(
        routeCameraGeometry([before, after])!,
        { ...wide, height: 180 },
        1.6,
      ),
    ).toBeNull();
  });
});
