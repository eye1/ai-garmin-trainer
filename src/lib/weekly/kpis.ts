import { addDays, validWeek, weekInterval, weeklyCalendar } from "./calendar";
import { WeeklyValidationError } from "./validation-error";
import type { WeeklyRecord, WeeklyTurn } from "./contracts";
import type {
  KpiAssessmentInput,
  KpiChange,
  KpiEvidence,
  KpiRead,
  KpiSetInput,
  KpiSet,
  KpiTrack,
  KpiPointsProjection,
  WeeklyKpis,
} from "./kpi-contracts";

function requireValid(
  condition: unknown,
  path: string,
  rule: string,
  code = "invalid_kpi_content",
): asserts condition {
  if (!condition) throw new WeeklyValidationError(code, path, rule);
}
const ID_RULE =
  'must be 1-80 characters of letters, digits, "_" or "-", starting with a letter or digit';
function text(value: unknown, max = 800, empty = false): value is string {
  return (
    typeof value === "string" &&
    (empty || value.trim().length > 0) &&
    value.length <= max
  );
}
function textRule(max: number, empty = false) {
  return `must be ${empty ? "" : "non-blank "}text of at most ${max} characters`;
}
function optionalText(value: unknown, empty = false): boolean {
  return value === undefined || text(value, 800, empty);
}
function id(value: unknown): value is string {
  return (
    typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value)
  );
}
function points(value: unknown): boolean {
  return (
    value === null ||
    (typeof value === "number" && Number.isFinite(value) && value >= 0)
  );
}
const POINTS_RULE = "must be null or a finite number of at least 0";
function repeatedIndex(values: string[]): number {
  const seen = new Set<string>();
  for (const [index, value] of values.entries()) {
    if (seen.has(value)) return index;
    seen.add(value);
  }
  return -1;
}
/** Identify the first repeated value by its own path, never as a bare failure. */
function requireUnique(
  values: string[],
  path: (index: number) => string,
  what: string,
  code = "invalid_kpi_content",
) {
  const index = repeatedIndex(values);
  requireValid(
    index < 0,
    path(Math.max(index, 0)),
    `${what} must be unique; "${values[Math.max(index, 0)]}" repeats`,
    code,
  );
}
function evidence(value: KpiEvidence, path: string) {
  requireValid(
    value &&
      [
        "garmin",
        "user-report",
        "model-interpretation",
        "recorded-source",
      ].includes(value.origin),
    `${path}.origin`,
    'must be "garmin", "user-report", "model-interpretation" or "recorded-source"',
  );
  requireValid(
    Array.isArray(value.references) && value.references.length <= 8,
    `${path}.references`,
    "must be a list of at most 8 references",
  );
  for (const [index, reference] of value.references.entries())
    requireValid(
      text(reference, 160),
      `${path}.references[${index}]`,
      textRule(160),
    );
  requireValid(
    optionalText(value.qualification),
    `${path}.qualification`,
    `when present ${textRule(800)}`,
  );
  requireValid(
    optionalText(value.limitations, true),
    `${path}.limitations`,
    `when present ${textRule(800, true)}`,
  );
}
export function validateKpiSet(set: KpiSetInput) {
  validateSet(set, "commitment");
}
function validateSet(set: KpiSetInput, path: string) {
  requireValid(
    set && ["planned", "adaptation", "review-defined"].includes(set.origin),
    `${path}.origin`,
    'must be "planned", "adaptation" or "review-defined"',
  );
  requireValid(
    optionalText(set.provenance),
    `${path}.provenance`,
    `when present ${textRule(800)}`,
  );
  requireValid(
    Array.isArray(set.items) && set.items.length > 0 && set.items.length <= 12,
    `${path}.items`,
    `must contain 1 to 12 items (got ${Array.isArray(set.items) ? set.items.length : "none"})`,
  );
  requireUnique(
    set.items.map((i) => i.id),
    (index) => `${path}.items[${index}].id`,
    "item ids",
  );
  requireUnique(
    set.items.map((i) => i.conceptId),
    (index) => `${path}.items[${index}].conceptId`,
    "item concept ids",
  );
  for (const [itemIndex, item] of set.items.entries()) {
    const at = `${path}.items[${itemIndex}]`;
    requireValid(id(item.id), `${at}.id`, ID_RULE);
    requireValid(id(item.conceptId), `${at}.conceptId`, ID_RULE);
    requireValid(text(item.label, 160), `${at}.label`, textRule(160));
    for (const field of [
      "definition",
      "selection",
      "evidenceRequired",
    ] as const)
      requireValid(
        optionalText(item[field]),
        `${at}.${field}`,
        `when present ${textRule(800)}`,
      );
    // Scoring prose is optional even on scored tracks. Empty optional text
    // carries no rubric, just like omission; the tool schema permits it.
    requireValid(
      optionalText(item.scoring, true),
      `${at}.scoring`,
      `when present ${textRule(800, true)}`,
    );
    requireValid(
      !("availablePoints" in item) || item.availablePoints == null,
      `${at}.availablePoints`,
      "item-level point pools are not supported; give each numeric track its own availablePoints",
      "kpi_item_pool_unsupported",
    );
    requireValid(
      Array.isArray(item.tracks) &&
        item.tracks.length > 0 &&
        item.tracks.length <= 3,
      `${at}.tracks`,
      `must contain 1 to 3 tracks (got ${Array.isArray(item.tracks) ? item.tracks.length : "none"})`,
    );
    requireUnique(
      item.tracks.map((t) => t.key),
      (index) => `${at}.tracks[${index}].key`,
      "track keys within an item",
    );
    for (const [trackIndex, track] of item.tracks.entries()) {
      const tp = `${at}.tracks[${trackIndex}]`;
      requireValid(id(track.key), `${tp}.key`, ID_RULE);
      requireValid(
        ["numeric", "qualifying"].includes(track.kind),
        `${tp}.kind`,
        'must be "numeric" or "qualifying"',
      );
      requireValid(text(track.unit, 80), `${tp}.unit`, textRule(80));
      requireValid(text(track.meaning, 240), `${tp}.meaning`, textRule(240));
      requireValid(
        track.availablePoints === undefined || points(track.availablePoints),
        `${tp}.availablePoints`,
        POINTS_RULE,
      );
      requireValid(
        track.availablePoints == null || track.kind === "numeric",
        `${tp}.availablePoints`,
        "only numeric tracks carry points; a qualifying track is a condition and cannot be scored",
        "kpi_qualifying_points_unsupported",
      );
      validatePointsRule(track, item.tracks, tp);
      if (track.target !== null) validateTarget(track, `${tp}.target`);
    }
  }
  requireValid(
    JSON.stringify(set).length <= 24000,
    path,
    "the serialized set must be at most 24000 characters; shorten the items",
    "kpi_set_too_large",
  );
}
function validateTarget(track: KpiTrack, path: string) {
  const target = track.target;
  requireValid(
    target &&
      ["at-least", "at-most", "equal", "range"].includes(target.comparator),
    `${path}.comparator`,
    'must be "at-least", "at-most", "equal" or "range", or the target must be null',
  );
  if (track.kind === "qualifying") {
    requireValid(
      target.comparator === "equal",
      `${path}.comparator`,
      'a qualifying target must use comparator "equal"',
    );
    requireValid(
      typeof target.value === "boolean",
      `${path}.value`,
      "a qualifying target value must be true or false",
    );
    requireValid(
      target.upper === undefined,
      `${path}.upper`,
      "a qualifying target must omit upper",
    );
    return;
  }
  requireValid(
    typeof target.value === "number" && Number.isFinite(target.value),
    `${path}.value`,
    "a numeric target value must be a finite number",
  );
  if (target.comparator === "range")
    requireValid(
      typeof target.upper === "number" &&
        Number.isFinite(target.upper) &&
        target.upper >= target.value,
      `${path}.upper`,
      `a range target needs a finite upper of at least value (${target.value})`,
    );
  else
    requireValid(
      target.upper === undefined,
      `${path}.upper`,
      `comparator "${target.comparator}" must omit upper; only "range" uses it`,
    );
}
/** Closed declared arithmetic; targets/allocations remain the saved agreement. */
function validatePointsRule(track: KpiTrack, tracks: KpiTrack[], path: string) {
  const rule = track.pointsRule;
  if (track.requiresCondition !== undefined) {
    requireValid(
      rule,
      `${path}.requiresCondition`,
      "requiresCondition is only valid together with a pointsRule on the same track",
      "invalid_kpi_condition",
    );
    requireValid(
      id(track.requiresCondition) &&
        tracks.some(
          (condition) =>
            condition.key === track.requiresCondition &&
            condition.kind === "qualifying",
        ),
      `${path}.requiresCondition`,
      `must name a qualifying track key in the same item (got "${String(track.requiresCondition)}")`,
      "invalid_kpi_condition",
    );
  }
  if (rule === undefined) return;
  requireValid(
    rule && typeof rule === "object",
    `${path}.pointsRule`,
    "must be an object with kind proportional, threshold or perUnit",
    "invalid_kpi_points_rule",
  );
  requireValid(
    track.kind === "numeric",
    `${path}.pointsRule`,
    "a pointsRule applies only to a numeric track",
    "invalid_kpi_points_rule",
  );
  requireValid(
    typeof track.availablePoints === "number" &&
      Number.isFinite(track.availablePoints) &&
      track.availablePoints >= 0,
    `${path}.availablePoints`,
    "a track with a pointsRule needs its own availablePoints of at least 0",
    "invalid_kpi_points_rule",
  );
  requireValid(
    ["proportional", "threshold", "perUnit"].includes(rule.kind),
    `${path}.pointsRule.kind`,
    'must be "proportional", "threshold" or "perUnit"',
    "invalid_kpi_points_rule",
  );
  const allowed =
    rule.kind === "perUnit" ? ["kind", "points", "cap"] : ["kind"];
  const extra = Object.keys(rule).find((key) => !allowed.includes(key));
  requireValid(
    extra === undefined,
    `${path}.pointsRule.${extra}`,
    `a "${rule.kind}" rule does not take "${extra}"`,
    "invalid_kpi_points_rule",
  );
  if (rule.kind === "perUnit") {
    requireValid(
      typeof rule.points === "number" &&
        Number.isFinite(rule.points) &&
        rule.points >= 0,
      `${path}.pointsRule.points`,
      "must be a finite number of at least 0",
      "invalid_kpi_points_rule",
    );
    requireValid(
      typeof rule.cap === "number" &&
        Number.isFinite(rule.cap) &&
        rule.cap >= 0 &&
        rule.cap <= track.availablePoints!,
      `${path}.pointsRule.cap`,
      `must be a finite number between 0 and the track allocation (${track.availablePoints})`,
      "invalid_kpi_points_rule",
    );
    return;
  }
  requireValid(
    track.target &&
      typeof track.target.value === "number" &&
      track.target.value >= 0,
    `${path}.target`,
    `a "${rule.kind}" rule needs a numeric target of at least 0`,
    "invalid_kpi_points_rule",
  );
  if (rule.kind === "proportional")
    requireValid(
      track.target.comparator === "at-least" && track.target.value > 0,
      `${path}.target`,
      'a "proportional" rule needs an "at-least" target greater than 0',
      "invalid_kpi_points_rule",
    );
}

