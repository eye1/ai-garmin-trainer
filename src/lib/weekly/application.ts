import {
  addDays,
  PROGRESS_MAX_WEEKS,
  validWeek,
  weeklyCalendar,
  weekInterval,
} from "./calendar";
import { applyKpiChange, projectKpis, requireOpenWeek } from "./kpis";
import { kpiPointsProjection, setScoringInput } from "./kpi-scoring";
import { WeeklyValidationError as Rejection } from "./validation-error";
import type { KpiChange, KpiRead, KpiProgress } from "./kpi-contracts";
import type {
  WeeklyChange,
  WeeklyDocument,
  WeeklyRead,
  WeeklyRecord,
  WeeklyStore,
  WeeklyTurn,
} from "./contracts";
import {
  TRAINING_PLAN_CONTENT_MAX_LENGTH,
  TRAINING_PLAN_TITLE_MAX_LENGTH,
} from "../training-plan/limits";

export function createWeekly(
  store: WeeklyStore,
  clock: () => Date,
  newId: () => string,
) {
  function read(weekStart: string): WeeklyRead {
    if (!validWeek(weekStart))
      throw new Rejection(
        "invalid_week",
        "weekStart",
        "must be a Monday in YYYY-MM-DD form",
      );
    const record = store.read(weekStart);
    return { weekStart, record };
  }
  function hasPlan(weekStart: string): boolean {
    if (!validWeek(weekStart))
      throw new Rejection(
        "invalid_week",
        "weekStart",
        "must be a Monday in YYYY-MM-DD form",
      );
    return Boolean(
      store.read(weekStart)?.latest || store.readKpis(weekStart)?.latestId,
    );
  }
  function history(before: string, limit = 12) {
    if (
      !validWeek(before) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 12
    )
      throw new Rejection(
        "invalid_history_page",
        "before",
        "needs a valid Monday and a limit between 1 and 12",
      );
    const items = store.history(before, limit + 1);
    return {
      items: items.slice(0, limit),
      next: items.length > limit ? items[limit - 1].weekStart : null,
    };
  }
  function validateChanges(
    changes: WeeklyChange[],
    turn: WeeklyTurn,
    allowEmpty = false,
  ) {
    const now = clock();
    const calendar = weeklyCalendar(now, turn.timeZone);
    if (
      (!allowEmpty && changes.length < 1) ||
      changes.length > 2 ||
      new Set(changes.map((c) => c.kind)).size !== changes.length
    )
      throw new Rejection(
        "invalid_weekly_bundle",
        "changes",
        "a bundle holds at most one plan and one review (at least one change unless kpiChanges are supplied)",
      );
    for (const [index, change] of changes.entries()) {
      const at = `changes[${index}]`;
      if (!validWeek(change.weekStart))
        throw new Rejection(
          "invalid_week",
          `${at}.weekStart`,
          "must be a Monday in YYYY-MM-DD form",
        );
      if (
        !change.title.trim() ||
        change.title.length > TRAINING_PLAN_TITLE_MAX_LENGTH
      )
        throw new Rejection(
          "invalid_document",
          `${at}.title`,
          `must be non-blank text of at most ${TRAINING_PLAN_TITLE_MAX_LENGTH} characters`,
        );
      if (
        !change.contentMarkdown.trim() ||
        change.contentMarkdown.length > TRAINING_PLAN_CONTENT_MAX_LENGTH
      )
        throw new Rejection(
          "invalid_document",
          `${at}.contentMarkdown`,
          `must be non-blank text of at most ${TRAINING_PLAN_CONTENT_MAX_LENGTH} characters`,
        );
      if (
        change.kind === "plan" &&
        ![calendar.weekStart, calendar.upcoming].includes(change.weekStart)
      )
        throw new Rejection(
          "historical_or_distant_plan_read_only",
          `${at}.weekStart`,
          `a narrative plan can change only for the current week (${calendar.weekStart}) or the upcoming week (${calendar.upcoming}); ${change.weekStart} is read-only`,
        );
      if (change.kind === "review") {
        const asOf = change.asOf ? Date.parse(change.asOf) : NaN;
        const from = Date.parse(
          weekInterval(change.weekStart, turn.timeZone).from,
        );
        if (!Number.isFinite(asOf))
          throw new Rejection(
            "invalid_review_cutoff",
            `${at}.asOf`,
            "a review needs an ISO UTC asOf date-time",
          );
        if (asOf > now.getTime() || asOf < from)
          throw new Rejection(
            "invalid_review_cutoff",
            `${at}.asOf`,
            `must lie between the start of the week (${new Date(from).toISOString()}) and now (${now.toISOString()})`,
          );
      }
    }
  }
  function saveChanges(changes: WeeklyChange[], timeZone: string) {
    const reviewedRevisions = new Map(
      changes.map((change) => [
        change.weekStart,
        store.read(change.weekStart)?.latest?.revision ?? null,
      ]),
    );
    const saved: string[] = [];
    for (const change of changes) {
      const current = store.read(change.weekStart);
      const document: WeeklyDocument = {
        title: change.title,
        contentMarkdown: change.contentMarkdown,
        revision: newId(),
        savedAt: clock().toISOString(),
      };
      const record: WeeklyRecord = current ?? {
        weekStart: change.weekStart,
        timeZone,
        revision: newId(),
        original: null,
        latest: null,
        review: null,
      };
      if (change.kind === "plan") {
        record.original ??= document;
        record.latest = document;
      } else
        record.review = {
          ...document,
          asOf: change.asOf!,
          planRevision: reviewedRevisions.get(change.weekStart) ?? null,
        };
      record.revision = newId();
      store.save(record);
      saved.push(record.weekStart);
    }
    return {
      saved,
      targets: changes.map(({ weekStart, kind }) => ({ weekStart, kind })),
      status: "saved" as const,
    };
  }
  function readKpis(
    weekStart: string,
    setId?: string,
    includePresentation = true,
  ): KpiRead {
    if (!validWeek(weekStart))
      throw new Rejection(
        "invalid_week",
        "weekStart",
        "must be a Monday in YYYY-MM-DD form",
      );
    const state = store.readKpis(weekStart);
    const read: KpiRead = {
      ...projectKpis(weekStart, state, setId, store.read(weekStart)),
      measured: store.readMeasurements(weekStart),
    };
    const projected = { ...read, points: kpiPointsProjection(read) };
    if (JSON.stringify(projected).length > 60000) {
      const incomplete: KpiRead = {
        ...read,
        complete: false,
        sets: [],
        assessments: [],
        measured: null,
        narrowToSetIds: read.narrowToSetIds ?? read.sets.map((set) => set.id),
      };
      return { ...incomplete, points: kpiPointsProjection(incomplete) };
    }
    const presentation =
      includePresentation &&
      read.complete &&
      state?.presentations?.find(
        (entry) => entry.setId === (setId ?? read.latestPlanSetId),
      );
    return presentation ? { ...projected, presentation } : projected;
  }
  function latestRead(weekStart: string) {
    const header = readKpis(weekStart, undefined, false);
    return header.latestPlanSetId
      ? readKpis(weekStart, header.latestPlanSetId, false)
      : { ...header, sets: [], assessments: [], availableSets: [] };
  }
  function progress(
    from: string,
    through: string,
    maxWeeks: number,
  ): KpiProgress {
    if (
      !validWeek(from) ||
      !validWeek(through) ||
      from > through ||
      !Number.isInteger(maxWeeks) ||
      maxWeeks < 1 ||
      maxWeeks > PROGRESS_MAX_WEEKS ||
      through > addDays(from, 7 * (maxWeeks - 1))
    )
      throw new Rejection(
        "invalid_progress_range",
        "from",
        `from and through must be Mondays, from <= through, spanning at most ${maxWeeks} weeks`,
      );
    const weeks: KpiProgress["weeks"] = [];
    for (let week = from; week <= through; week = addDays(week, 7))
      weeks.push({ weekStart: week, kpis: latestRead(week) });
    const latest = store.latestPlanWeek();
    const latestPlan = latest ? latestRead(latest) : null;
    const concepts = new Set(
      latestPlan?.sets.flatMap((set) => set.items.map((i) => i.conceptId)),
    );
    return {
      from,
      through,
      weeks,
      latestPlan,
      recipes: store
        .currentRecipes()
        .filter((recipe) => concepts.has(recipe.conceptId)),
    };
  }
  function requireDocumentReads(
    changes: WeeklyChange[],
    snapshots: WeeklyRead[],
  ) {
    for (const [index, change] of changes.entries()) {
      const snapshot = snapshots.find((s) => s.weekStart === change.weekStart);
      if (!snapshot)
        throw new Rejection(
          "prior_complete_week_read_required",
          `changes[${index}].weekStart`,
          `read ${change.weekStart} with getWeeklyPlan in an earlier step of this turn before saving`,
        );
      if (
        JSON.stringify(read(change.weekStart).record) !==
        JSON.stringify(snapshot.record)
      )
        throw new Rejection(
          "week_changed_read_again",
          `changes[${index}].weekStart`,
          `week ${change.weekStart} changed after it was read; read it again`,
        );
    }
  }
  function requireCurrentTurn(turn: WeeklyTurn) {
    if (!store.isCurrentTurn(turn))
      throw new Rejection(
        "weekly_turn_superseded",
        "turn",
        "a newer message replaced this turn, so nothing was saved",
      );
  }
  function prepareLiveAdaptation(
    changes: WeeklyChange[],
    turn: WeeklyTurn,
    snapshots: WeeklyRead[],
    kpiChanges: KpiChange[],
    kpiSnapshots: KpiRead[],
    hasRecipes: boolean,
    bundle: boolean,
  ) {
    const calendar = weeklyCalendar(clock(), turn.timeZone);
    const eligible = [calendar.weekStart, addDays(calendar.weekStart, -7)];
    const live = kpiChanges.find((change) => {
      if (
        !eligible.includes(change.weekStart) ||
        change.commitment?.origin !== "adaptation"
      )
        return false;
      const state = store.readKpis(change.weekStart);
      const prior = state?.sets.find((set) => set.id === state.latestId);
      return (
        prior &&
        store.readMeasurements(change.weekStart) &&
        (hasRecipes ||
          setScoringInput(prior.items) !==
            setScoringInput(change.commitment.items))
      );
    });
    if (!live && !hasRecipes) return null;
    const mixedPresentationIndex = kpiChanges.findIndex(
      ({ presentation, commitment, assessments }) =>
        presentation &&
        (Boolean(assessments?.length) || (bundle && !commitment)),
    );
    if (mixedPresentationIndex >= 0)
      throw new Rejection(
        "mixed_kpi_presentation_change",
        `${bundle ? `kpiChanges[${mixedPresentationIndex}].` : ""}presentation`,
        kpiChanges[mixedPresentationIndex].assessments?.length
          ? "presentation cannot be combined with assessments"
          : "in saveWeeklyDocuments, presentation is only allowed alongside a commitment; use saveWeeklyKpis for presentation-only edits",
      );
    if (
      !live ||
      kpiChanges.length !== 1 ||
      live.assessments?.length ||
      changes.length > 1 ||
      changes.some(
        (change) =>
          change.weekStart !== live.weekStart || change.kind !== "plan",
      )
    )
      throw new Rejection(
        "invalid_live_scoring_bundle",
        bundle ? "kpiChanges" : "commitment",
        "verified scoring edits need one established live-scored week and no review, assessment or other week",
      );
    const { weekStart } = live;
    validateChanges(changes, turn, true);
    requireCurrentTurn(turn);
    requireDocumentReads(changes, snapshots);
    const record = store.read(weekStart);
    const current = store.readKpis(weekStart)!;
    const registrations: Parameters<WeeklyStore["registerTrack"]>[] = [];
    const path = bundle ? "kpiChanges[0]." : "";
    const candidate = applyKpiChange(
      live,
      current,
      record,
      turn,
      kpiSnapshots,
      clock(),
      newId,
      (...track) => registrations.push(track),
      path,
    );
    const before = current.sets.find((set) => set.id === current.latestId)!;
    const set = candidate.sets.find(
      (value) => value.id === candidate.latestId,
    )!;
    const measured = store.readMeasurements(weekStart)!;
    return {
      weekStart,
      before,
      set,
      measured,
      assertCurrentTurn: () => requireCurrentTurn(turn),
      commit() {
        validateChanges(changes, turn, true);
        requireOpenWeek(weekStart, current, record, clock(), turn.timeZone, {
          what: "plans",
          origin: "adaptation",
        });
        if (live.presentation)
          requireOpenWeek(
            weekStart,
            current,
            record,
            clock(),
            turn.timeZone,
            { what: "presentation" },
            (field) => `${path}${field}`,
          );
        if (
          (store.read(weekStart)?.revision ?? null) !==
            (record?.revision ?? null) ||
          store.readKpis(weekStart)?.revision !== current.revision ||
          store.readMeasurements(weekStart)?.revision !== measured.revision
        )
          throw new Rejection(
            "week_changed_read_again",
            `${path}weekStart`,
            "the week or its saved measurements changed during verification; read the week again",
          );
        for (const [concept, key, signature] of registrations) {
          try {
            store.registerTrack(concept, key, signature);
          } catch (error) {
            if (!(error instanceof Rejection)) throw error;
            const itemIndex = set.items.findIndex(
              (item) => item.conceptId === concept,
            );
            const trackIndex = set.items[itemIndex].tracks.findIndex(
              (track) => track.key === key,
            );
            throw new Rejection(
              error.code,
              `${path}commitment.items[${itemIndex}].tracks[${trackIndex}]`,
              error.rule,
            );
          }
        }
        const result = saveChanges(changes, turn.timeZone);
        set.planRevision = store.read(weekStart)?.latest?.revision ?? null;
        store.saveKpis(weekStart, candidate);
        return {
          ...result,
          saved: [weekStart],
          kpiTargets: [{ weekStart, revision: candidate.revision }],
        };
      },
    };
  }
  function saveKpis(change: KpiChange, turn: WeeklyTurn, snapshots: KpiRead[]) {
    return save([], turn, [], [change], snapshots, false);
  }
  function save(
    changes: WeeklyChange[],
    turn: WeeklyTurn,
    snapshots: WeeklyRead[],
    kpiChanges: KpiChange[] = [],
    kpiSnapshots: KpiRead[] = [],
    bundle = true,
  ) {
    if (
      (!changes.length && !kpiChanges.length) ||
      kpiChanges.length > 2 ||
      new Set(kpiChanges.map((c) => c.weekStart)).size !== kpiChanges.length ||
      new Set([...changes, ...kpiChanges].map((c) => c.weekStart)).size > 2
    )
      throw new Rejection(
        "invalid_weekly_bundle",
        "kpiChanges",
        "a bundle needs at least one change, at most two KPI changes for distinct weeks, and at most two distinct weeks overall",
      );
    const standalonePresentationIndex = bundle
      ? kpiChanges.findIndex(
          ({ presentation, commitment }) => presentation && !commitment,
        )
      : -1;
    if (standalonePresentationIndex >= 0)
      throw new Rejection(
        "mixed_kpi_presentation_change",
        `kpiChanges[${standalonePresentationIndex}].presentation`,
        "in saveWeeklyDocuments, presentation is only allowed alongside a commitment; use saveWeeklyKpis for presentation-only edits",
      );
    validateChanges(changes, turn, kpiChanges.length > 0);
    return store.transaction(() => {
      requireCurrentTurn(turn);
      requireDocumentReads(changes, snapshots);
      const structured = kpiChanges.map((change, index) => {
        const prefix = bundle ? `kpiChanges[${index}].` : "";
        if (
          change.presentation &&
          changes.some(
            (doc) =>
              doc.weekStart === change.weekStart && doc.kind === "review",
          )
        )
          throw new Rejection(
            "kpi_presentation_week_reviewed",
            `${prefix}weekStart`,
            "a saved review closes this week's presentation",
          );
        return {
          weekStart: change.weekStart,
          state: applyKpiChange(
            change,
            store.readKpis(change.weekStart),
            store.read(change.weekStart),
            turn,
            kpiSnapshots,
            clock(),
            newId,
            store.registerTrack,
            prefix,
          ),
        };
      });
      const result = saveChanges(changes, turn.timeZone);
      for (const { weekStart, state } of structured) {
        const commitment = kpiChanges.find(
          (change) => change.weekStart === weekStart,
        )?.commitment;
        if (commitment) {
          const id =
            commitment.origin === "review-defined"
              ? state.reviewDefinedId
              : state.latestId;
          const set = state.sets.find((value) => value.id === id);
          if (set)
            set.planRevision = store.read(weekStart)?.latest?.revision ?? null;
        }
        store.saveKpis(weekStart, state);
      }
      return {
        ...result,
        saved: [
          ...new Set([...result.saved, ...structured.map((s) => s.weekStart)]),
        ],
        kpiTargets: structured.map(({ weekStart, state }) => ({
          weekStart,
          revision: state.revision,
        })),
      };
    });
  }
  function context(turn: WeeklyTurn) {
    const calendar = weeklyCalendar(clock(), turn.timeZone);
    const current = store.read(calendar.weekStart);
    const upcoming = store.read(calendar.upcoming);
    return {
      calendar,
      latestPlanWeek: store.latestPlanWeek(),
      currentPlan: Boolean(current?.latest),
      currentReview: Boolean(current?.review),
      upcomingPlan: Boolean(upcoming?.latest),
      currentKpis: Boolean(store.readKpis(calendar.weekStart)?.latestId),
      currentAssessment: Boolean(
        store.readKpis(calendar.weekStart)?.assessments.length,
      ),
      previousReview: Boolean(
        store.read(addDays(calendar.weekStart, -7))?.review,
      ),
    };
  }
  return {
    read,
    hasPlan,
    history,
    readKpis,
    progress,
    saveKpis,
    save,
    prepareLiveAdaptation,
    context,
  };
}
