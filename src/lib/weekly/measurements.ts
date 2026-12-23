import { acceptFailure } from "../diagnostics/accepted-failure";
import { addDays, validWeek, weekInterval, weeklyCalendar } from "./calendar";
import { projectKpis, requireOpenWeek } from "./kpis";
import { trackScoringInput } from "./kpi-scoring";
import { WeeklyValidationError } from "./validation-error";
import type { WeeklyStore, WeeklyTurn } from "./contracts";
import type { createWeekly } from "./application";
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

const MEASUREMENT_HISTORY_WEEKS = 12;
const MAX_QUEUED = 16;

export type MeasurementRefresh = {
  weekStart: string;
  status: "refreshed" | "no_plan" | "no_recipes" | "superseded";
  measured: KpiWeekMeasurements | null;
  failed: string[];
};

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

export function recipesFor(
  store: Pick<WeeklyStore, "recipeVersions">,
  set: KpiSet,
): KpiRecipe[] {
  const selected = new Map<string, KpiRecipe>();
  for (const recipe of store.recipeVersions(
    set.items.map((item) => item.conceptId),
  ))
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
      return saveRun(window, recipes, run);
    });
  }

  function saveRun(
    window: KpiMeasurementWindow,
    recipes: KpiRecipe[],
    run: KpiMeasurementRun,
  ) {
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
    tail = work.then(
      () => undefined,
      (error: unknown) => acceptFailure("caller-receives-failure", error),
    );
    return work;
  }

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
    const { changed } = prepareRecipes(set, inputs);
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
      unchanged: inputs.length - changed.length,
      verified: {
        [weekStart]: verification?.outcomes ?? [],
        [previous.weekStart]: prior?.outcomes ?? [],
      },
      measured: measured ?? null,
    };
  }

  function prepareRecipes(set: KpiSet, inputs: KpiRecipeInput[]) {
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
    return { changed, inUse, latestVersions };
  }

  async function saveLiveAdaptation(
    edit: NonNullable<
      ReturnType<ReturnType<typeof createWeekly>["prepareLiveAdaptation"]>
    >,
    inputs: KpiRecipeInput[],
  ) {
    const { weekStart, before, set, measured } = edit;
    if (
      inputs.length > 6 ||
      new Set(inputs.map((input) => input.conceptId)).size !== inputs.length
    )
      throw new WeeklyValidationError(
        "invalid_recipe_bundle",
        "recipes",
        "supply at most 6 recipes with distinct conceptIds",
      );
    const { changed, inUse, latestVersions } = prepareRecipes(set, inputs);
    const selected = new Map(inUse.map((recipe) => [recipe.conceptId, recipe]));
    const formerlyUsed = recipesFor(store, before);
    for (const recipe of changed) selected.set(recipe.conceptId, recipe);
    const affected = new Set(changed.map((recipe) => recipe.conceptId));
    for (const item of set.items) {
      const id = item.conceptId;
      const old = before.items.find((candidate) => candidate.conceptId === id);
      const oldRecipe = formerlyUsed.find((recipe) => recipe.conceptId === id);
      const recipe = selected.get(id);
      for (const track of item.tracks) {
        if (track.kind !== "numeric") continue;
        const prior = old?.tracks.find(
          (candidate) => candidate.key === track.key,
        );
        const wasMeasured =
          prior &&
          (oldRecipe?.tracks.some((entry) => entry.key === track.key) ||
            measured.concepts[id]?.success?.signatures[track.key] ===
              signature(prior));
        const scoringChanged =
          !prior ||
          JSON.stringify(trackScoringInput(prior)) !==
            JSON.stringify(trackScoringInput(track));
        if (scoringChanged && (track.pointsRule || wasMeasured))
          affected.add(id);
        if (
          (wasMeasured || (track.pointsRule && scoringChanged)) &&
          !recipe?.tracks.some((entry) => entry.key === track.key)
        )
          throw new WeeklyValidationError(
            "live_scoring_recipe_required",
            "recipes",
            `supply a compatible calculation for ${id}/${track.key} with this scoring edit`,
          );
      }
    }
    const recipes = [...affected].flatMap((id) => selected.get(id) ?? []);
    const relevant = new Set(set.items.map((item) => item.conceptId));
    const dependencies = (
      versionsByConcept: KpiRecipe[],
      applicableVersions: KpiRecipe[],
    ) =>
      `${versions(versionsByConcept.filter((recipe) => relevant.has(recipe.conceptId)))}/${versions(applicableVersions)}`;
    const expected = dependencies(latestVersions, inUse);
    const target = windowOf(weekStart, measured.timeZone);
    const previous = windowOf(addDays(weekStart, -7), measured.timeZone);
    const verify = async (window: KpiMeasurementWindow) => {
      if (!recipes.length) return null;
      const run = await execution.run(recipes, window);
      for (const recipe of recipes) {
        const outcome = run.outcomes.find(
          (result) => result.conceptId === recipe.conceptId,
        );
        if (!outcome || outcome.status === "failed")
          throw new WeeklyValidationError(
            "recipe_verification_failed",
            "recipes",
            `${recipe.conceptId} failed verification for ${window.weekStart}: ${outcome?.reason ?? "no result"}`,
          );
      }
      return run;
    };
    const observer = recipes.length ? execution.observeInputChanges?.() : null;
    try {
      const targetRun = await verify(target);
      const previousRun = await verify(previous);
      return store.transaction(() => {
        edit.assertCurrentTurn();
        if (
          dependencies(store.currentRecipes(), recipesFor(store, set)) !==
          expected
        )
          throw new WeeklyValidationError(
            "recipe_changed_read_again",
            "recipes",
            "a recipe version changed during verification; read the week again",
          );
        if (observer?.changed())
          throw new WeeklyValidationError(
            "measurement_basis_changed",
            "recipes",
            "local data changed during verification; read the week again",
          );
        for (const [window, run] of [
          [target, targetRun],
          [previous, previousRun],
        ] as const) {
          if (run && (!run.basis || execution.basis(window) !== run.basis))
            throw new WeeklyValidationError(
              "measurement_basis_changed",
              "recipes",
              `the imported evidence for ${window.weekStart} changed during verification; nothing was saved`,
            );
        }
        const saved = edit.commit();
        for (const recipe of changed) store.saveRecipe(recipe);
        if (targetRun) saveRun(target, recipes, targetRun);
        return {
          ...saved,
          verifiedScoringEdit: true,
          recipeVersions: changed.map(({ conceptId, version }) => ({
            conceptId,
            version,
          })),
          coverage:
            targetRun?.outcomes.flatMap((outcome) =>
              outcome.status === "failed"
                ? []
                : [
                    {
                      conceptId: outcome.conceptId,
                      status: outcome.status,
                      unknownTracks:
                        outcome.status === "incomplete"
                          ? Object.entries(outcome.values)
                              .filter(([, value]) => value === null)
                              .map(([key]) => key)
                          : [],
                    },
                  ],
            ) ?? [],
        };
      }, "immediate");
    } finally {
      observer?.close();
    }
  }

  return {
    refresh,
    saveRecipes,
    saveLiveAdaptation,
    recipes: () => store.currentRecipes(),
  };
}