const SHORT_LIST = 6;
function listed(values: string[]) {
  return `${values.slice(0, SHORT_LIST).join(", ")}${values.length > SHORT_LIST ? ", …" : ""}`;
}

export function validateKpiAssessment(
  assessment: KpiAssessmentInput,
  set: KpiSetInput,
  weekStart: string,
  timeZone: string,
  now: Date,
  path = "assessments[0]",
) {
  const cutoff = Date.parse(assessment.asOf);
  const from = Date.parse(weekInterval(weekStart, timeZone).from);
  requireValid(
    Number.isFinite(cutoff),
    `${path}.asOf`,
    "must be an ISO UTC date-time",
    "invalid_assessment_cutoff",
  );
  requireValid(
    cutoff <= now.getTime(),
    `${path}.asOf`,
    `must not be in the future (now ${now.toISOString()})`,
    "invalid_assessment_cutoff",
  );
  requireValid(
    cutoff >= from,
    `${path}.asOf`,
    `must not be before the start of the week (${new Date(from).toISOString()})`,
    "invalid_assessment_cutoff",
  );
  const statuses = ["supported", "provisional", "unavailable"];
  const statusRule = 'must be "supported", "provisional" or "unavailable"';
  requireValid(
    statuses.includes(assessment.status),
    `${path}.status`,
    statusRule,
  );
  requireValid(
    points(assessment.totalPoints),
    `${path}.totalPoints`,
    POINTS_RULE,
  );
  requireValid(
    optionalText(assessment.explanation),
    `${path}.explanation`,
    `when present ${textRule(800)}`,
  );
  requireValid(
    Array.isArray(assessment.items) &&
      assessment.items.length === set.items.length,
    `${path}.items`,
    `assessment must include all ${set.items.length} set items (got ${Array.isArray(assessment.items) ? assessment.items.length : 0}${missingItems(assessment, set)})`,
  );
  requireUnique(
    assessment.items.map((i) => i.itemId),
    (index) => `${path}.items[${index}].itemId`,
    "assessed item ids",
  );
  for (const [itemIndex, result] of assessment.items.entries()) {
    const at = `${path}.items[${itemIndex}]`;
    const item = set.items.find((i) => i.id === result.itemId);
    requireValid(
      item,
      `${at}.itemId`,
      `"${result.itemId}" is not an item of this set; use one of: ${listed(set.items.map((i) => i.id))}`,
      "unknown_kpi_item",
    );
    const scored = kpiScoredUnits(item);
    requireValid(
      scored.every((unit) => unit.trackKey !== null),
      at,
      "this legacy item pool cannot be assessed until its points are mapped to a track",
      "kpi_legacy_pool_requires_mapping",
    );
    requireValid(
      !("awardedPoints" in result) || result.awardedPoints == null,
      `${at}.awardedPoints`,
      "item-level awards are not supported; award points on each scored actual",
      "kpi_item_award_unsupported",
    );
    requireValid(
      optionalText(result.explanation),
      `${at}.explanation`,
      `when present ${textRule(800)}`,
    );
    requireValid(statuses.includes(result.status), `${at}.status`, statusRule);
    requireValid(
      Array.isArray(result.actuals) &&
        result.actuals.length === item.tracks.length,
      `${at}.actuals`,
      `must include one actual per track (${item.tracks.length}: ${listed(item.tracks.map((t) => t.key))}; got ${Array.isArray(result.actuals) ? result.actuals.length : 0})`,
    );
    requireUnique(
      result.actuals.map((a) => a.trackKey),
      (index) => `${at}.actuals[${index}].trackKey`,
      "actual track keys",
    );
    for (const [actualIndex, actual] of result.actuals.entries()) {
      const ap = `${at}.actuals[${actualIndex}]`;
      const track = item.tracks.find((t) => t.key === actual.trackKey);
      requireValid(
        track,
        `${ap}.trackKey`,
        `"${actual.trackKey}" is not a track of item "${item.id}"; use one of: ${listed(item.tracks.map((t) => t.key))}`,
        "unknown_kpi_track",
      );
      requireValid(
        actual.value === null ||
          (track.kind === "qualifying"
            ? typeof actual.value === "boolean"
            : typeof actual.value === "number" &&
              Number.isFinite(actual.value)),
        `${ap}.value`,
        track.kind === "qualifying"
          ? "a qualifying track needs true, false or null"
          : "a numeric track needs a finite number or null",
        "incompatible_kpi_actual",
      );
      const isScored = scored.some((unit) => unit.trackKey === track.key);
      requireValid(
        isScored
          ? actual.awardedPoints !== undefined && points(actual.awardedPoints)
          : actual.awardedPoints === undefined,
        `${ap}.awardedPoints`,
        isScored
          ? `a scored track needs awardedPoints (${POINTS_RULE})`
          : "an unscored track must omit awardedPoints",
        "invalid_kpi_track_award",
      );
    }
    evidence(result.evidence, `${at}.evidence`);
  }
  requireValid(
    Array.isArray(assessment.extras) && assessment.extras.length <= 8,
    `${path}.extras`,
    "must be a list of at most 8 extras",
  );
  for (const [index, extra] of assessment.extras.entries()) {
    const at = `${path}.extras[${index}]`;
    requireValid(text(extra.label, 160), `${at}.label`, textRule(160));
    requireValid(
      typeof extra.points === "number" && points(extra.points),
      `${at}.points`,
      "must be a finite number of at least 0",
    );
    requireValid(text(extra.explanation), `${at}.explanation`, textRule(800));
    evidence(extra.evidence, `${at}.evidence`);
  }
  requireValid(
    JSON.stringify(assessment).length <= 24000,
    path,
    "the serialized assessment must be at most 24000 characters; shorten it",
    "kpi_assessment_too_large",
  );
}
function missingItems(assessment: KpiAssessmentInput, set: KpiSetInput) {
  const assessed = new Set(
    Array.isArray(assessment.items)
      ? assessment.items.map((i) => i.itemId)
      : [],
  );
  const missing = set.items.filter((i) => !assessed.has(i.id)).map((i) => i.id);
  return missing.length ? `; missing: ${listed(missing)}` : "";
}

