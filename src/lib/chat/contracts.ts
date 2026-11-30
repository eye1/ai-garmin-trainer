import type { LlmDebugTrace } from "@/lib/ai/debug-types";
import type { TrainerToolStepDetail } from "@/lib/ai/tool-types";

export type ChatRole = "user" | "assistant";

export type ConversationContextObservation = {
  mode: "active" | "legacy" | "limited";
  reason:
    | "reviewed-luna"
    | "subscription-replay"
    | "configured-memory"
    | "legacy-unlinked"
    | "unqualified-route"
    | "context-capacity";
  publication: "not-needed" | "published" | "retained";
  segmentBoundary?: "initial" | "compaction" | "privacy-or-source";
  compactionReason?:
    | "published"
    | "no-eligible-prefix"
    | "unsafe-source"
    | "budget-exhausted"
    | "timeout"
    | "input-oversize"
    | "output-oversize"
    | "invalid-output"
    | "accounting-unavailable"
    | "provider-unavailable"
    | "invalidated"
    | "conflict";
  compactionStage?:
    | "eligibility"
    | "candidate-accounting"
    | "counted-generation"
    | "output-accounting"
    | "publication";
  revision?: number;
  summaryRevision?: number;
  summaryRevoked?: boolean;
  coveredThrough?: number;
  inputBudget?: number;
  tokenAccounting: "Responses/input_tokens" | "legacy" | "provider-managed";
};

export type ChatGrounding = {
  conversationContext?: ConversationContextObservation;
  debugTrace?: LlmDebugTrace;
  tool?: string;
  activityId?: string;
  activityName?: string | null;
  activityDate?: string | null;
  privacy?: string;
  summary?: string;
  toolSteps?: Array<{
    index: number;
    tool: string;
    status: "succeeded" | "rejected" | "failed";
    summary: string;
    activityIds?: string[];
    privacy: string;
    reason?: string;
    detail?: TrainerToolStepDetail;
    selection?: {
      reason: "multiple_tool_calls";
      count: number;
      toolNames: string[];
      selectedTool?: string;
    };
  }>;
};

// Explicit server facts for generation, never inferred from transcript prose.
export type ChatTurnContext = {
  currentDate?: string;
  previousFailures?: Array<
    Pick<
      NonNullable<ChatGrounding["toolSteps"]>[number],
      "tool" | "status" | "reason" | "summary"
    >
  >;
};

export type StoredChatMessage = {
  id: string;
  conversationId: string;
  role: ChatRole;
  content: string;
  grounding: ChatGrounding | null;
  createdAt: Date;
};

export type StoredConversation = {
  titlePending?: boolean;
  id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
};

export type ConversationSummary = StoredConversation;

export type ChatMessagePage = {
  conversationId: string;
  messages: StoredChatMessage[];
  nextCursor: string | null;
};

export type ChatPageRequest = {
  conversationId?: string;
  cursor?: string | null;
  limit?: number;
};
