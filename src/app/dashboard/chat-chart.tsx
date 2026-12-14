"use client";

import { useId } from "react";
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type {
  CartesianChartSpec,
  ChartSpec,
  ChartValue,
  DonutChartSpec,
  ProgressChartSpec,
  ProgressRow,
} from "./chat-chart-spec";

const SERIES_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
];
const AXIS_TICK = { fill: "var(--muted)", fontSize: 11 };
const AXIS_LABEL_CHARACTERS = 12;

function formatNumber(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function withUnit(value: ChartValue, unit?: string): string {
  if (value === null) return "unknown";
  return unit ? `${formatNumber(value)} ${unit}` : formatNumber(value);
}

function shortLabel(label: string): string {
  return label.length > AXIS_LABEL_CHARACTERS
    ? `${label.slice(0, AXIS_LABEL_CHARACTERS - 1)}…`
    : label;
}

const compactAxisNumber = (value: number) =>
  Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);

function valueDomain(spec: CartesianChartSpec): ["auto" | 0, "auto" | 0] {
  if (spec.type === "line") return ["auto", "auto"];
  const values = spec.series.flatMap((series) =>
    series.values.filter((value) => value !== null),
  );
  return [
    values.some((value) => value < 0) ? "auto" : 0,
    values.some((value) => value > 0) ? "auto" : 0,
  ];
}

function seriesKey(index: number) {
  return `s${index}`;
}