// Bounded complete objects, never an editable preview. Archive identities remain
// discoverable, while a single-set read always fits the declared evidence limit.
export function projectKpis(
  weekStart: string,
  state: WeeklyKpis | null,
  setId?: string,
  record?: WeeklyRecord | null,
): KpiRead {
  const selected = setId
    ? [setId]
    : [state?.originalId, state?.latestId, state?.reviewDefinedId];
  if (setId && !state?.sets.some((s) => s.id === setId))
    throw new WeeklyValidationError(
      "kpi_set_unavailable",
      "setId",
      `no saved KPI set "${setId}" exists for week ${weekStart}`,
    );
  const result: KpiRead = {
    weekStart,
    revision: state?.revision ?? null,
    timeZone: state?.timeZone ?? null,
    originalId: state?.originalId ?? null,
    latestId: state?.latestId ?? null,
    reviewDefinedId: state?.reviewDefinedId ?? null,
    complete: true,
    latestPlanSetId:
      state?.latestId ??
      (record?.latest &&
      state?.sets.some(
        (set) =>
          set.id === state.reviewDefinedId &&
          set.planRevision === record.latest?.revision,
      )
        ? (state?.reviewDefinedId ?? null)
        : null),
    sets: state?.sets.filter((s) => selected.includes(s.id)) ?? [],
    assessments:
      state?.assessments.filter((a) => selected.includes(a.setId)) ?? [],
    availableSets:
      state?.sets
        .filter((set) => !setId || set.id === setId)
        .map(({ id, origin, savedAt }) => ({ id, origin, savedAt })) ?? [],
  };
  if (JSON.stringify(result).length > 60000)
    return {
      ...result,
      complete: false,
      sets: [],
      assessments: [],
      narrowToSetIds: [
        ...new Set(selected.filter((v): v is string => Boolean(v))),
      ],
    };
  return result;
}
/**
 * The current and upcoming weeks are open. The immediately previous week stays
 * open, as an adaptation of its saved original, until its review is saved; a
 * saved assessment alone does not close it. Everything else is read-only and
 * each refusal says exactly why. `subject` names what is being changed.
 */
