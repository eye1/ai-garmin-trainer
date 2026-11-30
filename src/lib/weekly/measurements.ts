import { addDays, validWeek, weekInterval, weeklyCalendar } from "./calendar";
import { projectKpis, requireOpenWeek } from "./kpis";
import { WeeklyValidationError } from "./validation-error";
import type { WeeklyStore, WeeklyTurn } from "./contracts";
import type {
  KpiConceptMeasurement,
  KpiMeasurementExecution,
  KpiMeasurementRun,
  KpiMeasurementWindow,
  KpiRead,
  KpiRecipe,
  KpiRecipeInput,
  KpiSet,
  KpiWeekMeasurements,
} from "./kpi-contracts";

/** Deliberate trainer history refresh shares the 12-week evidence bound. */
const MEASUREMENT_HISTORY_WEEKS = 12;
const MAX_QUEUED = 16;

export type MeasurementRefresh = {
  weekStart: string;
  status: "refreshed" | "no_plan" | "no_recipes" | "superseded";
  measured: KpiWeekMeasurements | null;
  failed: string[];
};

/** A default refresh preserves each week's outcome, including queue/executor errors. */
type RecentWeekRefresh =
  | MeasurementRefresh
  | {
      weekStart: string;
      status: "failed";
      measured: null;
      failed: string[];
    };
export type RecentMeasurementRefresh = {
  current: RecentWeekRefresh;
  previous: RecentWeekRefresh;
};

const signature = (track: KpiSet["items"][number]["tracks"][number]) =>
  JSON.stringify([track.kind, track.unit, track.meaning]);

function weekSet(store: WeeklyStore, weekStart: string): KpiSet | null {
  const state = store.readKpis(weekStart);
  const read = projectKpis(weekStart, state, undefined, store.read(weekStart));
  const id = read.latestPlanSetId;
  return state?.sets.find((set) => set.id === id) ?? null;
}

/** A recipe applies only where every track keeps its exact saved meaning. */
function applicable(recipe: KpiRecipe, set: KpiSet): boolean {
  const item = set.items.find((value) => value.conceptId === recipe.conceptId);
  return Boolean(
    item &&
    recipe.tracks.every((track) =>
      item.tracks.some(
        (value) =>
          value.key === track.key &&
          value.kind === "numeric" &&
          signature(value) === track.signature,
      ),
    ),
  );
}

/**
 * Per concept, the newest immutable version that applies to this week's own
 * latest set. Redefining one week never blanks another week's measurement.
 */
function recipesFor(store: WeeklyStore, set: KpiSet): KpiRecipe[] {
  const selected = new Map<string, KpiRecipe>();
  for (const recipe of store.recipeVersions())
    if (!selected.has(recipe.conceptId) && applicable(recipe, set))
      selected.set(recipe.conceptId, recipe);
  return [...selected.values()];
}