function CartesianPlot({ spec }: { spec: CartesianChartSpec }) {
  const data = spec.categories.map((category, index) => ({
    category,
    shortCategory: shortLabel(category),
    ...Object.fromEntries(
      spec.series.map((series, seriesIndex) => [
        seriesKey(seriesIndex),
        series.values[index],
      ]),
    ),
  }));
  const stackId = spec.stacked ? "stack" : undefined;
  return (
    <div className="chat-chart-plot" aria-hidden="true">
      <ResponsiveContainer
        width="100%"
        height="100%"
        initialDimension={{ width: 400, height: 220 }}
      >
        <ComposedChart
          data={data}
          margin={{ top: 10, right: 12, bottom: 0, left: 0 }}
          accessibilityLayer={false}
        >
          <CartesianGrid
            vertical={false}
            stroke="var(--line)"
            strokeDasharray="3 4"
          />
          <XAxis
            dataKey="shortCategory"
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={{ stroke: "var(--line-strong)" }}
            minTickGap={12}
            tickMargin={8}
          />
          <YAxis
            width={52}
            domain={valueDomain(spec)}
            tickFormatter={compactAxisNumber}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            tickCount={5}
          />
          <Tooltip
            isAnimationActive={false}
            filterNull={false}
            cursor={{ fill: "rgba(222,190,200,0.06)", stroke: "var(--muted)" }}
            content={({ active, label, payload }) => {
              const point = payload?.[0]?.payload as
                (typeof data)[number] | undefined;
              if (!active || !point) return null;
              const index = spec.categories.indexOf(point.category);
              return (
                <div className="chat-chart-tooltip">
                  <span>{point.category ?? label}</span>
                  {spec.series.map((series, seriesIndex) => (
                    <strong key={seriesIndex}>
                      {spec.series.length > 1 ? `${series.name}: ` : ""}
                      {withUnit(
                        series.values[index] ?? null,
                        series.unit ?? spec.unit,
                      )}
                    </strong>
                  ))}
                </div>
              );
            }}
          />
          {spec.series.map((series, index) => {
            const color = SERIES_COLORS[index];
            const key = seriesKey(index);
            if (spec.type === "bar") {
              return (
                <Bar
                  key={key}
                  dataKey={key}
                  name={series.name}
                  fill={color}
                  stackId={stackId}
                  radius={spec.stacked ? 0 : [4, 4, 0, 0]}
                  maxBarSize={32}
                  isAnimationActive={false}
                />
              );
            }
            if (spec.type === "area") {
              return (
                <Area
                  key={key}
                  dataKey={key}
                  name={series.name}
                  type="linear"
                  stroke={color}
                  fill={color}
                  fillOpacity={spec.stacked ? 0.5 : 0.18}
                  strokeWidth={2}
                  stackId={stackId}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              );
            }
            return (
              <Line
                key={key}
                dataKey={key}
                name={series.name}
                type="linear"
                stroke={color}
                strokeWidth={2.5}
                dot={{ r: 3, fill: color, stroke: "var(--panel)" }}
                activeDot={{ r: 5 }}
                connectNulls={false}
                isAnimationActive={false}
              />
            );
          })}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function unknownCategories(spec: CartesianChartSpec): string[] {
  return spec.categories.flatMap((category, index) => {
    const unknown = spec.series.filter(
      (series) => series.values[index] === null,
    );
    if (!unknown.length) return [];
    return spec.series.length > 1
      ? [`${category} (${unknown.map((series) => series.name).join(", ")})`]
      : [category];
  });
}

function cartesianSummary(spec: CartesianChartSpec): string[] {
  return spec.categories.map(
    (category, index) =>
      `${category}: ${spec.series
        .map(
          (series) =>
            `${spec.series.length > 1 ? `${series.name} ` : ""}${withUnit(series.values[index], series.unit ?? spec.unit)}`,
        )
        .join(", ")}`,
  );
}

function Legend({ spec }: { spec: CartesianChartSpec }) {
  if (spec.series.length < 2) return null;
  return (
    <ul className="chat-chart-legend" aria-hidden="true">
      {spec.series.map((series, index) => (
        <li key={index}>
          <i
            className={spec.type === "line" ? "line" : undefined}
            style={{ background: SERIES_COLORS[index] }}
          />
          {series.name}
        </li>
      ))}
    </ul>
  );
}

function progressText(row: ProgressRow, unit?: string): string {
  const rowUnit = row.unit ?? unit;
  if (row.target === null || row.target <= 0)
    return withUnit(row.actual, rowUnit);
  const target = withUnit(row.target, rowUnit);
  if (row.actual === null) return `unknown / ${target}`;
  const percent = Math.round((row.actual / row.target) * 100);
  return `${formatNumber(row.actual)} / ${target} · ${percent}%`;
}

function ProgressRows({ spec }: { spec: ProgressChartSpec }) {
  return (
    <ul className="chat-chart-progress" aria-hidden="true">
      {spec.rows.map((row, index) => {
        const hasTarget = row.target !== null && row.target > 0;
        const fill =
          hasTarget && row.actual !== null
            ? Math.min(row.actual / row.target!, 1) * 100
            : 0;
        return (
          <li key={index}>
            <div className="chat-chart-progress-label">
              <span title={row.label}>{row.label}</span>
              <strong>{progressText(row, spec.unit)}</strong>
            </div>
            {hasTarget ? (
              <div
                className="chat-chart-progress-bar"
                data-state={row.actual === null ? "unknown" : "measured"}
              >
                <div style={{ width: `${fill}%` }} />
              </div>
            ) : null}
            {row.note ? <small>{row.note}</small> : null}
          </li>
        );
      })}
    </ul>
  );
}

function progressSummary(spec: ProgressChartSpec): string[] {
  return spec.rows.map(
    (row) =>
      `${row.label}: ${progressText(row, spec.unit)}${row.target === null || row.target <= 0 ? ", no target" : ""}${row.note ? `. ${row.note}` : ""}`,
  );
}

const MIN_DONUT_SHARE = 0.03;
const donutPercent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 1,
});

function donutValueText(value: ChartValue, spec: DonutChartSpec): string {
  if (value === null) return "unknown";
  const share = value / spec.total;
  const percent =
    value > 0 && share < 0.001
      ? `<${donutPercent.format(0.001)}`
      : donutPercent.format(share);
  return `${withUnit(value, spec.unit)} · ${percent}`;
}

function donutSegments(spec: DonutChartSpec) {
  const positive = spec.slices
    .flatMap(({ label, value }) =>
      value !== null && value > 0 ? [{ label, value }] : [],
    )
    .sort((a, b) => b.value - a.value);
  const major = positive.filter(
    ({ value }) => value / spec.total >= MIN_DONUT_SHARE,
  );
  const ownSlots =
    positive.length > SERIES_COLORS.length || major.length < positive.length
      ? SERIES_COLORS.length - 1
      : SERIES_COLORS.length;
  const segments = major.slice(0, ownSlots).map((slice, index) => ({
    ...slice,
    fill: SERIES_COLORS[index],
  }));
  const rest = positive.slice(segments.length);
  if (rest.length) {
    segments.push({
      label: `Other (${rest.length} ${rest.length === 1 ? "type" : "types"})`,
      value: rest.reduce((sum, slice) => sum + slice.value, 0),
      fill: "var(--faint)",
    });
  }
  return segments;
}