export function requireOpenWeek(
  weekStart: string,
  current: WeeklyKpis | null,
  record: WeeklyRecord | null,
  now: Date,
  timeZone: string,
  subject: { what: "plans" | "recipes"; origin?: KpiSetInput["origin"] },
  at: (field: string) => string = (field) => field,
) {
  const calendar = weeklyCalendar(now, timeZone);
  if ([calendar.weekStart, calendar.upcoming].includes(weekStart)) return;
  const previous = addDays(calendar.weekStart, -7);
  const closed =
    subject.what === "plans"
      ? "its targets are closed to adaptation"
      : "its measurement recipes are closed";
  requireValid(
    weekStart === previous,
    at("weekStart"),
    `${subject.what} can change only for the current week (${calendar.weekStart}), the upcoming week (${calendar.upcoming}) or the unreviewed previous week (${previous}); ${weekStart} is read-only`,
    "historical_or_distant_plan_read_only",
  );
  if (subject.origin !== undefined)
    requireValid(
      subject.origin === "adaptation",
      at("commitment.origin"),
      `the previous week (${previous}) can only be rescored as an "adaptation" of its existing original, not as "${subject.origin}"`,
      "historical_or_distant_plan_read_only",
    );
  requireValid(
    current?.originalId,
    at(subject.origin !== undefined ? "commitment.origin" : "weekStart"),
    `the previous week (${previous}) has no saved original set${subject.what === "plans" ? " to adapt" : ""}`,
    "historical_or_distant_plan_read_only",
  );
  requireValid(
    !record?.review,
    at("weekStart"),
    `week ${previous} already has a saved review, so ${closed}`,
    "previous_week_reviewed",
  );
}

