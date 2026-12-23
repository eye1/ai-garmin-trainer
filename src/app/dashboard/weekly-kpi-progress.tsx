import { useId } from "react";
import { GarminSourceLabel } from "./garmin-source-label";
import { PROGRESS_PERIODS } from "@/lib/weekly/calendar";
import type { KpiComparison } from "@/lib/weekly/comparison-contracts";
import {
  COMPARISON_SCORE,
  comparisonScore,
  SAVED_SCORE,
  WeeklyKpiComparison,
} from "./weekly-kpi-comparison";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ReactNode } from "react";
import type { useWeeklyFeature } from "./use-weekly";
import { kpiActual, latestKpiScore } from "@/lib/weekly/kpi-scoring";
import {
  kpiCutoff,
  kpiNumber,
  kpiTarget,
  kpiTrackLabel,
  kpiUnknownNote,
  kpiValue,
  kpiActualStatus,
} from "./weekly-kpi-scorecard";

function ProgressChart({
  label,
  values,
  children,
}: {
  label: string;
  values: string[];
  children: ReactNode;
}) {
  const description = useId();
  return (
    <figure
      className="weekly-chart-block"
      tabIndex={0}
      aria-label={label}
      aria-describedby={description}
    >
      <figcaption>{label}</figcaption>
      <div className="weekly-progress-chart" aria-hidden="true">
        {children}
      </div>
      <ul id={description} className="visually-hidden">
        {values.map((value, index) => (
          <li key={index}>{value}</li>
        ))}
      </ul>
    </figure>
  );
}

function savedScoreDetails(point: ReturnType<typeof latestKpiScore>) {
  return `${point.percentage === null ? point.reason : `${kpiNumber(point.total!)} / ${kpiNumber(point.available!)} points, ${kpiNumber(point.percentage)}%`}${point.partial ? `, Partial (${kpiUnknownNote(point.unknown)})` : ""}${point.automatic ? ", Auto" : ""}${point.provisional ? ", provisional" : ""}`;
}

function ScoreSwatch({ comparison = false }: { comparison?: boolean }) {
  return (
    <svg aria-hidden="true" width="20" height="8" viewBox="0 0 20 8">
      <line
        x1="0"
        y1="4"
        x2="20"
        y2="4"
        strokeWidth="2"
        stroke={comparison ? "var(--chart-5)" : "var(--chart-1)"}
        strokeDasharray={comparison ? "5 4" : undefined}
      />
    </svg>
  );
}

