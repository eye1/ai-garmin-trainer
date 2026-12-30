import { describe, expect, it } from "vitest";
import { selectedModel } from "../src/lib/ai/providers";
import { getOptionalEnv } from "../src/lib/env";

function env(input: Record<string, string | undefined>) {
  return getOptionalEnv({
    DATABASE_PATH: "./test.sqlite",
    GARMIN_HISTORY_START_DATE: "2024-01-01",
    ...input,
  });
}

const bothCloudKeys = {
  DEEPSEEK_API_KEY: "sentinel-deepseek-key",
  OPENAI_API_KEY: "sentinel-openai-key",
  AI_MODEL: "custom-openai-model",
  DEEPSEEK_MODEL: "custom-deepseek-model",
};

const explicitProviders = {
  OPENROUTER_API_KEY: "sentinel-router-key",
  ANTHROPIC_API_KEY: "sk-ant-sentinel",
};

const modelCases = [
  [
    "defaults to DeepSeek",
    {
      DEEPSEEK_API_KEY: "ds-live-test-key",
      OPENAI_API_KEY: "replace-with-openai-key",
    },
    "deepseek",
    "deepseek-flash",
  ],
  [
    "falls back to OpenAI when DeepSeek is unavailable",
    {
      DEEPSEEK_API_KEY: "replace-with-deepseek-key",
      OPENAI_API_KEY: "sk-live-openai-key",
    },
    "openai",
    "gpt-6-luna",
  ],
  [
    "keeps DeepSeek first with both keys",
    bothCloudKeys,
    "deepseek",
    "custom-deepseek-model",
  ],
  [
    "honors explicit DeepSeek",
    { ...bothCloudKeys, AI_PROVIDER: "deepseek" },
    "deepseek",
    "custom-deepseek-model",
  ],
  [
    "honors explicit OpenAI",
    { ...bothCloudKeys, AI_PROVIDER: "openai" },
    "openai",
    "custom-openai-model",
  ],
  [
    "selects OpenRouter explicitly",
    { ...explicitProviders, AI_PROVIDER: "openrouter" },
    "openrouter",
    "nvidia/nemotron-3.5-lightning:free",
  ],
  [
    "selects the explicit Anthropic model",
    {
      ...explicitProviders,
      AI_PROVIDER: "anthropic",
      ANTHROPIC_MODEL: "claude-literal",
    },
    "anthropic",
    "claude-literal",
  ],
  [
    "ignores both explicit-only keys when DeepSeek is configured",
    { ...explicitProviders, DEEPSEEK_API_KEY: bothCloudKeys.DEEPSEEK_API_KEY },
    "deepseek",
    "deepseek-flash",
  ],
  [
    "ignores both explicit-only keys when falling back to OpenAI",
    { ...explicitProviders, OPENAI_API_KEY: bothCloudKeys.OPENAI_API_KEY },
    "openai",
    "gpt-6-luna",
  ],
  [
    "accepts explicit Ollama with local defaults and no cloud key",
    { AI_PROVIDER: "ollama" },
    "ollama",
    "qwen3.5:4b",
  ],
] as const;

describe("AI provider selection", () => {
  it.each(modelCases)("%s", (_label, input, provider, modelName) => {
    expect(selectedModel(env(input))).toMatchObject({ provider, modelName });
  });

  it.each([
    ["deepseek", "DEEPSEEK_API_KEY"],
    ["openai", "OPENAI_API_KEY"],
    ["openrouter", "OPENROUTER_API_KEY"],
    ["anthropic", "ANTHROPIC_API_KEY"],
  ])("fails closed for explicit %s with no usable key", (provider, keySlot) => {
    for (const key of [undefined, "", "   ", `replace-with-${provider}-key`]) {
      const config = env({
        ...bothCloudKeys,
        ...explicitProviders,
        AI_PROVIDER: provider,
        ANTHROPIC_MODEL: "claude-literal",
        [keySlot]: key,
      });
      expect(() => selectedModel(config)).toThrow(keySlot);
    }
  });

  it("reports an actionable no-provider state in auto mode", () => {
    const config = env({
      ...explicitProviders,
      DEEPSEEK_API_KEY: "replace-with-deepseek-key",
      OPENAI_API_KEY: "replace-with-openai-key",
    });
    expect(() => selectedModel(config)).toThrow(/placeholder/);
  });

  it("rejects explicit Ollama with a non-loopback endpoint without echoing it", () => {
    const config = env({
      ...bothCloudKeys,
      AI_PROVIDER: "ollama",
      OLLAMA_BASE_URL: "https://example.com:11434/v1",
    });
    expect(() => selectedModel(config)).toThrow(
      /^(?!.*example\.com).*OLLAMA_BASE_URL.*loopback/,
    );
  });

  it.each(["OPENROUTER_MODEL", "ANTHROPIC_MODEL"])(
    "rejects blank %s",
    (field) => {
      expect(() => env({ [field]: "   " })).toThrow();
    },
  );
});