export function applyKpiChange(
  change: KpiChange,
  current: WeeklyKpis | null,
  record: WeeklyRecord | null,
  turn: WeeklyTurn,
  reads: KpiRead[],
  now: Date,
  newId: () => string,
  registerTrack: (concept: string, key: string, signature: string) => void,
  path = "",
): WeeklyKpis {
  const at = (field: string) => `${path}${field}`;
  requireValid(
    validWeek(change.weekStart),
    at("weekStart"),
    "must be a Monday in YYYY-MM-DD form",
    "invalid_week",
  );
  const latest = reads.filter((s) => s.weekStart === change.weekStart).at(-1);
  const snapshots = reads.filter(
    (s) =>
      s.weekStart === change.weekStart &&
      s.complete &&
      s.revision === latest?.revision,
  );
  requireValid(
    latest?.complete &&
      snapshots.length &&
      latest.revision === (current?.revision ?? null),
    at("weekStart"),
    `a complete KPI read of ${change.weekStart} in an earlier step of this turn, still matching the saved revision, is required before saving`,
    "prior_complete_kpi_read_required",
  );
  requireValid(
    !current || current.timeZone === turn.timeZone,
    at("weekStart"),
    `the saved KPI calendar (${current?.timeZone}) differs from this turn's (${turn.timeZone})`,
    "kpi_calendar_changed",
  );
  requireValid(
    !record || record.timeZone === turn.timeZone,
    at("weekStart"),
    `the saved weekly calendar (${record?.timeZone}) differs from this turn's (${turn.timeZone})`,
    "kpi_calendar_changed",
  );
  const state: WeeklyKpis = current
    ? (JSON.parse(JSON.stringify(current)) as WeeklyKpis)
    : {
        revision: newId(),
        timeZone: turn.timeZone,
        originalId: null,
        latestId: null,
        reviewDefinedId: null,
        sets: [],
        assessments: [],
      };
  const hasRead = (setId: string | null) =>
    !setId || snapshots.some((s) => s.sets.some((v) => v.id === setId));
  let newSetId: string | null = null;
  requireValid(
    Boolean(change.commitment) || Boolean(change.assessments?.length),
    path || "(input)",
    "a change needs a commitment or at least one assessment",
    "empty_kpi_change",
  );
  if (change.commitment) {
    const commitment = change.commitment;
    validateSet(commitment, at("commitment"));
    requireValid(
      hasRead(state.latestId) && hasRead(state.originalId),
      at("weekStart"),
      "the original and latest sets must both appear in a complete earlier read of this week",
      "prior_complete_kpi_baseline_required",
    );
    if (commitment.origin === "review-defined")
      requireValid(
        record?.original && !state.originalId,
        at("commitment.origin"),
        'a "review-defined" set is only for a week with a recorded legacy plan and no structured original',
        "review_defined_requires_legacy_plan",
      );
    else {
      requireOpenWeek(
        change.weekStart,
        current,
        record,
        now,
        turn.timeZone,
        { what: "plans", origin: commitment.origin },
        at,
      );
      requireValid(
        commitment.origin === (state.originalId ? "adaptation" : "planned"),
        at("commitment.origin"),
        `must be "${state.originalId ? "adaptation" : "planned"}" for this week`,
        "invalid_kpi_origin",
      );
    }
    requireValid(
      state.sets.length < 128,
      at("commitment"),
      "this week already holds the maximum of 128 saved sets",
      "kpi_revision_limit",
    );
    for (const [itemIndex, item] of commitment.items.entries())
      for (const [trackIndex, track] of item.tracks.entries())
        try {
          registerTrack(
            item.conceptId,
            track.key,
            JSON.stringify([track.kind, track.unit, track.meaning]),
          );
        } catch (error) {
          // The store raises its own typed conflict; place it on this track.
          if (error instanceof WeeklyValidationError)
            throw new WeeklyValidationError(
              error.code,
              at(`commitment.items[${itemIndex}].tracks[${trackIndex}]`),
              error.rule,
            );
          throw error;
        }
    newSetId = newId();
    state.sets.push({
      ...commitment,
      id: newSetId,
      savedAt: now.toISOString(),
      planRevision: record?.latest?.revision ?? null,
    });
    if (commitment.origin === "review-defined")
      state.reviewDefinedId = newSetId;
    else {
      state.originalId ??= newSetId;
      state.latestId = newSetId;
    }
  }
  requireValid(
    !change.assessments || change.assessments.length <= 3,
    at("assessments"),
    "must contain at most 3 assessments",
    "invalid_assessment_bundle",
  );
  if (change.assessments)
    requireUnique(
      change.assessments.map((a) => a.setId),
      (index) => at(`assessments[${index}].setId`),
      "assessed set ids",
      "invalid_assessment_bundle",
    );
  for (const [index, input] of (change.assessments ?? []).entries()) {
    const setId = input.setId === "new" ? newSetId : input.setId;
    const set = state.sets.find((s) => s.id === setId);
    requireValid(
      set,
      at(`assessments[${index}].setId`),
      input.setId === "new"
        ? '"new" needs a commitment in the same change'
        : `"${input.setId}" is not a saved set of week ${change.weekStart}`,
      "unknown_kpi_set",
    );
    requireValid(
      setId === newSetId || hasRead(set.id),
      at(`assessments[${index}].setId`),
      `set "${set.id}" must appear in a complete earlier read of this week`,
      "prior_complete_kpi_baseline_required",
    );
    validateKpiAssessment(
      input,
      set,
      change.weekStart,
      state.timeZone,
      now,
      at(`assessments[${index}]`),
    );
    state.assessments = state.assessments.filter((a) => a.setId !== set.id);
    state.assessments.push({
      ...input,
      setId: set.id,
      revision: newId(),
      savedAt: now.toISOString(),
    });
  }
  state.revision = newId();
  return state;
}

