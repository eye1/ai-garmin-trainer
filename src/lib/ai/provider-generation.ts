import { generateText, type LanguageModelUsage } from "ai";
import { ConversationCapacityError } from "../chat/conversation-replay";
import type { ConversationCompactionGeneration } from "../chat/conversation-replay";
import { trainerToolDefinitions } from "./provider-tool-definitions";
import {
  TRAINER_PROVIDER_CALL_TIMEOUT_MS,
  type TrainerGeneration,
  type TrainerGenerationResult,
} from "./orchestration-ports";

import type { TrainerTokenUsage } from "./debug-types";
import { activityExchangeMessages } from "./provider-activity-images";
import { isChatgptModel, ChatgptRequestError } from "./chatgpt-transport";
import { ProviderRequestFailure } from "./provider-errors";
import { LocalFailure } from "../diagnostics/local-failure";
import { chatgptText, chatgptTrainerGeneration } from "./chatgpt-generation";

const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;

function tokenUsage(
  usage?: LanguageModelUsage,
  normalized = false,
): TrainerTokenUsage | undefined {
  if (!usage) return undefined;
  const raw = normalized ? undefined : usage.raw;
  const responses = raw && "input_tokens" in raw;
  const chat = raw && "prompt_tokens" in raw;
  const details = responses
    ? raw.input_tokens_details
    : chat
      ? raw.prompt_tokens_details
      : undefined;
  const inputDetails =
    details && typeof details === "object" && !Array.isArray(details)
      ? details
      : {};
  const cached =
    "cached_tokens" in inputDetails ? inputDetails.cached_tokens : undefined;
  const cacheWrite =
    "cache_write_tokens" in inputDetails
      ? inputDetails.cache_write_tokens
      : undefined;
  const inputTokens = count(
    raw
      ? responses
        ? raw.input_tokens
        : chat
          ? raw.prompt_tokens
          : undefined
      : usage.inputTokens,
  );
  const outputTokens = count(
    raw
      ? responses
        ? raw.output_tokens
        : chat
          ? raw.completion_tokens
          : undefined
      : usage.outputTokens,
  );
  const cacheReadTokens = count(
    raw
      ? responses
        ? cached
        : chat
          ? (raw.prompt_cache_hit_tokens ?? cached)
          : undefined
      : usage.inputTokenDetails?.cacheReadTokens,
  );
  const cacheWriteTokens = count(
    raw
      ? responses
        ? cacheWrite
        : undefined
      : usage.inputTokenDetails?.cacheWriteTokens,
  );
  const reportedUncached = count(
    raw
      ? chat
        ? raw.prompt_cache_miss_tokens
        : undefined
      : usage.inputTokenDetails?.noCacheTokens,
  );
  const derivedUncached =
    inputTokens !== undefined &&
    cacheReadTokens !== undefined &&
    (chat || cacheWriteTokens !== undefined)
      ? count(inputTokens - cacheReadTokens - (cacheWriteTokens ?? 0))
      : undefined;
  const result = {
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    uncachedInputTokens: reportedUncached ?? derivedUncached,
    outputTokens,
  };
  return Object.values(result).some((value) => value !== undefined)
    ? result
    : undefined;
}

function explicitCaching(model: unknown): boolean {
  if (!model || typeof model !== "object") return false;
  const candidate = model as { provider?: string; modelId?: string };
  return (
    candidate.provider === "openai.responses" &&
    ["gpt-6-luna", "gpt-6-astra", "gpt-6.1-sol"].includes(
      candidate.modelId ?? "",
    )
  );
}

function isAnthropicModel(model: unknown): boolean {
  return (
    Boolean(model) &&
    typeof model === "object" &&
    (model as { provider?: unknown }).provider === "anthropic.messages"
  );
}

const ANTHROPIC_CACHE_BREAKPOINT = {
  anthropic: { cacheControl: { type: "ephemeral" } },
} as const;
const OPENAI_CACHE_BREAKPOINT = {
  openai: { promptCacheBreakpoint: { mode: "explicit" } },
} as const;

function reviewedConversationModel(model: unknown): boolean {
  const identity = model as { provider?: string; modelId?: string } | null;
  return Boolean(
    identity &&
    identity.provider === "openai.responses" &&
    identity.modelId === "gpt-6-luna",
  );
}

export function createConversationCompactionGeneration(
  model: unknown,
  count: ConversationCompactionGeneration["count"] = async () => {
    throw new Error("conversation_counting_unsupported");
  },
): ConversationCompactionGeneration {
  if (!reviewedConversationModel(model) && !isChatgptModel(model))
    throw new Error("conversation_model_capability_unavailable");
  return {
    count,
    async generate(system, prompt, signal) {
      if (isChatgptModel(model)) {
        const result = await chatgptText({
          model,
          system,
          prompt,
          abortSignal: signal,
        });
        if (result.finishReason !== "stop" || result.toolCalls.length)
          throw new Error("conversation_provider_unavailable");
        return result.text;
      }
      const result = await generateText({
        model: model as Parameters<typeof generateText>[0]["model"],
        system,
        prompt,
        maxRetries: 0,
        abortSignal: signal,
        providerOptions: {
          openai: {
            store: false,
            forceReasoning: true,
            reasoningEffort: "none",
            systemMessageMode: "developer",
          },
        },
      });
      return result.text;
    },
  };
}

