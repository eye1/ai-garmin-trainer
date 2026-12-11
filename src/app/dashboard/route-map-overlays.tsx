"use client";
import { useId } from "react";
import {
  ROUTE_METRICS,
  ROUTE_METRIC_LABELS,
  routeMetricPointColour,
  type RouteMetric,
  type RouteMetricScale,
} from "../../lib/analytics/route-metric-colour";

type TimeInterval = { start: number; end: number };

type StripPoint = {
  elapsedSec: number;
  altitudeMeters: number | null;
  distanceMeters?: number | null;
  gradePct: number | null;
  heartRateBpm?: number | null;
  speedKmh?: number | null;
};

export const ROUTE_ELEVATION_STRIP_HEIGHT = 64;

const STRIP_WIDTH = 1000;

const STRIP_PADDING = 4;

export function RouteMetricPicker({
  metric,
  availability,
  onChange,
}: {
  metric: RouteMetric;
  availability: Record<RouteMetric, string | null>;
  onChange: (metric: RouteMetric) => void;
}) {
  return (
    <div
      className="route-map-metric-picker"
      role="group"
      aria-label="Route colour"
    >
      {ROUTE_METRICS.map((option) => {
        const reason = availability[option];
        return (
          <button
            key={option}
            type="button"
            aria-pressed={metric === option}
            aria-disabled={reason ? true : undefined}
            title={reason ?? undefined}
            className={
              reason ? "route-map-metric is-unavailable" : "route-map-metric"
            }
            onClick={() => {
              if (!reason) onChange(option);
            }}
          >
            {ROUTE_METRIC_LABELS[option]}
          </button>
        );
      })}
    </div>
  );
}