export function createKpiMeasurements(
  store: WeeklyStore,
  execution: KpiMeasurementExecution,
  clock: () => Date,
  newId: () => string,
) {
  let tail: Promise<unknown> = Promise.resolve();
  const waiting = new Map<string, Promise<MeasurementRefresh>>();

  function timeZoneOf(weekStart: string, fallback: string): string {
    return (
      store.readKpis(weekStart)?.timeZone ??
      store.read(weekStart)?.timeZone ??
      fallback
    );
  }
  function windowOf(weekStart: string, timeZone: string): KpiMeasurementWindow {
    const interval = weekInterval(weekStart, timeZone);
    const startMs = Date.parse(interval.from);
    const endMs = Math.max(
      startMs,
      Math.min(Date.parse(interval.until), clock().getTime()),
    );
    return { weekStart, timeZone, startMs, endMs, asOfMs: endMs };
  }
  function versions(recipes: KpiRecipe[]) {
    return JSON.stringify(recipes.map((r) => [r.conceptId, r.version]).sort());
  }

  /** Short conditional write: refuses when plan, recipes or imported data moved. */
  function publish(
    window: KpiMeasurementWindow,
    set: KpiSet,
    recipes: KpiRecipe[],
    run: KpiMeasurementRun,
    expectedVersions = versions(recipes),
  ): KpiWeekMeasurements | null {
    return store.transaction(() => {
      if (weekSet(store, window.weekStart)?.id !== set.id) return null;
      const current = recipesFor(store, set).filter((recipe) =>
        recipes.some((r) => r.conceptId === recipe.conceptId),
      );
      if (versions(current) !== expectedVersions) return null;
      if (!run.basis || execution.basis(window) !== run.basis) return null;
      const previous = store.readMeasurements(window.weekStart);
      const at = clock().toISOString();
      const concepts: Record<string, KpiConceptMeasurement> = {
        ...previous?.concepts,
      };
      for (const outcome of run.outcomes) {
        const recipe = recipes.find((r) => r.conceptId === outcome.conceptId)!;
        concepts[outcome.conceptId] =
          outcome.status === "failed"
            ? {
                ...concepts[outcome.conceptId],
                failure: {
                  recipeVersion: recipe.version,
                  reason: outcome.reason,
                  at,
                },
              }
            : {
                success: {
                  recipeVersion: recipe.version,
                  status: outcome.status,
                  values: outcome.values,
                  signatures: Object.fromEntries(
                    recipe.tracks.map((track) => [track.key, track.signature]),
                  ),
                  measuredAt: at,
                  asOf: new Date(window.asOfMs).toISOString(),
                  basis: run.basis,
                },
              };
      }
      const state: KpiWeekMeasurements = {
        weekStart: window.weekStart,
        timeZone: window.timeZone,
        revision: newId(),
        concepts,
      };
      store.saveMeasurements(state);
      return state;
    });
  }

  async function measure(
    weekStart: string,
    timeZone: string,
  ): Promise<MeasurementRefresh> {
    const set = weekSet(store, weekStart);
    if (!set)
      return { weekStart, status: "no_plan", measured: null, failed: [] };
    const recipes = recipesFor(store, set);
    if (!recipes.length)
      return { weekStart, status: "no_recipes", measured: null, failed: [] };
    const window = windowOf(weekStart, timeZoneOf(weekStart, timeZone));
    // One bounded retry when imported data changed during execution.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const run = await execution.run(recipes, window);
      const measured = publish(window, set, recipes, run);
      if (measured)
        return {
          weekStart,
          status: "refreshed",
          measured,
          failed: run.outcomes
            .filter((outcome) => outcome.status === "failed")
            .map((outcome) => outcome.conceptId),
        };
    }
    return { weekStart, status: "superseded", measured: null, failed: [] };
  }

  /** Serialized, coalescing queue: one execution at a time, one waiter per week. */
  function enqueue(weekStart: string, timeZone: string) {
    const key = `${weekStart}/${timeZone}`;
    const existing = waiting.get(key);
    if (existing) return existing;
    if (waiting.size >= MAX_QUEUED)
      return Promise.reject(
        new WeeklyValidationError(
          "measurement_refresh_busy",
          "weekStart",
          `${MAX_QUEUED} measurement refreshes are already queued; nothing was refreshed, retry shortly`,
        ),
      );
    const work = tail.then(() => {
      waiting.delete(key);
      return measure(weekStart, timeZone);
    });
    waiting.set(key, work);
    tail = work.catch(() => undefined);
    return work;
  }

  /** Default triggers refresh both weeks; explicit history stays single-week. */
  function refresh(timeZone: string): Promise<RecentMeasurementRefresh>;
  function refresh(
    timeZone: string,
    weekStart: string,
  ): Promise<MeasurementRefresh>;
  function refresh(timeZone: string, weekStart?: string) {
    const current = weeklyCalendar(clock(), timeZone).weekStart;
    if (weekStart !== undefined) {
      if (
        !validWeek(weekStart) ||
        weekStart > current ||
        weekStart < addDays(current, -7 * (MEASUREMENT_HISTORY_WEEKS - 1))
      )
        throw new WeeklyValidationError(
          "invalid_measurement_week",
          "weekStart",
          `must be a Monday from ${addDays(current, -7 * (MEASUREMENT_HISTORY_WEEKS - 1))} to the current week (${current})`,
        );
      return enqueue(weekStart, timeZone);
    }
    const independent = (week: string): Promise<RecentWeekRefresh> =>
      enqueue(week, timeZone).catch(() => ({
        weekStart: week,
        status: "failed",
        measured: null,
        failed: [],
      }));
    return Promise.all([
      independent(current),
      independent(addDays(current, -7)),
    ]).then(([current, previous]) => ({ current, previous }));
  }

  /**
   * Establish or revise reusable recipes for an open week (current, upcoming or
   * the unreviewed previous week). Each one must execute successfully on the
   * target and its preceding week through the bounded path before atomic
   * acceptance; only the target week then publishes from the same verified run.
   */
  async function saveRecipes(
    weekStart: string,
    inputs: KpiRecipeInput[],
    turn: WeeklyTurn,
    snapshots: KpiRead[],
  ) {
    if (
      !validWeek(weekStart) ||
      !inputs.length ||
      inputs.length > 6 ||
      new Set(inputs.map((input) => input.conceptId)).size !== inputs.length
    )
      throw new WeeklyValidationError(
        "invalid_recipe_bundle",
        !validWeek(weekStart) ? "weekStart" : "recipes",
        "weekStart must be a Monday and the bundle needs 1 to 6 recipes with distinct conceptIds",
      );
    const state = store.readKpis(weekStart);
    requireOpenWeek(
      weekStart,
      state,
      store.read(weekStart),
      clock(),
      turn.timeZone,
      {
        what: "recipes",
      },
    );
    const set = weekSet(store, weekStart);
    const read = snapshots
      .filter((value) => value.weekStart === weekStart)
      .at(-1);
    if (
      !set ||
      !read?.complete ||
      read.revision !== (state?.revision ?? null) ||
      !read.sets.some((value) => value.id === set.id)
    )
      throw new WeeklyValidationError(
        "prior_complete_kpi_read_required",
        "weekStart",
        `a complete KPI read of ${weekStart} showing its latest set, in an earlier step of this turn, is required before saving recipes`,
      );
    // Versions are global per concept; "unchanged" compares with the version
    // this week's own set measures with now.
    const latestVersions = store.currentRecipes();
    const inUse = recipesFor(store, set);
    const candidates: KpiRecipe[] = inputs.map((input) => {
      const item = set.items.find(
        (value) => value.conceptId === input.conceptId,
      );
      const tracks = input.tracks.map((key) =>
        item?.tracks.find(
          (track) => track.key === key && track.kind === "numeric",
        ),
      );
      if (
        !item ||
        !tracks.length ||
        new Set(input.tracks).size !== input.tracks.length ||
        tracks.some((track) => !track)
      )
        throw new WeeklyValidationError(
          "recipe_tracks_not_in_plan",
          `recipes[${inputs.indexOf(input)}]`,
          `concept "${input.conceptId}" must be in the latest set and every listed track must be a distinct numeric track of it`,
        );
      const latest = latestVersions.find(
        (r) => r.conceptId === input.conceptId,
      );
      return {
        conceptId: input.conceptId,
        version: (latest?.version ?? 0) + 1,
        sql: input.sql.trim(),
        tracks: tracks.map((track) => ({
          key: track!.key,
          signature: signature(track!),
        })),
        savedAt: clock().toISOString(),
      };
    });
    const changed = candidates.filter((candidate) => {
      const prior = inUse.find((r) => r.conceptId === candidate.conceptId);
      return (
        !prior ||
        prior.sql !== candidate.sql ||
        JSON.stringify(prior.tracks) !== JSON.stringify(candidate.tracks)
      );
    });
    const timeZone = timeZoneOf(weekStart, turn.timeZone);
    const target = windowOf(weekStart, timeZone);
    const previous = windowOf(addDays(weekStart, -7), timeZone);
    const verification = changed.length
      ? await execution.run(changed, target)
      : null;
    const prior = changed.length
      ? await execution.run(changed, previous)
      : null;
    const failures = [
      ...(verification?.outcomes ?? []),
      ...(prior?.outcomes ?? []),
    ].flatMap((outcome) =>
      outcome.status === "failed"
        ? [{ conceptId: outcome.conceptId, reason: outcome.reason }]
        : [],
    );
    if (failures.length)
      return { status: "refused" as const, failures, saved: [] };
    const saved = store.transaction(() => {
      if (!store.isCurrentTurn(turn))
        throw new WeeklyValidationError(
          "weekly_turn_superseded",
          "turn",
          "a newer message replaced this turn, so nothing was saved",
        );
      if ((store.readKpis(weekStart)?.revision ?? null) !== read.revision)
        throw new WeeklyValidationError(
          "week_changed_read_again",
          "weekStart",
          `week ${weekStart} changed after it was read; read it again`,
        );
      for (const recipe of changed) store.saveRecipe(recipe);
      return changed.map(({ conceptId, version }) => ({ conceptId, version }));
    });
    const measured =
      verification && changed.length
        ? publish(target, set, changed, verification, versions(changed))
        : null;
    return {
      status: "saved" as const,
      saved,
      unchanged: candidates.length - changed.length,
      verified: {
        [weekStart]: verification?.outcomes ?? [],
        [previous.weekStart]: prior?.outcomes ?? [],
      },
      measured: measured ?? null,
    };
  }

  return {
    refresh,
    saveRecipes,
    recipes: () => store.currentRecipes(),
  };
}
