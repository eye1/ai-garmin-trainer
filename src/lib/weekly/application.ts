import {
  addDays,
  PROGRESS_MAX_WEEKS,
  validWeek,
  weeklyCalendar,
  weekInterval,
} from "./calendar";
import { applyKpiChange, projectKpis, kpiPointsProjection } from "./kpis";
import { WeeklyValidationError as Rejection } from "./validation-error";
import type { KpiChange, KpiRead, KpiProgress } from "./kpi-contracts";
import type {
  WeeklyChange,
  WeeklyDocument,
  WeeklyProposal,
  WeeklyRead,
  WeeklyRecord,
  WeeklyStore,
  WeeklyTurn,
} from "./contracts";
import {
  TRAINING_PLAN_CONTENT_MAX_LENGTH,
  TRAINING_PLAN_TITLE_MAX_LENGTH,
} from "../training-plan/limits";

function renderWeeklyProposal(proposal: WeeklyProposal): string {
  return `## Weekly draft — not saved\nProposal: ${proposal.id}\nCalendar basis: ${proposal.timeZone}\n\n${proposal.changes.map((change) => `### ${change.kind === "plan" ? "Plan" : "Review"}: ${change.weekStart} – ${addDays(change.weekStart, 6)}\n${change.kind === "review" ? `As of: ${change.asOf}\n` : ""}Title: ${change.title}\n\n${change.contentMarkdown}`).join("\n\n---\n\n")}\n\nConfirm this exact proposal to save ${proposal.changes.length === 2 ? "both documents together" : "this document"}, or ask for changes. Nothing above has been saved as a weekly artifact.`;
}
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
  /** Whether a week has saved plan notes or saved KPI targets (the latestPlanWeek test). */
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
  function propose(
    changes: WeeklyChange[],
    turn: WeeklyTurn,
    snapshots: WeeklyRead[],
  ): WeeklyProposal {
    if (!changes.length)
      throw new Rejection(
        "invalid_weekly_bundle",
        "changes",
        "a proposal needs at least one change",
      );
    validateChanges(changes, turn);
    return store.transaction(() => {
      const expected: WeeklyProposal["expected"] = {};
      for (const change of changes) {
        const snapshot = snapshots.find(
          (s) => s.weekStart === change.weekStart,
        );
        if (!snapshot)
          throw new Rejection(
            "prior_complete_week_read_required",
            "changes.weekStart",
            `read ${change.weekStart} before proposing`,
          );
        const current = read(change.weekStart).record;
        if (JSON.stringify(current) !== JSON.stringify(snapshot.record))
          throw new Rejection(
            "week_changed_read_again",
            "changes.weekStart",
            `week ${change.weekStart} changed after it was read; read it again`,
          );
        expected[change.weekStart] = current?.revision ?? null;
      }
      store.invalidate(turn.conversationId);
      const proposal: WeeklyProposal = {
        id: newId(),
        conversationId: turn.conversationId,
        turnId: turn.turnId,
        assistantId: null,
        createdAt: clock().toISOString(),
        timeZone: turn.timeZone,
        changes,
        expected,
        applied: false,
      };
      store.saveProposal(proposal);
      return proposal;
    });
  }
  function bindDisplayed(
    turnId: string,
    conversationId: string,
    assistantId: string,
    text: string,
  ) {
    const proposal = store.pending(conversationId);
    if (
      proposal &&
      proposal.turnId === turnId &&
      text.includes(renderWeeklyProposal(proposal))
    ) {
      store.saveProposal({ ...proposal, assistantId });
    }
  }
  function pending(turn: WeeklyTurn): WeeklyProposal | null {
    const proposal = store.pending(turn.conversationId);
    if (
      !proposal ||
      proposal.applied ||
      !proposal.assistantId ||
      proposal.assistantId !== turn.previousAssistantId ||
      !store.messageExists(proposal.assistantId, turn.conversationId) ||
      !store.isCurrentTurn(turn) ||
      clock().getTime() - Date.parse(proposal.createdAt) > 86400000
    )
      return null;
    return proposal;
  }
  // Shared transaction body: direct writes never manufacture proposal authority.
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
  function readKpis(weekStart: string, setId?: string): KpiRead {
    if (!validWeek(weekStart))
      throw new Rejection(
        "invalid_week",
        "weekStart",
        "must be a Monday in YYYY-MM-DD form",
      );
    const read: KpiRead = {
      ...projectKpis(
        weekStart,
        store.readKpis(weekStart),
        setId,
        store.read(weekStart),
      ),
      measured: store.readMeasurements(weekStart),
    };
    const projected = { ...read, points: kpiPointsProjection(read) };
    // The existing complete-read budget includes additive measured/point
    // evidence too. Never turn a clipped object into write authority.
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
    return projected;
  }
  function latestRead(weekStart: string) {
    const header = readKpis(weekStart);
    return header.latestPlanSetId
      ? readKpis(weekStart, header.latestPlanSetId)
      : { ...header, sets: [], assessments: [], availableSets: [] };
  }
  /** maxWeeks is the caller's inclusive bound: the app Progress view allows
   * PROGRESS_MAX_WEEKS, while the trainer tool keeps its narrower limit. */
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
    validateChanges(changes, turn, kpiChanges.length > 0);
    return store.transaction(() => {
      if (!store.isCurrentTurn(turn))
        throw new Rejection(
          "weekly_turn_superseded",
          "turn",
          "a newer message replaced this turn, so nothing was saved",
        );
      for (const [index, change] of changes.entries()) {
        const snapshot = snapshots.find(
          (s) => s.weekStart === change.weekStart,
        );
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
      // Validate and stage structured writes inside the same synchronous
      // transaction as narrative. A later rejection rolls back signatures too.
      const structured = kpiChanges.map((change, index) => ({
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
          bundle ? `kpiChanges[${index}].` : "",
        ),
      }));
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
  function apply(id: string, turn: WeeklyTurn) {
    return store.transaction(() => {
      const proposal = pending(turn);
      if (!proposal || proposal.id !== id)
        throw new Rejection(
          "proposal_unavailable_or_already_applied",
          "proposal",
          "no matching pending proposal exists for this turn",
        );
      if (proposal.timeZone !== turn.timeZone)
        throw new Rejection(
          "calendar_changed_reconfirm",
          "proposal",
          "the calendar changed since the proposal; reconfirm",
        );
      validateChanges(proposal.changes, turn);
      for (const [week, revision] of Object.entries(proposal.expected)) {
        if ((store.read(week)?.revision ?? null) !== revision)
          throw new Rejection(
            "week_changed_reconfirm",
            "proposal",
            `week ${week} changed since the proposal; reconfirm`,
          );
      }
      const result = saveChanges(proposal.changes, proposal.timeZone);
      store.saveProposal({ ...proposal, applied: true });
      return result;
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
    propose,
    bindDisplayed,
    pending,
    apply,
    context,
  };
}