type KpiItem = KpiSet["items"][number];
type KpiItemResult = WeeklyKpis["assessments"][number]["items"][number];

/**
 * Independently scored units of one item. A track's own allocation is the
 * current model. Read-only legacy item pools stay readable: with exactly one
 * numeric track the pool is that track's allocation; otherwise (several
 * numeric tracks or condition-only) it remains one unmapped legacy item-level
 * unit (trackKey null), counted once and never split or duplicated.
 */
export function kpiScoredUnits(
  item: KpiItem,
): { trackKey: string | null; available: number }[] {
  const numeric = item.tracks.filter((track) => track.kind === "numeric");
  if (typeof item.availablePoints === "number")
    return [
      {
        trackKey: numeric.length === 1 ? numeric[0].key : null,
        available: item.availablePoints,
      },
    ];
  return numeric.flatMap((track) =>
    typeof track.availablePoints === "number"
      ? [{ trackKey: track.key, available: track.availablePoints }]
      : [],
  );
}

/** Saved award for one scored unit; undefined when none was recorded. */
export function kpiAwarded(
  item: KpiItem,
  result: KpiItemResult | undefined,
  trackKey: string | null,
): number | null | undefined {
  const actual = result?.actuals.find((value) => value.trackKey === trackKey);
  if (actual && actual.awardedPoints !== undefined) return actual.awardedPoints;
  return typeof item.availablePoints === "number"
    ? result?.awardedPoints
    : undefined;
}

/** Exact selection independent of actuals or points: no projection recursion. */
function selectLatestKpis(kpis: KpiRead | null) {
  const id =
    kpis?.latestPlanSetId !== undefined ? kpis.latestPlanSetId : kpis?.latestId;
  const sets = kpis?.sets.filter((value) => value.id === id) ?? [];
  const set: KpiSet | undefined = sets.length === 1 ? sets[0] : undefined;
  const assessments =
    kpis?.assessments.filter((value) => value.setId === id) ?? [];
  const assessment = assessments.length === 1 ? assessments[0] : undefined;
  return { set, assessment };
}

/** Preserve saved reviewed totals, including totals unlike the item sum. */
function reviewedKpiScore(kpis: KpiRead | null) {
  const { set, assessment } = selectLatestKpis(kpis);
  const available =
    set?.items.reduce(
      (sum, item) =>
        sum +
        kpiScoredUnits(item).reduce((total, unit) => total + unit.available, 0),
      0,
    ) ?? null;
  const structurallyComplete = set?.items.every((item) => {
    const result = assessment?.items.find((value) => value.itemId === item.id);
    return (
      result &&
      assessment?.items.length === set.items.length &&
      result.actuals.length === item.tracks.length &&
      item.tracks.every((track) =>
        result.actuals.some((value) => value.trackKey === track.key),
      ) &&
      kpiScoredUnits(item).every((unit) => {
        const awarded = kpiAwarded(item, result, unit.trackKey);
        return (
          Number.isFinite(unit.available) &&
          unit.available >= 0 &&
          result.status !== "unavailable" &&
          typeof awarded === "number" &&
          Number.isFinite(awarded)
        );
      })
    );
  });
  const reason =
    kpis?.complete === false
      ? "Incomplete goal read"
      : !set
        ? "No latest-plan goals"
        : !assessment
          ? "Not assessed"
          : !structurallyComplete ||
              assessment.status === "unavailable" ||
              assessment.totalPoints === null ||
              assessment.totalPoints < 0 ||
              !Number.isFinite(assessment.totalPoints)
            ? "Overall score unavailable"
            : !available || !Number.isFinite(available) || available < 0
              ? "No available-point denominator"
              : null;
  const total = reason === null ? assessment!.totalPoints! : null;
  const arithmetic = total === null ? null : (total / available!) * 100;
  const percentage =
    arithmetic !== null && Number.isFinite(arithmetic) ? arithmetic : null;
  return {
    set,
    assessment,
    available,
    total,
    percentage,
    provisional:
      set?.origin === "review-defined" || assessment?.status === "provisional",
    partial: false,
    reason:
      arithmetic !== null && percentage === null
        ? "Percentage unavailable"
        : reason,
  };
}

