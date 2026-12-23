import type {
  KpiPointsProjection,
  KpiRead,
  KpiSet,
  KpiTrack,
  WeeklyKpis,
} from "./kpi-contracts";
import { kpiScoredUnits, validatePointsRule } from "./kpis";

type KpiItem = KpiSet["items"][number];
type KpiItemResult = WeeklyKpis["assessments"][number]["items"][number];

export function trackScoringInput(track: KpiTrack) {
  const { target, pointsRule } = track;
  return [
    track.key,
    track.kind,
    track.unit,
    track.meaning,
    target && [target.comparator, target.value, target.upper],
    track.availablePoints ?? null,
    pointsRule?.kind === "perUnit"
      ? [pointsRule.kind, pointsRule.points, pointsRule.cap]
      : pointsRule?.kind,
    track.requiresCondition,
  ];
}

export function setScoringInput(items: KpiItem[]) {
  return JSON.stringify(
    items.map((item) => [
      item.conceptId,
      item.availablePoints ?? null,
      item.tracks.map(trackScoringInput),
    ]),
  );
}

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
  missing: { kpi: string; trackKey: string | null; reason: string | null }[];
};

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
