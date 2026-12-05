import { hasToolEffect } from "../ai/tool-effects";

export class ConversationInterruptionError extends Error {
  constructor(readonly completedActions: string[]) {
    super("conversation_context_invalidated");
  }
}

export function conversationInterruption(
  error: unknown,
  steps: readonly { tool: string; status: string }[],
): unknown {
  if (
    !(error instanceof Error) ||
    error.message !== "conversation_context_invalidated"
  )
    return error;
  const known =
    error instanceof ConversationInterruptionError
      ? error.completedActions
      : [];
  return new ConversationInterruptionError([
    ...new Set([
      ...known,
      ...steps
        .filter(
          (step) =>
            step.status === "succeeded" &&
            hasToolEffect(step.tool, "reportsInterruptionAction"),
        )
        .map((step) => step.tool),
    ]),
  ]);
}
