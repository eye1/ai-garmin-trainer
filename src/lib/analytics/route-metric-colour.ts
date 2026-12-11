export const ROUTE_METRICS = ["grade", "hrZone", "speed", "plain"] as const;

export type RouteMetric = (typeof ROUTE_METRICS)[number];

export const ROUTE_METRIC_LABELS: Record<RouteMetric, string> = {
  grade: "Grade",
  hrZone: "HR zone",
  speed: "Speed",
  plain: "Plain",
};

const ROUTE_METRIC_MISSING_COLOUR = "#9c94a8";

const ROUTE_METRIC_PLAIN_COLOUR = "#f6ece4";

type RouteMetricPoint = {
  gradePct: number | null;
  heartRateBpm?: number | null;
  speedKmh?: number | null;
};

type HeartRateZoneBound = {
  zone: 1 | 2 | 3 | 4 | 5;
  lowerBpm: number;
  upperBpm: number | null;
};

type RampStop = readonly [position: number, colour: string];

const GRADE_RAMP: readonly RampStop[] = [
  [-15, "#2b83ba"],
  [-6, "#7fc8c0"],
  [0, "#f4f1d0"],
  [6, "#fdae61"],
  [12, "#e8553a"],
  [20, "#9e0142"],
];

const SPEED_RAMP: readonly RampStop[] = [
  [0, "#5e3c99"],
  [0.25, "#5aa9e6"],
  [0.5, "#a6e3a1"],
  [0.75, "#f9e2af"],
  [1, "#f38ba8"],
];

const HEART_RATE_ZONE_COLOURS: Record<1 | 2 | 3 | 4 | 5, string> = {
  1: "#7f9bd0",
  2: "#8fb58a",
  3: "#f2c07e",
  4: "#f2966b",
  5: "#d9607a",
};

type RouteMetricLegend =
  | { kind: "ramp"; title: string; colours: string[]; ticks: string[] }
  | {
      kind: "zones";
      title: string;
      zones: Array<{ label: string; colour: string }>;
    };

export type RouteMetricScale = {
  metric: RouteMetric;
  valueOf: (point: RouteMetricPoint) => number | null;
  colourForValue: (value: number) => string;
  legend: RouteMetricLegend | null;
};

function finite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function hexChannels(colour: string): [number, number, number] {
  return [1, 3, 5].map((offset) =>
    Number.parseInt(colour.slice(offset, offset + 2), 16),
  ) as [number, number, number];
}

function rampColour(ramp: readonly RampStop[], value: number): string {
  if (value <= ramp[0][0]) return ramp[0][1];
  for (let index = 1; index < ramp.length; index += 1) {
    const [position, colour] = ramp[index];
    if (value <= position) {
      const [previousPosition, previousColour] = ramp[index - 1];
      const fraction =
        (value - previousPosition) / (position - previousPosition);
      const from = hexChannels(previousColour);
      const to = hexChannels(colour);
      return `#${from
        .map((channel, channelIndex) =>
          Math.round(channel + (to[channelIndex] - channel) * fraction)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")}`;
    }
  }
  return ramp[ramp.length - 1][1];
}

function percentile(values: number[], fraction: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(fraction * sorted.length) - 1),
  );
  return sorted[rank];
}

function heartRateZoneFor(
  bpm: number,
  zones: readonly HeartRateZoneBound[],
): HeartRateZoneBound["zone"] | null {
  const ordered = [...zones].sort((left, right) => left.zone - right.zone);
  return (
    ordered.find((zone, index) => {
      if (bpm < zone.lowerBpm) return false;
      if (zone.upperBpm !== null) return bpm <= zone.upperBpm;
      const next = ordered[index + 1];
      return !next || bpm < next.lowerBpm;
    })?.zone ?? null
  );
}

function speedLabel(kmh: number): string {
  return `${kmh.toFixed(kmh < 10 ? 1 : 0)} km/h`;
}

export function routeMetricAvailability(
  points: readonly RouteMetricPoint[],
  zones: readonly HeartRateZoneBound[],
): Record<RouteMetric, string | null> {
  const speeds = points.map((point) => point.speedKmh).filter(finite);
  return {
    grade: points.some((point) => finite(point.gradePct))
      ? null
      : "No grade data for this activity",
    hrZone: !zones.length
      ? "No HR zones configured"
      : points.some((point) => finite(point.heartRateBpm))
        ? null
        : "No heart-rate data for this activity",
    speed: speeds.length >= 2 ? null : "No speed data for this activity",
    plain: null,
  };
}

export function defaultRouteMetric(
  availability: Record<RouteMetric, string | null>,
): RouteMetric {
  return availability.grade === null ? "grade" : "plain";
}

export function routeMetricScale(
  metric: RouteMetric,
  points: readonly RouteMetricPoint[],
  zones: readonly HeartRateZoneBound[],
): RouteMetricScale {
  if (metric === "grade") {
    return {
      metric,
      valueOf: (point) => (finite(point.gradePct) ? point.gradePct : null),
      colourForValue: (value) => rampColour(GRADE_RAMP, value),
      legend: {
        kind: "ramp",
        title: "Grade",
        colours: GRADE_RAMP.map(([, colour]) => colour),
        ticks: ["−15%", "0%", "+20%"],
      },
    };
  }
  if (metric === "hrZone") {
    return {
      metric,
      valueOf: (point) =>
        finite(point.heartRateBpm) ? point.heartRateBpm : null,
      colourForValue: (value) => {
        const zone = heartRateZoneFor(value, zones);
        return zone === null
          ? ROUTE_METRIC_MISSING_COLOUR
          : HEART_RATE_ZONE_COLOURS[zone];
      },
      legend: {
        kind: "zones",
        title: "HR zone",
        zones: [...zones]
          .sort((left, right) => left.zone - right.zone)
          .map((zone) => ({
            label: `Z${zone.zone}`,
            colour: HEART_RATE_ZONE_COLOURS[zone.zone],
          })),
      },
    };
  }
  if (metric === "speed") {
    const speeds = points.map((point) => point.speedKmh).filter(finite);
    const low = percentile(speeds, 0.05) ?? 0;
    const high = Math.max(low + 0.1, percentile(speeds, 0.95) ?? low + 1);
    return {
      metric,
      valueOf: (point) => (finite(point.speedKmh) ? point.speedKmh : null),
      colourForValue: (value) =>
        rampColour(SPEED_RAMP, (value - low) / (high - low)),
      legend: {
        kind: "ramp",
        title: "Speed",
        colours: SPEED_RAMP.map(([, colour]) => colour),
        ticks: [speedLabel(low), "", speedLabel(high)],
      },
    };
  }
  return {
    metric,
    valueOf: () => 0,
    colourForValue: () => ROUTE_METRIC_PLAIN_COLOUR,
    legend: null,
  };
}

export function routeMetricPointColour(
  scale: RouteMetricScale,
  point: RouteMetricPoint,
): string {
  const value = scale.valueOf(point);
  return value === null
    ? ROUTE_METRIC_MISSING_COLOUR
    : scale.colourForValue(value);
}

export function routeMetricSegmentColour(
  scale: RouteMetricScale,
  from: RouteMetricPoint,
  to: RouteMetricPoint,
): string {
  const values = [scale.valueOf(from), scale.valueOf(to)].filter(finite);
  if (!values.length) return ROUTE_METRIC_MISSING_COLOUR;
  return scale.colourForValue(
    values.reduce((sum, value) => sum + value, 0) / values.length,
  );
}