export function RouteMetricLegend({
  scale,
  note,
}: {
  scale: RouteMetricScale;
  note: string | null;
}) {
  const legend = scale.legend;
  if (!legend) {
    return note ? (
      <div className="route-map-legend">
        <span className="route-map-legend-note">{note}</span>
      </div>
    ) : null;
  }
  return (
    <div className="route-map-legend" aria-label={`${legend.title} legend`}>
      <span className="route-map-legend-title">{legend.title}</span>
      {legend.kind === "ramp" ? (
        <>
          <span
            className="route-map-legend-ramp"
            aria-hidden="true"
            style={{
              background: `linear-gradient(90deg, ${legend.colours.join(", ")})`,
            }}
          />
          <span className="route-map-legend-ticks">
            {legend.ticks.map((tick, index) => (
              <span key={index}>{tick}</span>
            ))}
          </span>
        </>
      ) : (
        <span className="route-map-legend-zones">
          {legend.zones.map((zone) => (
            <span key={zone.label}>
              <i style={{ background: zone.colour }} aria-hidden="true" />
              {zone.label}
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

function stripPositions(points: StripPoint[]) {
  const distances = points.map((point) => point.distanceMeters);
  const useDistance = distances.every(
    (distance) => typeof distance === "number" && Number.isFinite(distance),
  );
  const raw = useDistance
    ? (distances as number[])
    : points.map((_, index) => index);
  const first = raw[0] ?? 0;
  const span = (raw[raw.length - 1] ?? 0) - first || 1;
  return raw.map((value) => ((value - first) / span) * STRIP_WIDTH);
}

function nearestIndex(points: StripPoint[], elapsedSec: number | null) {
  if (elapsedSec === null || !Number.isFinite(elapsedSec) || !points.length)
    return null;
  const first = points[0].elapsedSec;
  const last = points[points.length - 1].elapsedSec;
  if (elapsedSec < first || elapsedSec > last) return null;
  let best = 0;
  for (let index = 1; index < points.length; index += 1) {
    if (
      Math.abs(points[index].elapsedSec - elapsedSec) <
      Math.abs(points[best].elapsedSec - elapsedSec)
    ) {
      best = index;
    }
  }
  return best;
}

export function RouteElevationStrip({
  points,
  scale,
  selectedSourceElapsedSec = null,
  selectedStoredElapsedInterval = null,
}: {
  points: StripPoint[];
  scale: RouteMetricScale;
  selectedSourceElapsedSec?: number | null;
  selectedStoredElapsedInterval?: TimeInterval | null;
}) {
  const gradientId = `route-strip-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const altitudes = points
    .map((point) => point.altitudeMeters)
    .filter(
      (value): value is number =>
        typeof value === "number" && Number.isFinite(value),
    );
  if (altitudes.length < 2) {
    return (
      <div className="route-elevation-strip is-empty">No elevation data</div>
    );
  }
  const low = Math.min(...altitudes);
  const high = Math.max(...altitudes);
  const range = high - low || 1;
  const height = ROUTE_ELEVATION_STRIP_HEIGHT;
  const xs = stripPositions(points);
  const yFor = (altitude: number) =>
    height -
    STRIP_PADDING -
    ((altitude - low) / range) * (height - STRIP_PADDING * 2);
  const vertices = points.flatMap((point, index) =>
    typeof point.altitudeMeters === "number" &&
    Number.isFinite(point.altitudeMeters)
      ? [{ x: xs[index], y: yFor(point.altitudeMeters) }]
      : [],
  );
  const line = vertices.map((vertex) => `${vertex.x},${vertex.y}`).join(" ");
  const area = `M ${vertices[0].x} ${height} L ${line.replaceAll(" ", " L ")} L ${vertices[vertices.length - 1].x} ${height} Z`;
  const selectedIndex = nearestIndex(points, selectedSourceElapsedSec);
  const selectedAltitude =
    selectedIndex === null ? null : points[selectedIndex].altitudeMeters;
  const interval = selectedStoredElapsedInterval;
  const intervalIndices =
    interval &&
    Number.isFinite(interval.start) &&
    Number.isFinite(interval.end) &&
    interval.end > interval.start
      ? points.flatMap((point, index) =>
          point.elapsedSec >= interval.start && point.elapsedSec <= interval.end
            ? [index]
            : [],
        )
      : [];
  return (
    <svg
      className="route-elevation-strip"
      viewBox={`0 0 ${STRIP_WIDTH} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`Elevation along the route, ${Math.round(low)}–${Math.round(high)} m, coloured by ${scale.legend?.title.toLowerCase() ?? "route colour"}${intervalIndices.length ? "; selected terrain section highlighted" : ""}`}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" x2="1" y1="0" y2="0">
          {points.map((point, index) => (
            <stop
              key={index}
              offset={`${((xs[index] / STRIP_WIDTH) * 100).toFixed(2)}%`}
              stopColor={routeMetricPointColour(scale, point)}
            />
          ))}
        </linearGradient>
      </defs>
      {intervalIndices.length ? (
        <rect
          className="route-elevation-strip-selection"
          x={xs[intervalIndices[0]]}
          width={Math.max(
            2,
            xs[intervalIndices[intervalIndices.length - 1]] -
              xs[intervalIndices[0]],
          )}
          y="0"
          height={height}
        />
      ) : null}
      <path
        className="route-elevation-strip-area"
        d={area}
        fill={`url(#${gradientId})`}
      />
      <polyline
        className="route-elevation-strip-line"
        points={line}
        stroke={`url(#${gradientId})`}
        vectorEffect="non-scaling-stroke"
      />
      {selectedIndex !== null ? (
        <g className="route-elevation-strip-position" aria-hidden="true">
          <line
            x1={xs[selectedIndex]}
            x2={xs[selectedIndex]}
            y1="0"
            y2={height}
            vectorEffect="non-scaling-stroke"
          />
          {typeof selectedAltitude === "number" &&
          Number.isFinite(selectedAltitude) ? (
            <line
              className="route-elevation-strip-dot"
              x1={xs[selectedIndex]}
              x2={xs[selectedIndex]}
              y1={yFor(selectedAltitude)}
              y2={yFor(selectedAltitude)}
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
        </g>
      ) : null}
    </svg>
  );
}
