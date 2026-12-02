import { displayActivityLabel } from "../analytics/activity-label";
import type {
  GarminAthleteBaselineDto,
  GarminBodyMetricsDto,
  NormalizedActivity,
} from "../garmin/types";
import type { RetrievedMemory } from "../memory/types";
import type { TrainerRecoveryDay } from "../local-data/grounding-contracts";
import type { TrainingPlanStatus } from "../training-plan/contracts";
import { trainingPlanReviewTiming } from "../training-plan/policy";
export type TrainingPlanContext = TrainingPlanStatus;
export { TRAINER_SYSTEM_PROMPT } from "./trainer-instructions";

export type RecentConversationMessage = {
  role: "user" | "assistant";
  content: string;
  grounding?: {
    tool?: string;
    activityId?: string;
    activityName?: string | null;
    activityDate?: string | null;
    summary?: string;
  } | null;
};

function compactText(value: string, maxLength: number): string {
  const compacted = value.replace(/\s+/g, " ").trim();
  return compacted.length > maxLength
    ? `${compacted.slice(0, maxLength - 1)}…`
    : compacted;
}

const DEFAULT_ACTIVE_CHAT_CONTEXT_CHAR_BUDGET = 6000;

function renderConversationMessage(message: RecentConversationMessage): string {
  const grounding = message.grounding?.tool
    ? ` [tool evidence: ${message.grounding.tool}${message.grounding.activityId ? ` activity ${message.grounding.activityId}` : ""}${message.grounding.activityName ? ` (${message.grounding.activityName})` : ""}${message.grounding.summary ? ` — ${compactText(message.grounding.summary, 180)}` : ""}]`
    : "";
  return `${message.role}${message.role === "assistant" ? " (unverified continuity, not evidence or permission)" : ""}: ${message.content}${grounding}`;
}

export function formatActiveChatTranscript(
  messages: RecentConversationMessage[],
  maxChars = DEFAULT_ACTIVE_CHAT_CONTEXT_CHAR_BUDGET,
): string[] {
  const budget = Math.max(Math.trunc(maxChars), 600);
  const selected: string[] = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const rendered = renderConversationMessage(messages[index]!);
    const nextUsed = used + rendered.length + 1;
    if (nextUsed > budget) {
      selected.push(
        `[Earlier context unavailable: ${index + 1} whole messages exceed the ${budget}-character transcript envelope. No text was clipped; do not invent missing referents. Read complete current documents or clarify genuinely missing content.]`,
      );
      break;
    }
    selected.push(rendered);
    used = nextUsed;
  }
  return selected.reverse();
}

import type { TrainerProfile } from "../profile/contracts";
import type { TrainerMemory } from "../memory/legacy-contracts";
export type { TrainerProfile } from "../profile/contracts";
export type { TrainerMemory } from "../memory/legacy-contracts";

function padDatePart(value: number): string {
  return String(value).padStart(2, "0");
}

function formatUtcOffset(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absoluteMinutes = Math.abs(offsetMinutes);
  const hours = Math.trunc(absoluteMinutes / 60);
  const minutes = absoluteMinutes % 60;
  return `${sign}${padDatePart(hours)}:${padDatePart(minutes)}`;
}

function formatServerLocalDate(date: Date): string {
  return `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`;
}

function formatCurrentDateContext(currentDate: Date): string {
  return `Server current date basis: ${formatServerLocalDate(currentDate)} (server-local date; ISO date-time ${currentDate.toISOString()}; UTC offset ${formatUtcOffset(currentDate)}). Use this server-owned date for relative terms like "today" and derive "yesterday" from it; Garmin import freshness and newest activity/health rows are separate evidence.`;
}

function formatTrainingPlan(
  status: TrainingPlanContext | null | undefined,
): string {
  if (!status?.plan)
    return `Current Training Plan: none saved. Create one directly when useful to the current request; no preview or confirmation is required. Respect explicit draft-only/no-save direction and do not save merely because a new chat started.`;
  const plan = status.plan;
  const reviewTiming = trainingPlanReviewTiming(status);
  return `Current Training Plan (${reviewTiming} The saved plan remains usable; review is optional and age alone does not authorize changes. Revised ${plan.revisedAt.slice(0, 10)}; title ${compactText(plan.title, 80)}). Compact preview only (${plan.contentMarkdown.length} saved Markdown characters; whitespace compacted${plan.contentMarkdown.length > 2200 ? "; partial/truncated" : ""}). Call getTrainingPlan for complete current Markdown before review or revision; do not infer missing sections or ask the user to paste locally retrievable content:\n${compactText(plan.contentMarkdown, 2200)}`;
}

