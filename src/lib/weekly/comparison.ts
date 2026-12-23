import {
  addDays,
  COMPARISON_MAX_WEEKS,
  PROGRESS_PERIODS,
  progressPeriodRange,
  validTimeZone,
  validWeek,
  weeklyCalendar,
  weekInterval,
} from "./calendar";
import type {
  ComparisonGap,
  ComparisonRequest,
  ComparisonWeek,
  KpiComparison,
} from "./comparison-contracts";
import type { WeeklyStore } from "./contracts";
import type {
  KpiMeasurementExecution,
  KpiMeasurementRun,
  KpiMeasurementWindow,
  KpiRead,
  KpiRecipe,
  KpiSet,
  KpiWeekMeasurements,
} from "./kpi-contracts";
import { kpiScoredUnits, projectKpis } from "./kpis";
import { latestKpiScore } from "./kpi-scoring";
import { recipesFor } from "./measurements";
import { WeeklyValidationError } from "./validation-error";

const COMPARISON_MS = 20_000;
type Snapshot = {
  store: Pick<WeeklyStore, "read" | "readKpis" | "recipeVersions">;
  changed: () => boolean;
  close: () => void;
};

function windowFor(
  store: Snapshot["store"],
  weekStart: string,
  fallback: string,
) {
  const saved =
    store.readKpis(weekStart)?.timeZone ?? store.read(weekStart)?.timeZone;
  const timeZone = saved ?? fallback;
  const interval = weekInterval(weekStart, timeZone);
  const endMs = Date.parse(interval.until);
  return {
    window: {
      weekStart,
      timeZone,
      startMs: Date.parse(interval.from),
      endMs,
      asOfMs: endMs,
    },
    timeZoneFallback: !saved,
  };
}

function baselineFor(store: Snapshot["store"], weekStart: string) {
  const state = store.readKpis(weekStart);
  if (!state?.latestId || !state.sets.some(({ id }) => id === state.latestId))
    return null;
  const plan = projectKpis(
    weekStart,
    state,
    state.latestId,
    store.read(weekStart),
  );
  const set = latestKpiScore(plan).set;
  return plan.complete && set && set.origin !== "review-defined"
    ? { set, read: { ...plan, assessments: [] }, revision: state.revision }
    : null;
}

function compareWeek(
  base: KpiRead,
  set: KpiSet,
  recipes: KpiRecipe[],
  window: KpiMeasurementWindow,
  timeZoneFallback: boolean,
  run: KpiMeasurementRun | null,
): ComparisonWeek {
  const asOf = new Date(window.endMs).toISOString();
  const concepts = Object.fromEntries(
    recipes.flatMap(({ conceptId, version, tracks }) => {
      const outcome = run?.outcomes.find(
        (result) => result.conceptId === conceptId,
      );
      if (!run?.basis || !outcome || outcome.status === "failed") return [];
      const evidence = outcome.comparisonEvidence;
      const values = Object.fromEntries(
        Object.entries(outcome.values).flatMap<[string, number | null]>(
          ([key, value]) => {
            if (
              evidence?.knownEmpty &&
              outcome.status === "measured" &&
              (value === null || value === 0)
            )
              return [[key, null]];
            if (evidence?.recorded && typeof value === "number" && value > 0)
              return [[key, value]];
            return [];
          },
        ),
      );
      return [
        [
          conceptId,
          {
            success: {
              recipeVersion: version,
              status: outcome.status,
              values,
              signatures: Object.fromEntries(
                tracks.map(({ key, signature }) => [key, signature]),
              ),
              measuredAt: asOf,
              asOf,
              basis: run.basis,
            },
          },
        ],
      ];
    }),
  ) satisfies KpiWeekMeasurements["concepts"];
  const score = latestKpiScore({
    ...base,
    weekStart: window.weekStart,
    timeZone: window.timeZone,
    measured: {
      weekStart: window.weekStart,
      timeZone: window.timeZone,
      revision: "comparison",
      concepts,
    },
  });
  const gaps: ComparisonGap[] = [];
  let total = 0;
  let known = 0;
  for (const item of set.items) {
    for (const { trackKey } of kpiScoredUnits(item)) {
      const track = item.tracks.find(({ key }) => key === trackKey);
      const recipe = recipes.find(
        ({ conceptId, tracks }) =>
          conceptId === item.conceptId &&
          tracks.some(({ key }) => key === trackKey),
      );
      const outcome = run?.outcomes.find(
        ({ conceptId }) => conceptId === item.conceptId,
      );
      const points = score.tracks.find(
        ({ itemId, trackKey: key }) => itemId === item.id && key === trackKey,
      );
      const gap = (reason: ComparisonGap["reason"]) =>
        gaps.push({ label: item.label, track: trackKey, reason });
      if (item.availablePoints != null || !track?.pointsRule)
        gap("review_only");
      else if (track.requiresCondition) gap("qualification");
      else if (!recipe) gap("no_recipe");
      else if (!outcome || outcome.status === "failed" || !run?.basis)
        gap("execution_failed");
      else if (points?.source !== "automatic" || points.amount === null)
        gap("no_evidence");
      else {
        total += points.amount;
        known++;
        if (outcome.status === "incomplete") gap("incomplete");
      }
    }
  }
  const available = score.available!;
  return {
    weekStart: window.weekStart,
    timeZoneFallback,
    total: known ? total : null,
    percentage: known ? (total / available) * 100 : null,
    status: known
      ? gaps.length
        ? "partial"
        : "complete"
      : gaps.some(({ reason }) => reason === "execution_failed")
        ? "not_computed"
        : "unknown",
    gaps,
  };
}