function AchievementChart({
  scores,
  comparison,
}: {
  scores: (ReturnType<typeof latestKpiScore> & { weekStart: string })[];
  comparison: Extract<KpiComparison, { status: "compared" }> | null;
}) {
  const saved = scores.some((point) => point.percentage !== null);
  const compared = new Map(
    comparison?.weeks.map((week) => [week.weekStart, week]),
  );
  const data = comparison
    ? scores.map((point) => {
        const week = compared.get(point.weekStart);
        return { ...point, comparison: week?.percentage ?? null };
      })
    : scores;
  return (
    <>
      {!saved ? <p>No saved achievement scores in this range.</p> : null}
      {comparison ? (
        <ul
          className="weekly-comparison-legend"
          aria-label="Achievement series"
        >
          <li>
            <ScoreSwatch />
            {SAVED_SCORE}
          </li>
          <li>
            <ScoreSwatch comparison />
            {COMPARISON_SCORE}
          </li>
        </ul>
      ) : null}
      {saved ||
      comparison?.weeks.some(({ percentage }) => percentage !== null) ? (
        <ProgressChart
          label="Weekly goal achievement (%)"
          values={scores.map((point) => {
            const week = compared.get(point.weekStart);
            return `${point.weekStart}: ${comparison ? `${SAVED_SCORE}: ` : ""}${savedScoreDetails(point)}${point.tracks
              .filter((track) => track.source === "automatic")
              .map(
                (track) =>
                  `; ${track.itemId}/${track.trackKey}: ${track.reason ?? "automatic"}${track.asOf ? `, as of ${kpiCutoff(track.asOf)}` : ""}${track.qualificationAsOf ? `, qualification as of ${kpiCutoff(track.qualificationAsOf)}` : ""}`,
              )
              .join(
                "",
              )}${point.assessment ? `, as of ${kpiCutoff(point.assessment.asOf)}` : ""}${week && comparison ? `; ${COMPARISON_SCORE}: ${comparisonScore(week, comparison.available)}` : ""}`;
          })}
        >
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={data}
              margin={{ top: 12, right: 24, left: 4, bottom: 8 }}
            >
              <CartesianGrid stroke="var(--line)" />
              <XAxis
                dataKey="weekStart"
                tickFormatter={(value: string) => value.slice(5)}
                tick={{ fill: "var(--muted)", fontSize: 11 }}
              />
              <YAxis
                unit="%"
                tickFormatter={(value: number) => kpiNumber(value)}
                domain={[0, (maximum: number) => Math.max(100, maximum)]}
                tick={{ fill: "var(--muted)", fontSize: 11 }}
              />
              <Tooltip
                contentStyle={
                  comparison
                    ? {
                        background: "var(--panel)",
                        borderColor: "var(--line-strong)",
                        color: "var(--text)",
                      }
                    : undefined
                }
                itemStyle={comparison ? { color: "var(--text)" } : undefined}
                formatter={(value, name, entry) => {
                  const point = entry.payload;
                  if (comparison) {
                    const week = compared.get(point?.weekStart);
                    return name === COMPARISON_SCORE && week
                      ? comparisonScore(week, comparison.available)
                      : savedScoreDetails(point);
                  }
                  return `${kpiNumber(Number(value))}%${point?.partial ? ` · Partial · ${kpiUnknownNote(point.unknown)}` : ""}${point?.automatic ? " · Auto · Provisional" : point?.provisional ? " · Provisional" : ""}`;
                }}
              />
              <Line
                type="linear"
                dataKey="percentage"
                name={comparison ? SAVED_SCORE : "Weekly goal achievement"}
                stroke="var(--chart-1)"
                connectNulls={false}
                isAnimationActive={false}
              />
              {comparison ? (
                <Line
                  type="linear"
                  dataKey="comparison"
                  name={COMPARISON_SCORE}
                  stroke="var(--chart-5)"
                  strokeDasharray="5 4"
                  dot={{ r: 4, fill: "var(--panel)" }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ) : null}
            </LineChart>
          </ResponsiveContainer>
        </ProgressChart>
      ) : null}
    </>
  );
}

export function WeeklyKpiProgress({
  weekly,
  run,
}: {
  weekly: ReturnType<typeof useWeeklyFeature>;
  run: (work: Promise<unknown>) => void;
}) {
  const weeks = weekly.progress?.weeks ?? [];
  const scores = weeks.map(({ weekStart, kpis }) => ({
    weekStart,
    ...latestKpiScore(kpis),
  }));
  const latest = weekly.progress?.latestPlan;
  const latestSet = latestKpiScore(latest ?? null).set;
  const charts =
    latestSet?.items.flatMap((item) => {
      const tracks = item.tracks.filter((track) => track.kind === "numeric");
      return tracks.map((track) => ({
        item,
        track,
        label:
          tracks.length > 1
            ? `${item.label} · ${kpiTrackLabel(track, tracks)}${kpiTrackLabel(track, tracks) === track.unit ? "" : ` (${track.unit})`}`
            : `${item.label} (${track.unit})`,
        measurements: weeks.map(({ weekStart, kpis }) => {
          const set = latestKpiScore(kpis).set;
          const weekTrack = set?.items
            .find((value) => value.conceptId === item.conceptId)
            ?.tracks.find(
              (value) =>
                value.key === track.key &&
                value.kind === track.kind &&
                value.unit === track.unit,
            );
          const point = weekTrack
            ? kpiActual(kpis, item.conceptId, weekTrack)
            : null;
          return {
            weekStart,
            point,
            weekTrack,
            actual:
              typeof point?.value === "number" && Number.isFinite(point.value)
                ? point.value
                : null,
            target:
              typeof weekTrack?.target?.value === "number"
                ? weekTrack.target.value
                : null,
          };
        }),
      }));
    }) ?? [];
  return (
    <section aria-label="Saved goal progress" className="weekly-kpi-progress">
      <h2>Weekly achievement</h2>
      {weekly.state === "loaded" &&
      charts.some(({ measurements }) =>
        measurements.some(
          ({ point, actual }) =>
            point?.source === "measured" && actual !== null,
        ),
      ) ? (
        <GarminSourceLabel context="Measured actuals" />
      ) : null}
      <p>
        {scores.some((point) => point.automatic)
          ? "Points against each week’s latest plan · Auto is provisional."
          : "Saved points against each week’s latest plan — not fitness improvement."}{" "}
        Gaps are not zero.
      </p>
      <div className="weekly-progress-controls">
        <label>
          Period
          <select
            value={weekly.progressPeriod}
            onChange={(event) => {
              const period = PROGRESS_PERIODS.find(
                (value) => value === event.currentTarget.value,
              );
              if (period) run(weekly.loadProgress(period));
            }}
          >
            <option value="1m">Last 1 month</option>
            <option value="2m">Last 2 months</option>
            <option value="3m">Last 3 months</option>
            <option value="6m">Last 6 months</option>
            <option value="12m">Last 12 months</option>
          </select>
        </label>
        {weekly.progress?.recipes?.length ? (
          <button
            type="button"
            className="chrome-button"
            aria-label="Refresh this and last week"
            title="Refresh this and last week"
            disabled={weekly.measuring === "busy"}
            aria-busy={weekly.measuring === "busy"}
            onClick={() => run(weekly.refreshMeasurements())}
          >
            {weekly.measuring === "busy" ? "Refreshing…" : "Refresh"}
          </button>
        ) : null}
        {weekly.measuring === "error" ? (
          <span role="status">
            {weekly.measurementError ||
              "Some measurements failed; last values kept."}
          </span>
        ) : weekly.measuring === "no_plan" ? (
          <span role="status">No plan for this week</span>
        ) : null}
      </div>
      {weekly.state === "loading" || weekly.state === "idle" ? (
        <p role="status">Loading saved progress…</p>
      ) : weekly.state === "error" ? (
        <div role="alert">
          <p>{weekly.loadError || "Saved progress could not be loaded."}</p>
          <button
            type="button"
            className="chrome-button"
            onClick={() => run(weekly.refresh())}
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          <WeeklyKpiComparison
            key={`${weekly.progressPeriod}/${weekly.progress?.from}/${weekly.progress?.through}/${weekly.basis}`}
            weeks={weeks
              .filter(({ weekStart }) => weekStart < weekly.week)
              .map(({ weekStart }) => weekStart)}
            timeZone={weekly.basis}
            period={weekly.progressPeriod}
            measuring={weekly.measuring === "busy"}
            run={run}
          >
            {(comparison) => (
              <AchievementChart scores={scores} comparison={comparison} />
            )}
          </WeeklyKpiComparison>
          <details className="weekly-individual-kpis" open>
            <summary>Individual goals</summary>
            {!charts.length ? (
              <p>
                {latest?.complete === false
                  ? "Latest-plan goals are unavailable."
                  : latestSet?.items.length
                    ? "No numeric measurements in the latest established plan."
                    : "No goals in the latest established plan."}
              </p>
            ) : (
              <>
                <p className="training-plan-meta">
                  Latest established plan · {latest?.weekStart}. Dashed: target.
                  Solid: recorded actual.
                </p>
                {charts.map(({ item, track, label, measurements }) => {
                  return (
                    <ProgressChart
                      key={`${item.conceptId}/${track.key}`}
                      label={label}
                      values={measurements.map(
                        ({ weekStart, point, weekTrack }) =>
                          `${weekStart}: target ${weekTrack ? kpiTarget(weekTrack) : "unavailable"}; actual ${kpiValue(point?.value, track.unit)}; ${point ? kpiActualStatus(point) : "No actual"}${point?.asOf ? `; as of ${kpiCutoff(point.asOf)}` : ""}${point && "note" in point && point.note ? `; ${point.note}` : ""}`,
                      )}
                    >
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart
                          data={measurements}
                          margin={{ top: 12, right: 24, left: 4, bottom: 8 }}
                        >
                          <CartesianGrid stroke="var(--line)" />
                          <XAxis
                            dataKey="weekStart"
                            tickFormatter={(value: string) => value.slice(5)}
                            tick={{ fill: "var(--muted)", fontSize: 11 }}
                          />
                          <YAxis
                            domain={[0, "auto"]}
                            tick={{ fill: "var(--muted)", fontSize: 11 }}
                          />
                          <Tooltip
                            formatter={(value) =>
                              kpiValue(Number(value), track.unit)
                            }
                          />
                          <Line
                            type="linear"
                            dataKey="target"
                            name="Target"
                            stroke="#8a7fc0"
                            strokeDasharray="5 5"
                            connectNulls={false}
                            isAnimationActive={false}
                          />
                          <Line
                            type="linear"
                            dataKey="actual"
                            name="Recorded actual"
                            stroke="#f2a66b"
                            connectNulls={false}
                            isAnimationActive={false}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </ProgressChart>
                  );
                })}
              </>
            )}
          </details>
          {latest?.complete === false ? (
            <button
              type="button"
              className="chrome-button"
              onClick={() => run(weekly.refresh())}
            >
              Retry latest goals
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}