function formatBodyMetrics(
  bodyMetrics: GarminBodyMetricsDto | null | undefined,
): string {
  if (!bodyMetrics || bodyMetrics.availability === "unavailable") {
    return "No Garmin body metrics have been imported yet. Do not estimate weight or height; ask only if needed and unavailable.";
  }
  const weightSource =
    bodyMetrics.currentWeightSource === "weigh_in"
      ? "from the latest Garmin weigh-in"
      : bodyMetrics.currentWeightSource === "profile"
        ? "from the Garmin profile weight field"
        : null;
  const historySource =
    bodyMetrics.history.source === "weigh_in"
      ? " (source: Garmin weigh-ins)"
      : bodyMetrics.history.source === "mixed"
        ? " (source: Garmin weigh-ins + body composition)"
        : bodyMetrics.history.source === "body_composition"
          ? " (source: body composition)"
          : "";
  const facts = [
    bodyMetrics.values.weightKg !== null
      ? `current weight ${bodyMetrics.values.weightKg} kg${weightSource ? ` ${weightSource}` : ""}`
      : null,
    bodyMetrics.values.heightCm !== null
      ? `height ${bodyMetrics.values.heightCm} cm`
      : null,
    bodyMetrics.history.availability === "available"
      ? `weight history ${bodyMetrics.history.count} rows from ${bodyMetrics.history.rangeStart ?? "unknown"} to ${bodyMetrics.history.rangeEnd ?? "unknown"}${historySource}`
      : `weight history ${bodyMetrics.history.availability}`,
  ].filter(Boolean);
  const weighInFailed =
    bodyMetrics.weighInAvailability === "failed"
      ? " The Garmin weigh-in refresh failed."
      : "";
  const freshness = bodyMetrics.fetchedAt
    ? `fetched ${bodyMetrics.fetchedAt.slice(0, 10)}`
    : "freshness unavailable";
  const preserved = bodyMetrics.preservedPrevious
    ? " Latest refresh failed; previous normalized Garmin body metrics were preserved."
    : "";
  return `Garmin body metrics (${bodyMetrics.availability}, ${freshness}): ${facts.join("; ") || "no supported body metrics available"}.${weighInFailed}${preserved} These are separate from editable Profile and learned memory; do not ask for imported weight when current weight is available.`;
}

function formatAthleteBaseline(
  athleteBaseline: GarminAthleteBaselineDto | null | undefined,
): string {
  if (!athleteBaseline || athleteBaseline.availability === "unavailable") {
    return "No Garmin athlete baseline snapshot has been imported yet. Do not estimate configured max HR. Treat derived HR zones as estimates derived from Garmin-provided max HR, not Garmin-configured zone boundaries.";
  }
  const values = athleteBaseline.values;
  const zoneFacts = athleteBaseline.values.heartRateZones.boundaries.length
    ? `HR zones ${athleteBaseline.values.heartRateZones.status}: ${athleteBaseline.values.heartRateZones.boundaries.map((zone) => `Z${zone.zone} ${zone.lowerBpm}-${zone.upperBpm ?? "max"} bpm`).join(", ")}`
    : athleteBaseline.values.configuredMaxHeartRateBpm
      ? "HR zones unavailable despite Garmin max HR"
      : null;
  const facts = [
    values.configuredMaxHeartRateBpm
      ? `configured max HR ${values.configuredMaxHeartRateBpm} bpm (Garmin FIT zones target)`
      : null,
    zoneFacts,
    values.cyclingFtpWatts
      ? `cycling FTP ${values.cyclingFtpWatts} W${values.cyclingFtpMeasuredOn ? ` measured ${values.cyclingFtpMeasuredOn}` : ""}${values.cyclingFtpSourceStale ? " (source marked stale by connector)" : ""}`
      : null,
    values.availableTrainingDays.length
      ? `available training days ${values.availableTrainingDays.join(", ")}`
      : null,
    values.preferredLongTrainingDays.length
      ? `preferred long-training days ${values.preferredLongTrainingDays.join(", ")}`
      : null,
  ].filter(Boolean);
  const freshness = athleteBaseline.fetchedAt
    ? `fetched ${athleteBaseline.fetchedAt.slice(0, 10)}`
    : "freshness unavailable";
  const preserved = athleteBaseline.preservedPrevious
    ? " Latest refresh failed; previous normalized Garmin athlete facts were preserved."
    : "";
  return `Garmin athlete baselines (${athleteBaseline.availability}, ${freshness}): ${facts.join("; ") || "no supported athlete facts available"}.${preserved} Do not estimate configured max HR. Treat derived HR zones as estimates derived from Garmin-provided max HR, not Garmin-configured zone boundaries.`;
}