export function createKpiComparison(
  open: () => Snapshot,
  execution: Pick<KpiMeasurementExecution, "run">,
  clock: () => Date = () => new Date(),
) {
  let running = false;
  return async (
    input: ComparisonRequest,
    signal?: AbortSignal,
  ): Promise<KpiComparison> => {
    const { period, from, through, timeZone } = input;
    if (!validTimeZone(timeZone) || !PROGRESS_PERIODS.includes(period))
      throw new WeeklyValidationError(
        "invalid_comparison_context",
        "period",
        "Select a Progress period and a valid time zone.",
      );
    const currentWeek = () => weeklyCalendar(clock(), timeZone).weekStart;
    const current = currentWeek();
    const visible = progressPeriodRange(period, current);
    if (
      typeof from !== "string" ||
      typeof through !== "string" ||
      !validWeek(from) ||
      !validWeek(through) ||
      from > through ||
      from < visible.from ||
      through >= visible.through ||
      through > addDays(from, 7 * (COMPARISON_MAX_WEEKS - 1))
    )
      throw new WeeklyValidationError(
        "invalid_comparison_range",
        "from",
        `Choose at most ${COMPARISON_MAX_WEEKS} completed weeks within the Progress period.`,
      );
    if (signal?.aborted) return { status: "cancelled" };
    if (running) return { status: "busy" };
    running = true;
    let snapshot: Snapshot | undefined;
    try {
      const deadline = performance.now() + COMPARISON_MS;
      snapshot = open();
      const { store, changed } = snapshot;
      const base = baselineFor(store, current);
      if (changed()) return { status: "superseded" };
      if (!base) return { status: "no_plan" };
      const { set, read, revision } = base;
      const available = latestKpiScore(read).available;
      if (!available || !Number.isFinite(available) || available < 0)
        return { status: "no_points" };
      const recipes = recipesFor(store, set).filter((recipe) => {
        const item = set.items.find(
          ({ conceptId }) => conceptId === recipe.conceptId,
        )!;
        return (
          item.availablePoints == null &&
          item.tracks.some(
            (track) =>
              typeof track.availablePoints === "number" &&
              track.pointsRule &&
              !track.requiresCondition &&
              recipe.tracks.some(({ key }) => key === track.key),
          )
        );
      });
      const weeks: ComparisonWeek[] = [];
      for (let week = from; week <= through; week = addDays(week, 7)) {
        if (signal?.aborted) return { status: "cancelled" };
        if (changed() || currentWeek() !== current)
          return { status: "superseded" };
        let result: ComparisonWeek = {
          weekStart: week,
          timeZoneFallback: false,
          status: "not_computed",
          total: null,
          percentage: null,
          gaps: [],
        };
        if (performance.now() < deadline) {
          const { window, timeZoneFallback } = windowFor(store, week, timeZone);
          const run =
            performance.now() < deadline && recipes.length
              ? await execution.run(recipes, window, { deadline, signal })
              : null;
          if (performance.now() < deadline)
            result = compareWeek(
              read,
              set,
              recipes,
              window,
              timeZoneFallback,
              run,
            );
        }
        weeks.push(result);
      }
      if (signal?.aborted) return { status: "cancelled" };
      if (changed() || currentWeek() !== current)
        return { status: "superseded" };
      return {
        status: "compared",
        baseline: {
          weekStart: current,
          setId: set.id,
          revision,
          savedAt: set.savedAt,
        },
        available,
        weeks,
      };
    } finally {
      try {
        snapshot?.close();
      } finally {
        running = false;
      }
    }
  };
}
