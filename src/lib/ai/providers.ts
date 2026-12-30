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
  hasConfiguredSecret,
  type AppEnv,
} from "../env";

type AiProviderName =
  "deepseek" | "openai" | "ollama" | "openrouter" | "anthropic" | "chatgpt";
type AiProviderStatus = {
  selected: AiProviderName | null;
  remediation?: string;
};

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

function cloudProviderStatus(env: AppEnv): AiProviderStatus {
  const deepseekKeyConfigured = hasConfiguredSecret(env.DEEPSEEK_API_KEY);
  const openaiKeyConfigured = hasConfiguredSecret(env.OPENAI_API_KEY);

  if (env.AI_PROVIDER === "deepseek") {
    return deepseekKeyConfigured
      ? { selected: "deepseek" }
      : {
          selected: null,
          remediation:
            "Set a valid DEEPSEEK_API_KEY or remove AI_PROVIDER=deepseek to allow automatic OpenAI fallback.",
        };
  }

  if (env.AI_PROVIDER === "openai") {
    return openaiKeyConfigured
      ? { selected: "openai" }
      : {
          selected: null,
          remediation:
            "Set a valid OPENAI_API_KEY or remove AI_PROVIDER=openai to allow automatic DeepSeek-first selection.",
        };
  }

  if (deepseekKeyConfigured) return { selected: "deepseek" };
  if (openaiKeyConfigured) return { selected: "openai" };

  return {
    selected: null,
    remediation:
      "Set a valid DEEPSEEK_API_KEY for the default provider or OPENAI_API_KEY for fallback; placeholder example values are ignored.",
  };
}

function aiProviderStatus(env: AppEnv): AiProviderStatus {
  if (env.AI_PROVIDER === "chatgpt") {
    const connection = chatgptConnection(
      env.CHATGPT_CONNECTIONS,
      env.CHATGPT_REGISTRATION,
      env.CHATGPT_MODEL ?? "",
    );
    return connection
      ? { selected: "chatgpt" }
      : {
          selected: null,
          remediation:
            "Reconnect the selected ChatGPT registration, enable plan permission and refresh models in native Settings. No API-key fallback.",
        };
  }
  if (env.AI_PROVIDER === "openrouter") {
    return hasConfiguredSecret(env.OPENROUTER_API_KEY)
      ? { selected: "openrouter" }
      : {
          selected: null,
          remediation:
            "Set a valid OPENROUTER_API_KEY for explicit OpenRouter chat; placeholder keys are ignored. No other provider will be substituted.",
        };
  }
  if (env.AI_PROVIDER === "anthropic") {
    return hasConfiguredSecret(env.ANTHROPIC_API_KEY)
      ? { selected: "anthropic" }
      : {
          selected: null,
          remediation:
            "Set a valid ANTHROPIC_API_KEY (Claude Console key) for explicit Anthropic chat; placeholder keys are ignored. No other provider will be substituted.",
        };
  }
  if (env.AI_PROVIDER === "ollama") {
    return isLoopbackAiBaseUrl(env.OLLAMA_BASE_URL)
      ? { selected: "ollama" }
      : {
          selected: null,
          remediation:
            "Set OLLAMA_BASE_URL to a loopback OpenAI-compatible endpoint such as http://127.0.0.1:11434/v1; LAN and public Ollama endpoints are unsupported.",
        };
  }

  return cloudProviderStatus(env);
}

function selectedCloudModel(
  env: AppEnv,
  status: AiProviderStatus,
  assertCurrent?: () => void,
  transport?: typeof fetch,
): SelectedAiModel {
  if (!status.selected)
    throw new Error(status.remediation ?? "No configured AI provider key.");

  if (status.selected === "deepseek") {
    const apiKey = configuredSecret(env.DEEPSEEK_API_KEY);
    if (!apiKey) throw new Error("DeepSeek provider key is missing.");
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

  if (status.selected === "openai") {
    const apiKey = configuredSecret(env.OPENAI_API_KEY);
    if (!apiKey) throw new Error("OpenAI provider key is missing.");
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

  throw new Error("Expected a DeepSeek or OpenAI provider.");
}

export function selectedModel(
  env: AppEnv = getOptionalEnv(),
  assertCurrent?: () => void,
  transport?: typeof fetch,
): SelectedAiModel {
  const status = aiProviderStatus(env);
  if (!status.selected)
    throw new Error(status.remediation ?? "No configured AI provider key.");
  if (assertCurrent) {
    const source = transport ?? fetch;
    transport = async (url, init) => {
      assertCurrent();
      const response = await source(url, init);
      assertCurrent();
      return response;
    };
  }

  if (status.selected === "chatgpt") {
    const connection = chatgptConnection(
      env.CHATGPT_CONNECTIONS,
      env.CHATGPT_REGISTRATION,
      env.CHATGPT_MODEL ?? "",
    );
    if (!connection || !env.CHATGPT_MODEL)
      throw new Error("chatgpt_connection_unavailable");
    const current = () => {
      assertCurrent?.();
      if (
        !chatgptAdmissionCurrent(
          connection.id,
          connection.epoch,
          env.CHATGPT_MODEL!,
        )
      )
        throw new Error("conversation_context_invalidated");
    };
    return {
      provider: "chatgpt",
      assertCurrent: current,
      modelName: env.CHATGPT_MODEL,
      model: chatgptModel(
        {
          registrationId: connection.id,
          epoch: connection.epoch,
          model: env.CHATGPT_MODEL,
        },
        current,
        transport,
      ),
      conversationReplay: true,
    };
  }
  if (status.selected === "openrouter") {
    const openrouter = createOpenAI({
      apiKey: configuredSecret(env.OPENROUTER_API_KEY),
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

  if (status.selected === "anthropic") {
    const apiKey = configuredSecret(env.ANTHROPIC_API_KEY);
    const modelName = env.ANTHROPIC_MODEL;
    if (!apiKey || !modelName)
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

  if (status.selected === "ollama") {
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

  return selectedCloudModel(env, status, assertCurrent, transport);
}
