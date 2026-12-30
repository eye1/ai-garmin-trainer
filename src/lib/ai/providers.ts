import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createOpenAI } from "@ai-sdk/openai";
import { chatgptModel } from "./chatgpt-transport";
import { chatgptConnection } from "./chatgpt-connection";
import {
  countedConversationFetch,
  conversationTextCounter,
} from "./conversation-transport";
import type { ReplayMessage } from "../chat/conversation-replay";
import {
  configuredSecret,
  chatgptAdmissionCurrent,
  getOptionalEnv,
  type AppEnv,
} from "../env";

type AiProviderName =
  "deepseek" | "openai" | "ollama" | "openrouter" | "anthropic" | "chatgpt";
export type SelectedAiModel = {
  provider: AiProviderName;
  modelName: string;
  model: unknown;
  assertCurrent?: () => void;
  conversationReplay?: boolean;
  conversationCount?: (
    messages: ReplayMessage[],
    signal: AbortSignal,
  ) => Promise<number>;
};

export function isLoopbackAiBaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      ["http:", "https:"].includes(parsed.protocol) &&
      ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname) &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

function selectedCloudModel(
  env: AppEnv,
  assertCurrent?: () => void,
  transport?: typeof fetch,
): SelectedAiModel {
  if (env.AI_PROVIDER !== "openai") {
    const apiKey = configuredSecret(env.DEEPSEEK_API_KEY);
    if (apiKey) {
      const deepseek = createDeepSeek({
        apiKey,
        ...(transport ? { fetch: transport } : {}),
      });
      return {
        provider: "deepseek",
        modelName: env.DEEPSEEK_MODEL,
        model: deepseek(env.DEEPSEEK_MODEL),
      };
    }
    if (env.AI_PROVIDER === "deepseek")
      throw new Error(
        "Set a valid DEEPSEEK_API_KEY or remove AI_PROVIDER=deepseek to allow automatic OpenAI fallback.",
      );
  }

  const apiKey = configuredSecret(env.OPENAI_API_KEY);
  if (!apiKey)
    throw new Error(
      env.AI_PROVIDER === "openai"
        ? "Set a valid OPENAI_API_KEY or remove AI_PROVIDER=openai to allow automatic DeepSeek-first selection."
        : "Set a valid DEEPSEEK_API_KEY for the default provider or OPENAI_API_KEY for fallback; placeholder example values are ignored.",
    );
  const conversation = env.AI_MODEL === "gpt-6-luna";
  const openai = createOpenAI({
    apiKey,
    ...(transport
      ? { fetch: transport }
      : conversation
        ? { fetch: countedConversationFetch(undefined, assertCurrent) }
        : {}),
  });
  return {
    provider: "openai",
    modelName: env.AI_MODEL,
    model: openai(env.AI_MODEL),
    ...(conversation
      ? {
          conversationCount: conversationTextCounter(
            apiKey,
            undefined,
            assertCurrent,
          ),
        }
      : {}),
  };
}

export function selectedModel(
  env: AppEnv = getOptionalEnv(),
  assertCurrent?: () => void,
  transport?: typeof fetch,
): SelectedAiModel {
  if (assertCurrent) {
    const source = transport ?? fetch;
    transport = async (url, init) => {
      assertCurrent();
      const response = await source(url, init);
      assertCurrent();
      return response;
    };
  }

  if (env.AI_PROVIDER === "chatgpt") {
    const modelName = env.CHATGPT_MODEL ?? "";
    const connection = chatgptConnection(
      env.CHATGPT_CONNECTIONS,
      env.CHATGPT_REGISTRATION,
      modelName,
    );
    if (!connection)
      throw new Error(
        "Reconnect the selected ChatGPT registration, enable plan permission and refresh models in native Settings. No API-key fallback.",
      );
    const current = () => {
      assertCurrent?.();
      if (!chatgptAdmissionCurrent(connection.id, connection.epoch, modelName))
        throw new Error("conversation_context_invalidated");
    };
    return {
      provider: "chatgpt",
      assertCurrent: current,
      modelName,
      model: chatgptModel(
        {
          registrationId: connection.id,
          epoch: connection.epoch,
          model: modelName,
        },
        current,
        transport,
      ),
      conversationReplay: true,
    };
  }
  if (env.AI_PROVIDER === "openrouter") {
    const apiKey = configuredSecret(env.OPENROUTER_API_KEY);
    if (!apiKey)
      throw new Error(
        "Set a valid OPENROUTER_API_KEY for explicit OpenRouter chat; placeholder keys are ignored. No other provider will be substituted.",
      );
    const openrouter = createOpenAI({
      apiKey,
      baseURL: "https://openrouter.ai/api/v1",
      name: "openrouter",
      ...(transport ? { fetch: transport } : {}),
    });
    return {
      provider: "openrouter",
      modelName: env.OPENROUTER_MODEL,
      model: openrouter.chat(env.OPENROUTER_MODEL),
    };
  }

  if (env.AI_PROVIDER === "anthropic") {
    const apiKey = configuredSecret(env.ANTHROPIC_API_KEY);
    if (!apiKey)
      throw new Error(
        "Set a valid ANTHROPIC_API_KEY (Claude Console key) for explicit Anthropic chat; placeholder keys are ignored. No other provider will be substituted.",
      );
    const modelName = env.ANTHROPIC_MODEL;
    if (!modelName)
      throw new Error("Anthropic provider key or model is missing.");
    const anthropic = createAnthropic({
      apiKey,
      ...(transport ? { fetch: transport } : {}),
    });
    return {
      provider: "anthropic",
      modelName,
      model: anthropic(modelName),
    };
  }

  if (env.AI_PROVIDER === "ollama") {
    if (!isLoopbackAiBaseUrl(env.OLLAMA_BASE_URL))
      throw new Error(
        "Set OLLAMA_BASE_URL to a loopback OpenAI-compatible endpoint such as http://127.0.0.1:11434/v1; LAN and public Ollama endpoints are unsupported.",
      );
    const ollama = createOpenAI({
      apiKey: "ollama",
      baseURL: env.OLLAMA_BASE_URL,
      name: "ollama",
      ...(transport ? { fetch: transport } : {}),
    });
    return {
      provider: "ollama",
      modelName: env.OLLAMA_MODEL,
      model: ollama.chat(env.OLLAMA_MODEL),
    };
  }

  return selectedCloudModel(env, assertCurrent, transport);
}
