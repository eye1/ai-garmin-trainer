"use client";
import { finiteNumberLabel } from "./formatting";
import { localDate } from "@/lib/local-date";
import { useState } from "react";
import { HealthRollupChart } from "../health-rollup-chart";
import { DailyCaloriesChart } from "../daily-calories-chart";
import { SleepStagesChart } from "../sleep-stages-chart";
import {
  SLEEP_DETAIL_SOURCE_LIMITED,
  type HealthDashboardDay,
  type HealthDashboardMode,
} from "./contracts";
import { dailyHealthRange, shiftHealthDate } from "./health-daily-range";
import {
  hasSeparateSleepRollup,
  healthRollups,
  healthRollupWindow,
  recordedTotalCalories,
  SEPARATE_SLEEP_FIELDS,
} from "./health-rollups";
import type { HealthSupplements } from "@/lib/local-data/supplement-contracts";
import {
  BodyBatteryCard,
  hrvBand,
  hrvDetail,
  SleepDetailDisclosure,
  sleepScoreDetail,
  StressBreakdownCard,
  SupplementCoverageDisclosure,
  supplementIndex,
  Vo2Card,
} from "./health-supplements";
function formatSleepMinutes(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "Unavailable";
  const hours = Math.floor(value / 60);
  const minutes = value % 60;
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} m` : `${hours} h`;
  return `${minutes} m`;
}

function formatSleepRollupMinutesPerDay(value: number): string {
  if (!Number.isFinite(value)) return "Unavailable";
  const roundedMinutes = Math.round(value);
  const hours = Math.floor(roundedMinutes / 60);
  const minutes = roundedMinutes % 60;
  const duration =
    hours > 0
      ? minutes > 0
        ? `${hours} h ${minutes} m`
        : `${hours} h`
      : `${minutes} m`;
  return `${duration}/day`;
}

function healthAvailabilityLabel(
  availability: "complete" | "partial" | "missing",
): string {
  if (availability === "complete") return "Recorded coverage";
  if (availability === "partial") return "Partial source coverage";
  return "Source marked missing";
}

const DAILY_METRICS: Array<{
  title: string;
  unit: string;
  kind?: "line" | "bar";
  value: (day: HealthDashboardDay) => number | null;
  format?: (value: number) => string;
}> = [
  {
    title: "Sleep score",
    unit: "score",
    kind: "line",
    value: (day) => day.sleepScore,
    format: finiteNumberLabel,
  },
  { title: "Steps", unit: "steps", value: (day) => day.steps },
  {
    title: "Resting HR",
    unit: "bpm",
    kind: "line",
    value: (day) => day.restingHeartRate,
  },
  { title: "HRV", unit: "ms", kind: "line", value: (day) => day.hrvMs },
  {
    title: "Stress avg",
    unit: "score",
    kind: "line",
    value: (day) => day.stressAvg,
    format: finiteNumberLabel,
  },
  {
    title: "Intensity minutes",
    unit: "min",
    value: (day) => day.intensityMinutes,
  },
  ...SEPARATE_SLEEP_FIELDS.map(([label, field]) => ({
    title: `${label} sleep`,
    unit: "min",
    kind: "line" as const,
    value: (day: HealthDashboardDay) => day[field],
    format: formatSleepMinutes,
  })),
];

function DailyComparison({
  days,
  supplements,
  rangeEnd,
  onSelectRange,
  notice,
}: {
  days: HealthDashboardDay[];
  supplements?: HealthSupplements | null;
  rangeEnd: string | null;
  onSelectRange: (end: string) => void;
  notice: string;
}) {
  const range = dailyHealthRange(days, rangeEnd, localDate(new Date()));
  if (!range)
    return (
      <p className="health-empty-state">
        No eligible Daily records at or before today. Weekly and Monthly retain
        their imported rows.
      </p>
    );
  const label = (date: string) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    });
  const rangeLabel = `${label(range.start)} – ${label(range.end)}`;
  const slots = range.slots.map((slot) => ({
    ...slot,
    key: slot.date,
    label: label(slot.date),
  }));
  const extras = supplementIndex(supplements ?? null);
  const slotExtras = (key: string) => extras.get(key);
  const slotKeys = slots.map((slot) => ({ key: slot.key, label: slot.label }));
  return (
    <>
      <div
        className="health-daily-browser"
        aria-label="Browse seven-day comparisons"
      >
        <div>
          <p className="section-kicker">Seven individual calendar days</p>
          <h2 id="health-daily-range">{rangeLabel}</h2>
        </div>
        <div className="health-daily-actions">
          <button
            type="button"
            className="chrome-button"
            disabled={!range.canPrevious}
            onClick={() => onSelectRange(shiftHealthDate(range.end, -7))}
          >
            ← Previous 7 days
          </button>
          <button
            type="button"
            className="chrome-button"
            disabled={!range.canNext}
            onClick={() => onSelectRange(shiftHealthDate(range.end, 7))}
          >
            Next 7 days →
          </button>
          <button
            type="button"
            className="chrome-button"
            disabled={range.end === range.latest}
            onClick={() => onSelectRange(range.latest)}
          >
            Latest 7 days
          </button>
        </div>
      </div>
      <p className="helper-text" role="status" aria-live="polite">
        {notice ? `${notice} ` : ""}Showing {rangeLabel}.
      </p>
      {range.slots.every((slot) => !slot.record) ? (
        <p>No imported records in this range. Date gaps are not zero values.</p>
      ) : null}
      <p id="health-daily-help" className="helper-text">
        Seven daily source values, not weekly aggregates. Gaps are unavailable,
        not zero. Point to or focus a date below each chart for exact values.
        Recorded coverage does not imply full metric availability or finality.
        {slots.some((slot) => slot.isCurrentDay)
          ? " Today · in progress, not final."
          : ""}
      </p>
      <div
        className="health-daily-comparison"
        aria-describedby="health-daily-help"
      >
        <div className="health-rollup-grid">
          <DailyCaloriesChart
            days={slots.map((slot) => ({
              key: slot.key,
              label: slot.label,
              resting: slot.record?.restingCalories ?? null,
              active: slot.record?.activeCalories ?? null,
              recordedTotal: recordedTotalCalories(slot.record),
            }))}
          />
          <SleepStagesChart
            presentation="daily"
            formatDuration={formatSleepMinutes}
            points={slots.map((slot) => ({
              key: slot.key,
              label: slot.label,
              rem: slot.record?.sleepRemMinutes ?? null,
              deep: slot.record?.sleepDeepMinutes ?? null,
              light: slot.record?.sleepLightMinutes ?? null,
              recordedDuration: slot.record?.sleepMinutes ?? null,
            }))}
          />
          {DAILY_METRICS.map((metric) => (
            <HealthRollupChart
              key={metric.title}
              rollups={slots}
              presentation="daily"
              title={metric.title}
              unit={metric.unit}
              kind={metric.kind}
              metric={(slot) =>
                slot.record ? metric.value(slot.record) : null
              }
              formatValue={metric.format}
              pointDetail={
                metric.title === "HRV"
                  ? (slot) => slot.record?.hrvStatus ?? null
                  : undefined
              }
              readoutDetail={
                metric.title === "HRV"
                  ? (slot) => hrvDetail(slotExtras(slot.key))
                  : metric.title === "Sleep score"
                    ? (slot) => sleepScoreDetail(slotExtras(slot.key))
                    : undefined
              }
              band={
                metric.title === "HRV"
                  ? (slot) => hrvBand(slotExtras(slot.key))
                  : undefined
              }
              bandLabel="Garmin baseline range"
              emptyMessage="No recorded values for these dates."
            />
          ))}
          <StressBreakdownCard slots={slotKeys} index={extras} />
          <BodyBatteryCard slots={slotKeys} index={extras} />
          <Vo2Card
            slots={slotKeys}
            readings={(supplements?.vo2 ?? []).filter(
              (reading) =>
                reading.date >= range.start && reading.date <= range.end,
            )}
          />
        </div>
        <SleepDetailDisclosure slots={slotKeys} index={extras} />
        <SupplementCoverageDisclosure slots={slotKeys} index={extras} />
        <details className="health-daily-coverage">
          <summary>Source coverage and HRV status by date</summary>
          <ul>
            {slots.map((slot) => (
              <li
                key={slot.date}
                data-coverage={
                  slot.record?.availability ??
                  (slot.outsideLoaded ? "outside" : "missing-record")
                }
              >
                <time dateTime={slot.date}>{slot.label}</time>
                <span>
                  {slot.record
                    ? healthAvailabilityLabel(slot.record.availability)
                    : slot.outsideLoaded
                      ? "Outside loaded history"
                      : "No imported record"}
                </span>
                {slot.isCurrentDay ? (
                  <span>Today · in progress, not final</span>
                ) : null}
                {slot.record?.hrvStatus ? (
                  <span>HRV status: {slot.record.hrvStatus}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      </div>
      <p className="helper-text">
        Sleep stages and recorded duration are independent.{" "}
        {SLEEP_DETAIL_SOURCE_LIMITED} Intensity minutes: Daily Garmin health
        source only. Loaded history is bounded; older archive may exist.
      </p>
    </>
  );
}

export function HealthDashboardView({
  days,
  supplements,
  rangeEnd,
  onSelectRange,
  notice,
}: {
  days: HealthDashboardDay[];
  supplements?: HealthSupplements | null;
  rangeEnd: string | null;
  onSelectRange: (end: string) => void;
  notice: string;
}) {
  const [mode, setMode] = useState<HealthDashboardMode>("daily");
  const [rollupPage, setRollupPage] = useState(0);
  const rollupMode = mode === "daily" ? null : mode;
  const allRollups = rollupMode ? healthRollups(days, rollupMode) : [];
  const {
    rollups,
    page: clampedRollupPage,
    canBrowseOlder,
    canBrowseNewer,
    rangeLabel: rollupRangeLabel,
  } = healthRollupWindow(allRollups, rollupPage);
  const hasSeparateSleep = hasSeparateSleepRollup(rollups);

  if (rollupPage !== clampedRollupPage) setRollupPage(clampedRollupPage);

  return (
    <div className="health-dashboard-body">
      <div
        className="health-mode-controls"
        role="tablist"
        aria-label="Health time range"
      >
        {(["daily", "weekly", "monthly"] as const).map((item) => (
          <button
            key={item}
            type="button"
            className={`chrome-button ${mode === item ? "active" : ""}`}
            onClick={() => {
              if (item !== mode) setRollupPage(0);
              setMode(item);
            }}
            role="tab"
            id={`health-tab-${item}`}
            aria-controls="health-time-panel"
            tabIndex={mode === item ? 0 : -1}
            aria-selected={mode === item}
            onKeyDown={(event) => {
              const modes = ["daily", "weekly", "monthly"] as const;
              const offset =
                event.key === "ArrowRight"
                  ? 1
                  : event.key === "ArrowLeft"
                    ? -1
                    : 0;
              if (!offset && event.key !== "Home" && event.key !== "End")
                return;
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? 2
                    : (modes.indexOf(item) + offset + 3) % 3;
              setMode(modes[next]);
              setRollupPage(0);
              const tabs =
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                  '[role="tab"]',
                );
              tabs?.[next].focus();
            }}
          >
            {item[0].toUpperCase() + item.slice(1)}
          </button>
        ))}
      </div>

      <div
        id="health-time-panel"
        role="tabpanel"
        aria-labelledby={`health-tab-${mode}`}
      >
        {mode === "daily" ? (
          <DailyComparison
            days={days}
            supplements={supplements}
            rangeEnd={rangeEnd}
            onSelectRange={onSelectRange}
            notice={notice}
          />
        ) : (
          <div className="health-rollup-view">
            <div className="health-rollup-summary">
              <div>
                <h2>
                  {mode === "weekly"
                    ? "Weekly Health rollups"
                    : "Monthly Health rollups"}
                </h2>
                <p className="health-rollup-range">
                  Showing {rollupRangeLabel}
                </p>
              </div>
              <div
                className="health-rollup-browser"
                aria-label={`${mode} rollup period browser`}
              >
                <button
                  type="button"
                  className="chrome-button"
                  onClick={() => setRollupPage(clampedRollupPage + 1)}
                  disabled={!canBrowseOlder}
                >
                  ← Older periods
                </button>
                <button
                  type="button"
                  className="chrome-button"
                  onClick={() => setRollupPage(clampedRollupPage - 1)}
                  disabled={!canBrowseNewer}
                >
                  Newer periods →
                </button>
              </div>
            </div>
            <div className="health-rollup-grid">
              <SleepStagesChart
                presentation="rollup"
                formatDuration={formatSleepRollupMinutesPerDay}
                points={rollups.map((rollup) => ({
                  key: rollup.key,
                  label: rollup.label,
                  rem: rollup.sleepRemMinutes,
                  deep: rollup.sleepDeepMinutes,
                  light: rollup.sleepLightMinutes,
                  recordedDuration: rollup.sleepMinutes,
                }))}
              />
              <HealthRollupChart
                rollups={rollups}
                title="Sleep score avg"
                kind="line"
                unit="avg"
                metric={(rollup) => rollup.sleepScore}
                emptyMessage="Source sleep scores are unavailable for these periods."
              />
              {hasSeparateSleep
                ? SEPARATE_SLEEP_FIELDS.map(([label, field]) => (
                    <HealthRollupChart
                      key={field}
                      rollups={rollups}
                      title={`${label} sleep daily avg`}
                      kind="line"
                      unit="min"
                      metric={(rollup) => rollup[field]}
                      formatValue={formatSleepRollupMinutesPerDay}
                    />
                  ))
                : null}
              <HealthRollupChart
                rollups={rollups}
                title="Steps"
                unit="steps"
                metric={(rollup) => rollup.steps}
              />
              <HealthRollupChart
                rollups={rollups}
                title="Total calories"
                unit="kcal"
                metric={(rollup) => rollup.totalCalories}
              />
              <HealthRollupChart
                rollups={rollups}
                title="Intensity minutes"
                unit="min"
                metric={(rollup) => rollup.intensityMinutes}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