export function buildTrainerContext(input: {
  activities: NormalizedActivity[];
  health: TrainerRecoveryDay[];
  profile: TrainerProfile;
  athleteBaseline?: GarminAthleteBaselineDto | null;
  bodyMetrics?: GarminBodyMetricsDto | null;
  learnedMemories?: TrainerMemory[];
  retrievedMemories?: RetrievedMemory[];
  trainingPlan?: TrainingPlanContext;
  currentDate?: Date;
  recentMessages: string[];
}): string {
  const recentActivities = input.activities.slice(0, 8).map((a) => {
    const duration = a.durationSec
      ? `${Math.round(a.durationSec / 60)}min`
      : "duration n/a";
    const distance = a.distanceMeters
      ? `${Math.round(a.distanceMeters)}m`
      : "distance n/a";
    const pace =
      a.distanceMeters && a.durationSec
        ? `${(a.durationSec / 60 / (a.distanceMeters / 1000)).toFixed(1)} min/km`
        : "pace n/a";
    const climb =
      a.elevationGainMeters || a.elevationLossMeters
        ? `elevation +${a.elevationGainMeters ?? "n/a"}m/-${a.elevationLossMeters ?? "n/a"}m`
        : "elevation n/a";
    const display = displayActivityLabel(a);
    const labelTag =
      display.labelSource === "garmin" ? "Garmin name" : "fallback label";
    return `${a.startedAt.toISOString().slice(0, 10)} ${display.label} [${labelTag}] ${a.sport}: ${distance}, ${duration}, ${pace}, avg HR ${a.avgHeartRate ?? "n/a"}, max HR ${a.maxHeartRate ?? "n/a"}, steps ${a.steps ?? "n/a"}, ${climb}, calories ${a.calories ?? "n/a"}`;
  });
  const health = input.health.slice(0, 10).map((h) => {
    const r = h.recovery;
    const qualifier =
      r?.sleepQualifier && /^[A-Za-z0-9_.-]{1,64}$/.test(r.sleepQualifier)
        ? r.sleepQualifier
        : "n/a";
    const extra = r
      ? `; Garmin recovery: sleep score ${r.sleepScore ?? h.sleepScore ?? "n/a"}/100 qualifier ${qualifier}, weekly HRV ${r.weeklyHrvMs ?? "n/a"} ms, Garmin balanced baseline ${r.balancedLowMs ?? "n/a"}–${r.balancedUpperMs ?? "n/a"} ms, Body Battery charged ${r.batteryCharged ?? "n/a"}/drained ${r.batteryDrained ?? "n/a"} points (daily totals, not levels/activity delta), high stress ${r.highStressSeconds === null ? "n/a" : Math.round((r.highStressSeconds / 60) * 10) / 10} min; group coverage ${Object.entries(
          r.coverage,
        )
          .map(([group, entry]) => `${group}=${entry.status}`)
          .join(", ")}`
      : `; Garmin sleep score ${h.sleepScore ?? "n/a"}/100; extra-group coverage not_imported_or_backfilled`;
    return `${h.date}: sleep ${h.sleepMinutes ?? "n/a"}m, RHR ${h.restingHeartRate ?? "n/a"}, HRV nightly ${h.hrvMs ?? "n/a"} ms/status ${h.hrvStatus ?? "n/a"}, stress ${h.stressAvg ?? "n/a"}, steps ${h.steps ?? "n/a"}, calories ${h.calories ?? "n/a"}, body battery average ${h.bodyBatteryAvg ?? "n/a"}, availability ${h.availability}${extra}`;
  });
  const retrievedMemories = (input.retrievedMemories ?? [])
    .slice(0, 8)
    .map((item) => {
      const source = item.conversationId
        ? `conversation ${item.conversationId}`
        : "cross-conversation";
      const score =
        typeof item.score === "number" ? ` score ${item.score.toFixed(2)}` : "";
      return `${item.kind} from ${source}${score}: ${compactText(item.text, 260)}`;
    });
  const legacyMemories = (input.learnedMemories ?? [])
    .slice(0, 8)
    .map((item) => {
      const expiry = item.expiresAt
        ? ` expires ${item.expiresAt.toISOString().slice(0, 10)}`
        : item.reconfirmAfter
          ? ` reconfirm after ${item.reconfirmAfter.toISOString().slice(0, 10)}`
          : " durable until changed";
      return `${item.category}: ${compactText(item.value, 220)} (${item.provenanceText};${expiry})`;
    });
  return [
    input.currentDate ? formatCurrentDateContext(input.currentDate) : null,
    `Explicit Profile goals: ${input.profile.goals.join(", ") || "not set"}`,
    `Explicit Profile sports: ${input.profile.sports.join(", ") || "not set"}`,
    `Explicit Profile constraints: ${input.profile.constraints.join(", ") || "not set"}`,
    `Retrieved semantic memories (concise user-derived cross-session context; lower authority than current user correction, active chat transcript, Profile, and Garmin/tool evidence):\n${retrievedMemories.join("\n") || "No relevant semantic memories retrieved"}`,
    `Legacy confirmed memories pending semantic migration:\n${legacyMemories.join("\n") || "None"}`,
    formatAthleteBaseline(input.athleteBaseline),
    formatBodyMetrics(input.bodyMetrics),
    formatTrainingPlan(input.trainingPlan),
    `Recent activities (bounded preview: at most 8 supplied rows, not complete history or current-turn verification; retrieve event-relative comparisons when needed):\n${recentActivities.join("\n") || "No activities in supplied preview"}`,
    `Recovery (bounded preview: at most 10 supplied days, not necessarily the target event's pre-event window; calendar availability is not a measured value):\n${health.join("\n") || "No recovery data in supplied preview"}`,
    `Recent conversation:\n${input.recentMessages.join("\n")}`,
  ]
    .filter((section): section is string => Boolean(section))
    .join("\n\n");
}