function DonutPlot({ spec }: { spec: DonutChartSpec }) {
  const segments = donutSegments(spec);
  const legend = [
    ...segments,
    ...spec.slices
      .filter(({ value }) => value === null || value === 0)
      .map((slice) => ({ ...slice, fill: undefined })),
  ];
  const total = withUnit(spec.total, spec.unit);
  return (
    <div className="chat-chart-donut" aria-hidden="true">
      <div className="chat-chart-ring">
        <ResponsiveContainer
          width="100%"
          height="100%"
          initialDimension={{ width: 200, height: 190 }}
        >
          <PieChart
            margin={{ top: 0, right: 0, bottom: 0, left: 0 }}
            accessibilityLayer={false}
          >
            <Pie
              data={segments}
              dataKey="value"
              nameKey="label"
              innerRadius="66%"
              outerRadius="96%"
              startAngle={90}
              endAngle={-270}
              stroke="var(--panel)"
              isAnimationActive={false}
            />
            <Tooltip
              isAnimationActive={false}
              content={({ active, payload }) => {
                const segment = payload?.[0]?.payload as
                  (typeof segments)[number] | undefined;
                if (!active || !segment) return null;
                return (
                  <div className="chat-chart-tooltip">
                    <span>{segment.label}</span>
                    <strong>{donutValueText(segment.value, spec)}</strong>
                  </div>
                );
              }}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="chat-chart-donut-total">
          <strong title={total}>{total}</strong>
          <span title={spec.centerLabel}>{spec.centerLabel}</span>
        </div>
      </div>
      <ul className="chat-chart-donut-legend">
        {legend.map((slice, index) => (
          <li key={index}>
            <span className="chat-chart-donut-name">
              <i style={{ background: slice.fill }} />
              <span>{slice.label}</span>
            </span>
            <strong>{donutValueText(slice.value, spec)}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

function donutSummary(spec: DonutChartSpec): string[] {
  return [
    `${spec.centerLabel}: ${withUnit(spec.total, spec.unit)}`,
    ...spec.slices.map(
      ({ label, value }) => `${label}: ${donutValueText(value, spec)}`,
    ),
  ];
}

export function ChatChart({ spec }: { spec: ChartSpec }) {
  const summaryId = useId();
  const cartesian = spec.type !== "progress" && spec.type !== "donut";
  const unknown = cartesian ? unknownCategories(spec) : [];
  const meta = [
    cartesian ? spec.yLabel : undefined,
    spec.type === "donut" ? undefined : spec.unit,
  ].filter(Boolean);
  const summary =
    spec.type === "donut"
      ? donutSummary(spec)
      : spec.type === "progress"
        ? progressSummary(spec)
        : cartesianSummary(spec);
  return (
    <figure
      className="chat-chart"
      data-chart-type={spec.type}
      tabIndex={0}
      aria-label={`${spec.title} chart`}
      aria-describedby={summaryId}
    >
      <figcaption>
        <strong>{spec.title}</strong>
        {meta.length ? <span>{meta.join(" · ")}</span> : null}
      </figcaption>
      {spec.type === "progress" ? (
        <ProgressRows spec={spec} />
      ) : spec.type === "donut" ? (
        <DonutPlot spec={spec} />
      ) : (
        <>
          <Legend spec={spec} />
          <CartesianPlot spec={spec} />
        </>
      )}
      {unknown.length ? (
        <p className="chat-chart-note">
          No data (not zero): {unknown.join(" · ")}
        </p>
      ) : null}
      {spec.note ? <p className="chat-chart-note">{spec.note}</p> : null}
      <ul id={summaryId} className="visually-hidden">
        {summary.map((value, index) => (
          <li key={index}>{value}</li>
        ))}
      </ul>
    </figure>
  );
}
