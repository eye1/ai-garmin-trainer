import { hasToolEffect } from "@/lib/ai/tool-effects";
import type { ChatGrounding, ConversationSummary } from "./contracts";

export function savedTrainingPlan(grounding: ChatGrounding | null | undefined) {
  return (
    grounding?.toolSteps?.some(
      (step) => step.tool === "saveTrainingPlan" && step.status === "succeeded",
    ) ?? grounding?.tool === "saveTrainingPlan"
  );
}

export function shouldRefreshWeekly(
  grounding: ChatGrounding | null | undefined,
): boolean {
  return (
    grounding?.toolSteps?.some(
      (step) =>
        step.status === "succeeded" &&
        hasToolEffect(step.tool, "refreshesWeeklyView"),
    ) ?? false
  );
}

export function mergeConversationRename(
  item: ConversationSummary,
  renamed: Pick<ConversationSummary, "title" | "updatedAt">,
): ConversationSummary {
  return {
    ...item,
    title: renamed.title,
    updatedAt:
      item.updatedAt > renamed.updatedAt ? item.updatedAt : renamed.updatedAt,
  };
}