type UnknownKpiTrack = {
  kpi: string;
  trackKey: string | null;
  reason: string | null;
};

/** Scored tracks without a usable amount, named by KPI label and track key. */
function unknownKpiTracks(
  set: KpiSet | undefined,
  tracks: KpiPointsProjection["tracks"],
): UnknownKpiTrack[] {
  return tracks
    .filter((track) => track.amount === null || track.status === "unavailable")
    .map((track) => ({
      kpi:
        set?.items.find((item) => item.id === track.itemId)?.label ??
        track.itemId,
      trackKey: track.trackKey,
      reason: track.reason,
    }));
}

/** Shared pure points projection: never SQL, refresh, assessment or persistence. */
export function latestKpiScore(kpis: KpiRead | null) {
  const reviewed = reviewedKpiScore(kpis);
  const { set, assessment } = reviewed;
  const tracks: KpiPointsProjection["tracks"] = [];
  for (const item of set?.items ?? []) {
    const result = assessment?.items.find((value) => value.itemId === item.id);
    for (const unit of kpiScoredUnits(item)) {
      const award = kpiAwarded(item, result, unit.trackKey);
      const base = { itemId: item.id, trackKey: unit.trackKey };
      if (typeof award === "number" && Number.isFinite(award) && award >= 0) {
        const unavailable =
          result?.status === "unavailable" ||
          assessment?.status === "unavailable";
        tracks.push({
          ...base,
          amount: award,
          source: "reviewed",
          status: unavailable
            ? "unavailable"
            : result?.status === "provisional" ||
                assessment?.status === "provisional"
              ? "provisional"
              : "supported",
          reason: unavailable ? "Reviewed evidence unavailable" : null,
          asOf: assessment!.asOf,
        });
        continue;
      }
      const track = item.tracks.find((value) => value.key === unit.trackKey);
      // Legacy pools remain reviewed-only, even when a stored track has metadata.
      const automatic =
        track && item.availablePoints == null
          ? automaticPoints(
              kpis,
              item,
              track,
              result,
              assessment?.asOf ?? null,
              assessment?.status === "unavailable",
            )
          : null;
      tracks.push(
        automatic
          ? { ...base, ...automatic }
          : {
              ...base,
              amount: null,
              source: "unavailable",
              status: "unavailable",
              reason: "No reviewed award or usable automatic rule",
              asOf: null,
            },
      );
    }
  }
  const automatic = tracks.some((track) => track.source === "automatic");
  const unknown = unknownKpiTracks(set, tracks);
  if (!automatic) return { ...reviewed, tracks, automatic, unknown };
  const extras = assessment?.extras ?? [];
  const extrasValid =
    extras.every(
      (extra) => Number.isFinite(extra.points) && extra.points >= 0,
    ) &&
    (!extras.length || assessment?.status !== "unavailable");
  // Unknown scored tracks count as 0, never as a hidden reason to blank the
  // total; the Partial flag and the named unknowns keep that visible.
  const knownTracks = tracks.length - unknown.length;
  const sum =
    tracks.reduce(
      (total, track) =>
        total + (track.status === "unavailable" ? 0 : (track.amount ?? 0)),
      0,
    ) + extras.reduce((total, extra) => total + extra.points, 0);
  const available = reviewed.available;
  const total =
    kpis?.complete &&
    knownTracks > 0 &&
    extrasValid &&
    Number.isFinite(sum) &&
    available !== null &&
    available > 0 &&
    Number.isFinite(available)
      ? sum
      : null;
  const percent = total === null ? null : (total / available!) * 100;
  return {
    ...reviewed,
    tracks,
    automatic,
    unknown,
    total,
    percentage: percent !== null && Number.isFinite(percent) ? percent : null,
    provisional: true,
    partial: total !== null && unknown.length > 0,
    reason:
      total === null
        ? "Overall score unavailable"
        : percent !== null && !Number.isFinite(percent)
          ? "Percentage unavailable"
          : null,
  };
}

