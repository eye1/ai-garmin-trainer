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
  extractionConfiguration,
  getOptionalEnv,
  hasConfiguredSecret,
  type AppEnv,
} from "../env";

type AiProviderName =
  "deepseek" | "openai" | "ollama" | "openrouter" | "anthropic" | "chatgpt";
type AiProviderSelectionMode = "default" | "fallback" | "explicit";

export type AiProviderStatus = {
  requested: AppEnv["AI_PROVIDER"];
  selected: AiProviderName | null;
  selectionMode: AiProviderSelectionMode | null;
  modelName: string | null;
  deepseekKeyConfigured: boolean;
  openaiKeyConfigured: boolean;
  openrouterKeyConfigured: boolean;
  anthropicKeyConfigured: boolean;
  ollamaBaseUrlLoopback: boolean | null;
  failureClass: string | null;
  remediation?: string;
};

export type SelectedAiModel = {
  provider: AiProviderName;
  selectionMode: AiProviderSelectionMode | null;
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

function cloudProviderStatus(
  env: AppEnv,
): Omit<
  AiProviderStatus,
  "openrouterKeyConfigured" | "anthropicKeyConfigured"
> {
  const deepseekKeyConfigured = hasConfiguredSecret(env.DEEPSEEK_API_KEY);
  const openaiKeyConfigured = hasConfiguredSecret(env.OPENAI_API_KEY);

  if (env.AI_PROVIDER === "deepseek") {
    return deepseekKeyConfigured
      ? {
          requested: env.AI_PROVIDER,
          selected: "deepseek",
          selectionMode: "explicit",
          modelName: env.DEEPSEEK_MODEL,
          deepseekKeyConfigured,
          openaiKeyConfigured,
          ollamaBaseUrlLoopback: null,
          failureClass: null,
        }
      : {
          requested: env.AI_PROVIDER,
          selected: null,
          selectionMode: null,
          modelName: null,
          deepseekKeyConfigured,
          openaiKeyConfigured,
          ollamaBaseUrlLoopback: null,
          failureClass: "provider.missing_deepseek_key",
          remediation:
            "Set a valid DEEPSEEK_API_KEY or remove AI_PROVIDER=deepseek to allow automatic OpenAI fallback.",
        };
  }

  if (env.AI_PROVIDER === "openai") {
    return openaiKeyConfigured
      ? {
          requested: env.AI_PROVIDER,
          selected: "openai",
          selectionMode: "explicit",
          modelName: env.AI_MODEL,
          deepseekKeyConfigured,
          openaiKeyConfigured,
          ollamaBaseUrlLoopback: null,
          failureClass: null,
        }
      : {
          requested: env.AI_PROVIDER,
          selected: null,
          selectionMode: null,
          modelName: null,
          deepseekKeyConfigured,
          openaiKeyConfigured,
          ollamaBaseUrlLoopback: null,
          failureClass: "provider.missing_openai_key",
          remediation:
            "Set a valid OPENAI_API_KEY or remove AI_PROVIDER=openai to allow automatic DeepSeek-first selection.",
        };
  }

  if (deepseekKeyConfigured) {
    return {
      requested: env.AI_PROVIDER,
      selected: "deepseek",
      selectionMode: "default",
      modelName: env.DEEPSEEK_MODEL,
      deepseekKeyConfigured,
      openaiKeyConfigured,
      ollamaBaseUrlLoopback: null,
      failureClass: null,
    };
  }

  if (openaiKeyConfigured) {
    return {
      requested: env.AI_PROVIDER,
      selected: "openai",
      selectionMode: "fallback",
      modelName: env.AI_MODEL,
      deepseekKeyConfigured,
      openaiKeyConfigured,
      ollamaBaseUrlLoopback: null,
      failureClass: null,
    };
  }

  return {
    requested: env.AI_PROVIDER,
    selected: null,
    selectionMode: null,
    modelName: null,
    deepseekKeyConfigured,
    openaiKeyConfigured,
    ollamaBaseUrlLoopback: null,
    failureClass: "provider.no_configured_key",
    remediation:
      "Set a valid DEEPSEEK_API_KEY for the default provider or OPENAI_API_KEY for fallback; placeholder example values are ignored.",
  };
}

export function aiProviderStatus(
  env: AppEnv = getOptionalEnv(),
): AiProviderStatus {
  const openrouterKeyConfigured = hasConfiguredSecret(env.OPENROUTER_API_KEY);
  const anthropicKeyConfigured = hasConfiguredSecret(env.ANTHROPIC_API_KEY);
  if (env.AI_PROVIDER === "chatgpt") {
    const connection = chatgptConnection(
      env.CHATGPT_CONNECTIONS,
      env.CHATGPT_REGISTRATION,
      env.CHATGPT_MODEL ?? "",
    );
    return {
      requested: "chatgpt",
      selected: connection ? "chatgpt" : null,
      selectionMode: connection ? "explicit" : null,
      modelName: connection ? (env.CHATGPT_MODEL ?? null) : null,
      deepseekKeyConfigured: hasConfiguredSecret(env.DEEPSEEK_API_KEY),
      openaiKeyConfigured: hasConfiguredSecret(env.OPENAI_API_KEY),
      openrouterKeyConfigured,
      anthropicKeyConfigured,
      ollamaBaseUrlLoopback: null,
      failureClass: connection ? null : "provider.chatgpt_unavailable",
      ...(!connection
        ? {
            remediation:
              "Reconnect the selected ChatGPT registration, enable plan permission and refresh models in native Settings. No API-key fallback.",
          }
        : {}),
    };
  }
  if (env.AI_PROVIDER === "openrouter") {
    return {
      requested: "openrouter",
      selected: openrouterKeyConfigured ? "openrouter" : null,
      selectionMode: openrouterKeyConfigured ? "explicit" : null,
      modelName: openrouterKeyConfigured ? env.OPENROUTER_MODEL : null,
      deepseekKeyConfigured: hasConfiguredSecret(env.DEEPSEEK_API_KEY),
      openaiKeyConfigured: hasConfiguredSecret(env.OPENAI_API_KEY),
      openrouterKeyConfigured,
      anthropicKeyConfigured,
      ollamaBaseUrlLoopback: null,
      failureClass: openrouterKeyConfigured
        ? null
        : "provider.missing_openrouter_key",
      ...(!openrouterKeyConfigured
        ? {
            remediation:
              "Set a valid OPENROUTER_API_KEY for explicit OpenRouter chat; placeholder keys are ignored. No other provider will be substituted.",
          }
        : {}),
    };
  }
  if (env.AI_PROVIDER === "anthropic") {
    return {
      requested: "anthropic",
      selected: anthropicKeyConfigured ? "anthropic" : null,
      selectionMode: anthropicKeyConfigured ? "explicit" : null,
      modelName: anthropicKeyConfigured ? (env.ANTHROPIC_MODEL ?? null) : null,
      deepseekKeyConfigured: hasConfiguredSecret(env.DEEPSEEK_API_KEY),
      openaiKeyConfigured: hasConfiguredSecret(env.OPENAI_API_KEY),
      openrouterKeyConfigured,
      anthropicKeyConfigured,
      ollamaBaseUrlLoopback: null,
      failureClass: anthropicKeyConfigured
        ? null
        : "provider.missing_anthropic_key",
      ...(!anthropicKeyConfigured
        ? {
            remediation:
              "Set a valid ANTHROPIC_API_KEY (Claude Console key) for explicit Anthropic chat; placeholder keys are ignored. No other provider will be substituted.",
          }
        : {}),
    };
  }
  if (env.AI_PROVIDER === "ollama") {
    const deepseekKeyConfigured = hasConfiguredSecret(env.DEEPSEEK_API_KEY);
    const openaiKeyConfigured = hasConfiguredSecret(env.OPENAI_API_KEY);
    const ollamaBaseUrlLoopback = isLoopbackAiBaseUrl(env.OLLAMA_BASE_URL);
    return ollamaBaseUrlLoopback
      ? {
          requested: env.AI_PROVIDER,
          selected: "ollama",
          selectionMode: "explicit",
          modelName: env.OLLAMA_MODEL,
          openrouterKeyConfigured,
          anthropicKeyConfigured,
          deepseekKeyConfigured,
          openaiKeyConfigured,
          ollamaBaseUrlLoopback,
          failureClass: null,
        }
      : {
          requested: env.AI_PROVIDER,
          selected: null,
          selectionMode: null,
          modelName: null,
          deepseekKeyConfigured,
          openaiKeyConfigured,
          ollamaBaseUrlLoopback,
          openrouterKeyConfigured,
          anthropicKeyConfigured,
          failureClass: "provider.ollama_non_loopback",
          remediation:
            "Set OLLAMA_BASE_URL to a loopback OpenAI-compatible endpoint such as http://127.0.0.1:11434/v1; LAN and public Ollama endpoints are unsupported.",
        };
  }

  return {
    ...cloudProviderStatus(env),
    openrouterKeyConfigured,
    anthropicKeyConfigured,
  };
}

function selectedCloudModel(
  env: AppEnv,
  status: Pick<AiProviderStatus, "selected" | "selectionMode" | "remediation">,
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
      selectionMode: status.selectionMode,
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
      selectionMode: status.selectionMode,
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

  throw new Error("Memory extraction requires a DeepSeek or OpenAI provider.");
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
      selectionMode: "explicit",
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
      selectionMode: status.selectionMode,
      modelName: env.OPENROUTER_MODEL,
      model: openrouter.chat(env.OPENROUTER_MODEL),
    };
  }

  if (status.selected === "anthropic") {
    const apiKey = configuredSecret(env.ANTHROPIC_API_KEY);
    const modelName = env.ANTHROPIC_MODEL;
    if (!apiKey || !modelName)
      throw new Error("Anthropic provider key or model is missing.");
    // Fixed default Messages endpoint; no user-configurable base URL.
    const anthropic = createAnthropic({
      apiKey,
      ...(transport ? { fetch: transport } : {}),
    });
    return {
      provider: "anthropic",
      selectionMode: status.selectionMode,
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
      selectionMode: status.selectionMode,
      modelName: env.OLLAMA_MODEL,
      model: ollama.chat(env.OLLAMA_MODEL),
    };
  }

  return selectedCloudModel(env, status, assertCurrent, transport);
}

export function memoryExtractionSelection(env: AppEnv = getOptionalEnv()) {
  // Metadata only. Share selection with construction; never initialize an SDK
  // merely to disclose the active extraction boundary.
  const active = extractionConfiguration(env);
  const extractionEnv: AppEnv =
    active && ["ollama", "openrouter", "anthropic"].includes(active.AI_PROVIDER)
      ? { ...active, AI_PROVIDER: "auto" }
      : (active ?? {
          ...env,
          OPENAI_API_KEY: undefined,
          DEEPSEEK_API_KEY: undefined,
        });
  return cloudProviderStatus(extractionEnv);
}

export function selectedMemoryExtractionModel(): SelectedAiModel | null {
  const env = extractionConfiguration(getOptionalEnv());
  if (!env) return null;
  const extractionEnv: AppEnv = ["ollama", "openrouter", "anthropic"].includes(
    env.AI_PROVIDER,
  )
    ? { ...env, AI_PROVIDER: "auto" }
    : env;
  const status = memoryExtractionSelection(env);
  if (!status.selected) return null;
  return selectedCloudModel(extractionEnv, status);
}
