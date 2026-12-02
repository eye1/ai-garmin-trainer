import type { TrainerTokenUsage } from "./debug-types";
import type { ConversationRequest } from "../chat/conversation-replay";
import type { TrainerSystemPrompt } from "./trainer-instructions";
import type { TrainerToolExecutionInput } from "./tool-execution-input";
import type { TrainerToolStep } from "./tool-types";

export type TrainerNativeExchange = {
  callId: string;
  toolName: string;
  input: unknown;
  output: string;
  images?: import("../local-data/activity-visuals").ActivityPanelImage[];
};
export type TrainerGenerationRequest = {
  purpose: "planner" | "final_synthesis";
  system: TrainerSystemPrompt;
  prompt: string;
  conversation?: ConversationRequest;
  exchanges?: TrainerNativeExchange[];
};

export type TrainerGenerationResult = {
  text?: string;
  toolCalls?: unknown[];
  tokenUsage?: TrainerTokenUsage;
};
export type TrainerGeneration = (
  request: TrainerGenerationRequest,
) => Promise<TrainerGenerationResult>;

export type TrainerOrchestrationPorts = {
  activityImagesSupported?: boolean;
  generate: TrainerGeneration;
  executeTool(input: TrainerToolExecutionInput): Promise<TrainerToolStep>;
};

export const TRAINER_PROVIDER_CALL_TIMEOUT_MS = 180_000;