function automaticPoints(
  kpis: KpiRead | null,
  item: KpiItem,
  track: KpiTrack,
  result: KpiItemResult | undefined,
  reviewedAsOf: string | null,
  assessmentUnavailable: boolean,
): Omit<KpiPointsProjection["tracks"][number], "itemId" | "trackKey"> | null {
  if (!track.pointsRule || !kpis?.complete) return null;
  // Persisted metadata is untrusted too: fail closed if an old/external writer
  // supplied an invalid combination, without throwing from a read.
  try {
    validatePointsRule(track, item.tracks, "track");
  } catch {
    return null;
  }
  const measured = kpiActual(kpis, item.conceptId, track);
  if (measured?.source !== "measured" || measured.stale) return null;
  const rule = track.pointsRule;
  const target = track.target;
  const value = measured.value;
  // A complete empty measurement is a zero actual, but not a reward-bearing
  // zero for at-most/equal/range: such a track keeps no amount.
  if (
    measured.empty &&
    rule.kind !== "perUnit" &&
    !(
      target?.comparator === "at-least" &&
      typeof target.value === "number" &&
      target.value > 0
    )
  )
    return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    return null;
  let amount: number;
  if (rule.kind === "perUnit") amount = Math.min(value * rule.points, rule.cap);
  else if (
    !target ||
    typeof target.value !== "number" ||
    !Number.isFinite(target.value)
  )
    return null;
  else if (rule.kind === "proportional")
    amount = track.availablePoints! * Math.min(value / target.value, 1);
  else {
    const met =
      target.comparator === "at-least"
        ? value >= target.value
        : target.comparator === "at-most"
          ? value <= target.value
          : target.comparator === "equal"
            ? value === target.value
            : typeof target.upper === "number" &&
              Number.isFinite(target.upper) &&
              value >= target.value &&
              value <= target.upper;
    amount = met ? track.availablePoints! : 0;
  }
  if (!Number.isFinite(amount) || amount < 0) return null;
  const qualification = track.requiresCondition
    ? result?.actuals.find(
        (actual) => actual.trackKey === track.requiresCondition,
      )?.value
    : true;
  const pending =
    track.requiresCondition &&
    (assessmentUnavailable ||
      result?.status === "unavailable" ||
      typeof qualification !== "boolean");
  if (!pending && qualification === false) amount = 0;
  return {
    amount,
    source: "automatic",
    status: pending ? "pending" : "provisional",
    reason: pending
      ? "Qualification pending"
      : measured.incomplete
        ? "Measurement incomplete"
        : track.requiresCondition && qualification === false
          ? "Reviewed condition not met"
          : result?.status === "provisional" && track.requiresCondition
            ? "Reviewed qualification provisional"
            : null,
    // Measurement and qualification keep their independent cutoffs; expose the
    // qualification cutoff compactly, never advance it to the measured cutoff.
    asOf: measured.asOf,
    ...(track.requiresCondition ? { qualificationAsOf: reviewedAsOf } : {}),
  };
}

export type KpiWeekTotal = {
  weekStart: string;
  status: "available" | "partial" | "unavailable";
  total: number | null;
  available: number | null;
  provisional: boolean;
  reason: string | null;
  /** Scored measurements without points, named by KPI label and track key. */
  missing: { kpi: string; trackKey: string | null; reason: string | null }[];
};

/**
 * The week's resulting total from the shared read projection, so a save reply
 * can say when points are missing instead of claiming completion.
 */
export function kpiWeekTotal(kpis: KpiRead): KpiWeekTotal {
  const score = latestKpiScore(kpis);
  return {
    weekStart: kpis.weekStart,
    status:
      score.total === null
        ? "unavailable"
        : score.partial
          ? "partial"
          : "available",
    total: score.total,
    available: score.available,
    provisional: score.provisional,
    reason: score.reason,
    missing: score.unknown.slice(0, 12),
  };
}

/** Bounded additive read evidence without recursive set/assessment copies. */
export function kpiPointsProjection(kpis: KpiRead): KpiPointsProjection {
  const {
    tracks,
    total,
    available,
    percentage,
    provisional,
    partial,
    automatic,
    reason,
  } = latestKpiScore(kpis);
  return {
    tracks,
    total,
    available,
    percentage,
    provisional,
    partial,
    automatic,
    reason,
  };
}

/**
 * The one actual for a latest-plan track, shared by grid, charts and tools: a
 * stored measurement with the same track meaning wins; otherwise the reviewed
 * assessment's recorded actual keeps its own provenance. Never mixes weeks.
 */
export function kpiActual(
  kpis: KpiRead | null,
  conceptId: string,
  track: KpiSet["items"][number]["tracks"][number],
) {
  const success = kpis?.measured?.concepts[conceptId]?.success;
  const failure = kpis?.measured?.concepts[conceptId]?.failure;
  if (
    success &&
    kpis?.complete &&
    kpis.measured?.weekStart === kpis.weekStart &&
    kpis.measured.timeZone === kpis.timeZone &&
    success.signatures[track.key] ===
      JSON.stringify([track.kind, track.unit, track.meaning]) &&
    track.key in success.values
  ) {
    const incomplete = success.status === "incomplete";
    const stale = Boolean(failure && failure.at >= success.measuredAt);
    const value = success.values[track.key];
    // A complete, current measurement with no qualifying value is zero actual;
    // incomplete or stale null stays unknown. One place for every surface.
    const empty = value === null && !incomplete && !stale;
    return {
      source: "measured" as const,
      value: empty ? 0 : value,
      empty,
      incomplete,
      asOf: success.asOf,
      stale,
    };
  }
  if (!kpis) return null;
  const { set, assessment } = selectLatestKpis(kpis);
  const item = set?.items.find((value) => value.conceptId === conceptId);
  const result = assessment?.items.find((value) => value.itemId === item?.id);
  const value = result?.actuals.find((v) => v.trackKey === track.key)?.value;
  return result && typeof value === "number"
    ? {
        source: "assessed" as const,
        value,
        incomplete: result.status !== "supported",
        asOf: assessment!.asOf,
        stale: Boolean(failure),
        note: [result.evidence.qualification, result.evidence.limitations]
          .filter(Boolean)
          .join("; "),
      }
    : failure
      ? {
          source: "failed" as const,
          value: null,
          incomplete: true,
          asOf: null,
          stale: true,
        }
      : null;
}
