import type { TrainerSystemPrompt } from "@/lib/ai/trainer-instructions";
import type { WeeklyTurn } from "../weekly/contracts";
import type { PlanningPreload } from "../ai/planning-preload-contracts";
import type { LlmDebugTrace } from "@/lib/ai/debug-types";
import type { TrainerToolStep } from "@/lib/ai/tool-types";
import type { TrainerProgressCounters } from "@/lib/ai/trainer-progress";
import type {
  ConversationRequest,
  ConversationCompactionGeneration,
  ConversationHistoryPorts,
} from "./conversation-replay";
import type {
  ChatGrounding,
  ChatRole,
  StoredChatMessage,
  ChatTurnContext,
} from "./contracts";

export type ChatGenerationInput = {
  executionLimit?: 3;
  conversation?: ConversationRequest;
  assertCurrent?: () => void;
  system: TrainerSystemPrompt;
  userRequest: string;
  weeklyTurn?: WeeklyTurn;
  planningPreload?: PlanningPreload;
  turnContext?: ChatTurnContext;
  debugTraceEnabled: boolean;
  onStatus?: (message: string, counters?: TrainerProgressCounters) => void;
};

export type ChatGenerationResult = {
  text: string;
  grounding: ChatGrounding | null;
  toolSteps: TrainerToolStep[];
  progressCounters: TrainerProgressCounters;
  debugTrace?: LlmDebugTrace;
};

export type ChatGenerator = ((
  input: ChatGenerationInput,
) => Promise<ChatGenerationResult>) & {
  compaction?: ConversationCompactionGeneration;
  assertCurrent?: () => void;
  replayReason?: "subscription-replay";
};

export type ChatTurnPorts = {
  history?: ConversationHistoryPorts;
  claimConversationTitle?(message: StoredChatMessage): boolean;
  generateConversationTitle?(
    firstPrompt: string,
    options?: { retry?: () => boolean },
  ): Promise<string | null>;
  conversationTitlePending?(message: StoredChatMessage): boolean;
  finishConversationTitle?(
    message: StoredChatMessage,
    title: string | null,
  ): void;
  currentDate?(): string;
  weeklyContext?(turn: WeeklyTurn): unknown;
  planningPreload?(turn: WeeklyTurn): PlanningPreload;
  ensureConversation(id: string, title: string): unknown;
  listRecentChatMessages(id: string, limit: number): StoredChatMessage[];
  appendChatMessage(input: {
    conversationId: string;
    role: ChatRole;
    content: string;
    grounding?: ChatGrounding | null;
  }): StoredChatMessage;
  selectGeneration(assertCurrent?: () => void): ChatGenerator;
  buildSystemContext(
    message: string,
    history: StoredChatMessage[],
    conversationId: string,
  ): Promise<TrainerSystemPrompt>;
  fallbackDebugTrace(input: {
    userRequest: string;
    finalAnswer: string;
    toolSteps?: ChatGrounding["toolSteps"];
    reason: string;
  }): LlmDebugTrace;
};