export function createTrainerGeneration(
  model: unknown,
  signal?: AbortSignal,
): TrainerGeneration {
  return async (request) => {
    signal?.throwIfAborted();
    const hasImages =
      request.exchanges?.some((exchange) => exchange.images?.length) ?? false;
    if (
      request.conversation &&
      !request.conversation.memoryOnly &&
      !reviewedConversationModel(model) &&
      !isChatgptModel(model)
    )
      throw new Error("conversation_model_capability_unavailable");
    const controller = new AbortController();
    const requestSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(new Error("provider_timeout"));
      }, TRAINER_PROVIDER_CALL_TIMEOUT_MS);
    });
    try {
      if (isChatgptModel(model)) {
        const generated = await Promise.race([
          chatgptTrainerGeneration(model, request, requestSignal),
          timeout,
        ]);
        if (!["stop", "tool-calls"].includes(generated.finishReason))
          throw new Error("chatgpt_generation_incomplete");
        return {
          text: generated.text,
          toolCalls: generated.toolCalls,
          tokenUsage: tokenUsage(generated.usage),
        };
      }
      const structuredSystem = typeof request.system !== "string";
      const openaiCache = structuredSystem && explicitCaching(model);
      const anthropicCache = structuredSystem && isAnthropicModel(model);
      const cachePolicy = openaiCache || anthropicCache;
      const policyBreakpoint = anthropicCache
        ? ANTHROPIC_CACHE_BREAKPOINT
        : OPENAI_CACHE_BREAKPOINT;
      const openaiCacheOptions = {
        systemMessageMode: "system",
        promptCacheOptions: { mode: "explicit", ttl: "30m" },
      } as const;
      const system =
        typeof request.system === "string"
          ? request.system
          : cachePolicy
            ? [
                {
                  role: "system",
                  content: request.system.policy,
                  providerOptions: policyBreakpoint,
                },
                { role: "system", content: request.system.context },
              ]
            : `${request.system.policy}\n\n${request.system.context}`;
      const conversation = request.conversation;
      const structured =
        typeof request.system !== "string"
          ? request.system
          : { policy: request.system, context: "" };
      const options = {
        model,
        system: conversation
          ? [
              {
                role: "system",
                content: structured.policy,
                ...(cachePolicy ? { providerOptions: policyBreakpoint } : {}),
              },
            ]
          : system,
        ...(conversation
          ? {
              messages: [
                ...conversation.history,
                {
                  role: "user",
                  content: `Fresh current-turn server grounding (historical prose never verifies this turn):\n${structured.context}`,
                },
                { role: "user", content: request.prompt },
                ...(request.exchanges ?? []).flatMap((exchange) =>
                  activityExchangeMessages(model, exchange),
                ),
              ],
              maxRetries: 0,
            }
          : hasImages
            ? {
                messages: [
                  { role: "user", content: request.prompt },
                  ...(request.exchanges ?? []).flatMap((exchange) =>
                    activityExchangeMessages(model, exchange),
                  ),
                ],
                maxRetries: 0,
              }
            : { prompt: request.prompt }),
        ...(request.purpose === "planner"
          ? {
              tools: trainerToolDefinitions,
              toolChoice: "auto",
              parallelToolCalls: true,
              providerOptions: {
                openai: {
                  parallelToolCalls: true,
                  ...(hasImages ? { store: false } : {}),
                  ...(openaiCache ? openaiCacheOptions : {}),
                },
                deepseek: { parallelToolCalls: true },
              },
            }
          : {
              ...(openaiCache || hasImages
                ? {
                    providerOptions: {
                      openai: {
                        ...(hasImages ? { store: false } : {}),
                        ...(openaiCache ? openaiCacheOptions : {}),
                      },
                    },
                  }
                : {}),
            }),
        ...(conversation
          ? {
              providerOptions: {
                openai: {
                  store: false,
                  ...(!conversation.memoryOnly
                    ? {
                        forceReasoning: true,
                        reasoningEffort: "none",
                        systemMessageMode: "developer",
                      }
                    : {}),
                  ...(request.purpose === "planner"
                    ? { parallelToolCalls: true }
                    : {}),
                  ...(openaiCache
                    ? { promptCacheOptions: { mode: "explicit", ttl: "30m" } }
                    : {}),
                },
              },
            }
          : {}),
        abortSignal: requestSignal,
      };
      const result = (
        generateText as unknown as (
          options: Record<string, unknown>,
        ) => Promise<
          TrainerGenerationResult & {
            usage?: LanguageModelUsage;
            steps?: { usage?: LanguageModelUsage }[];
          }
        >
      )(options);
      const generated = await Promise.race([result, timeout]);
      const observedUsage = generated.steps?.at(-1)?.usage;
      return {
        text: generated.text,
        toolCalls: generated.toolCalls,
        tokenUsage: isAnthropicModel(model)
          ? tokenUsage(observedUsage ?? generated.usage, true)
          : tokenUsage(observedUsage?.raw ? observedUsage : generated.usage),
      };
    } catch (error) {
      if (isChatgptModel(model) && error instanceof ChatgptRequestError)
        throw error;
      if (hasImages && !request.conversation) {
        if (
          error instanceof Error &&
          ["activity_image_transport_unsupported", "provider_timeout"].includes(
            error.message,
          )
        )
          throw error;
        throw new ProviderRequestFailure(
          "activity_image_provider_unavailable",
          undefined,
          error,
        );
      }
      if (
        !request.conversation ||
        error instanceof ConversationCapacityError ||
        (error instanceof Error &&
          [
            "conversation_context_invalidated",
            "conversation_token_accounting_invalid",
            "conversation_token_accounting_unavailable",
            "conversation_transport_unsupported",
            "conversation_serialization_unsupported",
            "activity_image_transport_unsupported",
            "provider_timeout",
          ].includes(error.message))
      )
        throw error;
      if (error instanceof LocalFailure) throw error;
      throw new ProviderRequestFailure(
        "conversation_provider_unavailable",
        undefined,
        error,
      );
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  };
}
