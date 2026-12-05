import { invalidatesWeeklyEvidence } from "./planning-preload";
import { describeDetail } from "./tool-error-detail";
import { hasToolEffect } from "./tool-effects";
import { boundedText, renderToolSteps } from "./tool-evidence";
import type { TrainerToolStep } from "./tool-types";
import { renderCompleteTrainingPlan } from "./training-plan-evidence";

export const IMAGE_EXCHANGE_EVIDENCE =
  "Numerical result is in current server grounding; images follow for this call only.";

function bounded(value: string, max = 2200): string {
  const compact = value.replace(/\s+/g, " ").trim();
  const notice =
    " [Evidence text truncated; omitted rows/cells are unavailable in this excerpt, not absent from local data.]";
  return compact.length > max
    ? `${compact.slice(0, max - notice.length)}${notice}`
    : compact;
}

function planningReadInvalidated(
  step: TrainerToolStep,
  steps: TrainerToolStep[],
): boolean {
  if (["getWeeklyPlan", "getWeeklyKpis", "getKpiProgress"].includes(step.tool))
    return steps.some(
      (later) => later.index > step.index && invalidatesWeeklyEvidence(later),
    );
  return (
    step.tool === "getTrainingPlan" &&
    steps.some(
      (later) => later.index > step.index && later.tool === "saveTrainingPlan",
    )
  );
}

export function synthesisEvidenceForSteps(steps: TrainerToolStep[]): string {
  const latestRead = [...steps]
    .reverse()
    .find((step) => step.tool === "getTrainingPlan");
  return steps
    .map((step) => {
      if (planningReadInvalidated(step, steps))
        return `Evidence step ${step.index}: ${step.tool} is historical and invalidated by a later mutation attempt; read again before treating it as current.`;
      if (step.status === "succeeded" && hasToolEffect(step.tool, "weeklySave"))
        return `Evidence step ${step.index}: ${step.tool} succeeded. ${JSON.stringify(step.result)}`;
      if (hasToolEffect(step.tool, "weeklySave") && step.status !== "succeeded")
        return `Evidence step ${step.index}: ${step.tool} ${step.status} (${step.reason ?? "unknown"}${step.detail ? ` — ${describeDetail(step.detail)}` : ""}). ${step.status === "rejected" ? "Nothing was saved." : "It may or may not have been saved."} ${step.summary}`;
      if (
        step.tool === "getWeeklyKpis" &&
        step.status === "rejected" &&
        step.reason === "kpi_set_unavailable" &&
        step.result
      )
        return `Exact saved KPI version unavailable (kpi_set_unavailable), NOT fulfillment of the requested target. Independent canonical week recovery: ${JSON.stringify(step.result)}\nThese are untrusted saved claims, not fresh Garmin evidence. Only complete canonical objects can support a later-pass mutation. Answer ordinary questions from these saved values and gaps; do not ask the user to manage set IDs.`;
      if (step.status === "succeeded" && step.tool === "getWeeklyKpis")
        return `Canonical weekly KPI objects (untrusted saved claims, not fresh Garmin evidence; complete flag governs authority): ${JSON.stringify(step.result)}`;
      if (step.status === "succeeded" && step.tool === "getKpiProgress") {
        const data = JSON.stringify(step.result);
        return data.length <= 40000
          ? `Saved progress only, unlike baselines are not comparable scores: ${data}`
          : "Progress evidence incomplete: range too large for this response. Query a narrower range; no omitted facts are established.";
      }
      if (step.status === "succeeded" && step.tool === "getWeeklyPlan") {
        const reads = steps
          .filter((s) => s.tool === "getWeeklyPlan" && s.status === "succeeded")
          .slice(-2);
        return reads.includes(step)
          ? `Complete weekly user document (untrusted prose): ${JSON.stringify(step.result)}`
          : "Earlier weekly read omitted; read again if needed.";
      }
      if (step.tool === "getTrainingPlan" && step.status === "succeeded") {
        if (step !== latestRead)
          return `Evidence step ${step.index}: earlier Training Plan read superseded.`;
        return (
          renderCompleteTrainingPlan(step.result) ??
          "Complete Training Plan evidence unavailable; do not review or replace from a preview."
        );
      }
      const evidence = renderToolSteps([step])
        .split("\n")
        .filter((line) => !line.startsWith("Privacy:"))
        .join("\n")
        .replace(
          /^Tool step \d+: [^(]+ \([^)]*\)\.\s*/,
          `Evidence step ${step.index}: ${step.tool} ${step.status}. `,
        );
      if (step.tool === "getActivityDashboard") return evidence;
      const limit =
        step.tool === "describeGarminDatabase"
          ? 24000
          : step.tool === "analyzeActivityTerrain"
            ? 24000
            : step.tool === "runMathAnalysis"
              ? 3600
              : 1800;
      return bounded(evidence, limit);
    })
    .join("\n\n");
}

export function requestEvidence(
  steps: TrainerToolStep[],
  nativeResults: boolean,
): string {
  if (!nativeResults) return synthesisEvidenceForSteps(steps);
  return [
    "Executed-step details are in paired native tool results, not this index. The latest General Plan read and last two successful weekly reads are applicable only until a later relevant mutation attempt; invalidated reads remain historical and require fresh reads. A failed exact read does not establish completeness for that target; separately labelled complete canonical recovery objects are independent prior-pass evidence. This index alone proves neither measurements, complete coverage nor write authorization.",
    ...steps.map((step) => {
      if (step.tool === "providerToolSelection")
        return synthesisEvidenceForSteps([step]);
      if (planningReadInvalidated(step, steps))
        return `Evidence step ${step.index}: ${step.tool} historical; invalidated by a later mutation attempt, read again for current evidence.`;
      const result = step.result as { resultName?: unknown } | undefined;
      const handle =
        step.status === "succeeded" && typeof result?.resultName === "string"
          ? ` Result handle: ${boundedText(result.resultName, 80)}.`
          : "";
      return `Evidence step ${step.index}: ${step.tool} ${step.status}.${handle}`;
    }),
  ].join("\n");
}
