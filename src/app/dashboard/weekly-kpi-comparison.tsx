import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  addDays,
  COMPARISON_MAX_WEEKS,
  type ProgressPeriod,
} from "@/lib/weekly/calendar";
import type {
  ComparisonGap,
  ComparisonWeek,
  KpiComparison,
} from "@/lib/weekly/comparison-contracts";
import { kpiCutoff, kpiNumber } from "./weekly-kpi-scorecard";
import { readJsonResponse } from "./transport";

export const SAVED_SCORE = "Saved score";
export const COMPARISON_SCORE = "Today’s plan (comparison)";
type Compared = Extract<KpiComparison, { status: "compared" }>;
const statusLabel = {
  complete: "Supported",
  partial: "Partial",
  unknown: "Unknown",
  not_computed: "Not computed",
};
const gapLabel: Record<ComparisonGap["reason"], string> = {
  review_only: "Needs review",
  qualification: "Qualification not verified",
  no_recipe: "No matching calculation",
  no_evidence: "Insufficient recorded evidence",
  incomplete: "Incomplete evidence",
  execution_failed: "Calculation failed",
};

export function comparisonScore(week: ComparisonWeek, available: number) {
  return `${week.total === null ? `— / ${kpiNumber(available)} points` : `${kpiNumber(week.total)} / ${kpiNumber(available)} points · ${kpiNumber(week.percentage!)}%`} · ${statusLabel[week.status]}`;
}

function ComparisonStatus({
  baseline,
  weeks,
}: Pick<Compared, "baseline" | "weeks">) {
  const exceptions = (["partial", "unknown", "not_computed"] as const).flatMap(
    (status) => {
      const count = weeks.filter((week) => week.status === status).length;
      return count ? [`${count} ${statusLabel[status].toLowerCase()}`] : [];
    },
  );
  return (
    <p role="status" className="weekly-comparison-status">
      Today’s plan: week of {baseline.weekStart} · saved{" "}
      {kpiCutoff(baseline.savedAt)}.
      {exceptions.length ? ` ${exceptions.join(" · ")}.` : ""}
    </p>
  );
}

function ComparisonDetails({
  comparison,
  timeZone,
}: {
  comparison: Compared;
  timeZone: string;
}) {
  const { available, weeks } = comparison;
  return (
    <details className="weekly-comparison-details">
      <summary>Comparison week details</summary>
      {weeks.some(({ timeZoneFallback }) => timeZoneFallback) ? (
        <p>Weeks without a saved calendar use {timeZone}.</p>
      ) : null}
      <ul>
        {weeks.map((week) => (
          <li key={week.weekStart}>
            {week.weekStart}: {comparisonScore(week, available)}
            {week.gaps.length
              ? ` — ${week.gaps.map(({ label, track, reason }) => `${label}${track ? ` (${track})` : ""}: ${gapLabel[reason]}`).join("; ")}`
              : ""}
          </li>
        ))}
      </ul>
    </details>
  );
}

const messages = {
  no_plan: "No saved KPI plan for this week.",
  no_points: "This week’s plan has no available points to compare.",
  superseded: "The plan or local data changed. Run comparison again.",
  busy: "A comparison is still finishing. Try again shortly.",
  cancelled: "Comparison cancelled.",
  error: "Could not compare these weeks. Saved scores are unchanged.",
};

export function WeeklyKpiComparison({
  weeks,
  timeZone,
  period,
  measuring,
  run,
  children,
}: {
  weeks: string[];
  timeZone: string;
  period: ProgressPeriod;
  measuring: boolean;
  run: (work: Promise<unknown>) => void;
  children: (result: Compared | null) => ReactNode;
}) {
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState(() =>
    weeks.length <= COMPARISON_MAX_WEEKS
      ? { from: weeks[0] ?? "", through: weeks.at(-1) ?? "" }
      : { from: "", through: "" },
  );
  const [result, setResult] = useState<
    KpiComparison | { status: "error" | "running" } | null
  >(null);
  const endChoices = range.from
    ? weeks.slice(
        weeks.indexOf(range.from),
        weeks.indexOf(range.from) + COMPARISON_MAX_WEEKS,
      )
    : [];
  const ready = endChoices.includes(range.through);
  const compared = result?.status === "compared" ? result : null;

  function cancel() {
    active.current?.abort();
    active.current = null;
    setResult(null);
  }
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );

  async function compare() {
    if (!ready || measuring || active.current) return;
    const owner = new AbortController();
    active.current = owner;
    setResult({ status: "running" });
    try {
      const data = await readJsonResponse<KpiComparison>(
        await fetch("/api/weekly/comparison", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-outbeat-compare": "1",
          },
          body: JSON.stringify({ ...range, period, timeZone }),
          signal: owner.signal,
        }),
      );
      if (active.current === owner) setResult(data);
    } catch {
      if (active.current === owner) setResult({ status: "error" });
    } finally {
      if (active.current === owner) active.current = null;
    }
  }

  return (
    <>
      {weeks.length ? (
        <div className="weekly-comparison">
          <button
            type="button"
            className="chrome-button"
            ref={toggle}
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => {
              if (open) cancel();
              setOpen(!open);
            }}
          >
            Compare using today’s rules
          </button>
          <div id={panelId} hidden={!open}>
            <div className="weekly-progress-controls weekly-comparison-controls">
              <label>
                First week of
                <select
                  value={range.from}
                  onChange={(event) => {
                    cancel();
                    const from = event.currentTarget.value;
                    const start = weeks.indexOf(from);
                    setRange({
                      from,
                      through:
                        start >= 0 &&
                        weeks
                          .slice(start, start + COMPARISON_MAX_WEEKS)
                          .includes(range.through)
                          ? range.through
                          : "",
                    });
                  }}
                >
                  <option value="">Choose week</option>
                  {weeks.map((week) => (
                    <option key={week}>{week}</option>
                  ))}
                </select>
              </label>
              <label>
                Last week of
                <select
                  value={range.through}
                  disabled={!range.from}
                  onChange={(event) => {
                    cancel();
                    setRange({ ...range, through: event.currentTarget.value });
                  }}
                >
                  <option value="">Choose week</option>
                  {endChoices.map((week) => (
                    <option key={week}>{week}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="chrome-button"
                disabled={!ready || measuring || result?.status === "running"}
                onClick={() => run(compare())}
              >
                Run comparison
              </button>
              <button
                type="button"
                className="chrome-button"
                onClick={() => {
                  cancel();
                  setOpen(false);
                  toggle.current?.focus();
                }}
              >
                Clear
              </button>
            </div>
            <p className="training-plan-meta">
              {ready
                ? `${range.from} through ${addDays(range.through, 6)}`
                : `Choose up to ${COMPARISON_MAX_WEEKS} completed weeks.`}
            </p>
            {result?.status === "compared" ? (
              <ComparisonStatus
                baseline={result.baseline}
                weeks={result.weeks}
              />
            ) : result ? (
              <p role="status">
                {result.status === "running"
                  ? "Comparing completed weeks…"
                  : messages[result.status]}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      {children(compared)}
      {compared ? (
        <ComparisonDetails comparison={compared} timeZone={timeZone} />
      ) : null}
    </>
  );
}
