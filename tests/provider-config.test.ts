import { afterEach, describe, expect, it, vi } from "vitest";
import {
  aiProviderStatus,
  isLoopbackAiBaseUrl,
  selectedMemoryExtractionModel,
  memoryExtractionSelection,
  selectedModel,
} from "../src/lib/ai/providers";
import { getOptionalEnv, hasConfiguredSecret } from "../src/lib/env";

function env(input: Record<string, string | undefined>) {
  return getOptionalEnv({
    NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    DATABASE_PATH: "./test.sqlite",
    GARMIN_HISTORY_START_DATE: "2024-01-01",
    ...input,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AI provider selection", () => {
  it("defaults to DeepSeek when a valid DeepSeek key is configured", () => {
    const status = aiProviderStatus(
      env({ DEEPSEEK_API_KEY: "ds-live-test-key" }),
    );

    expect(status).toMatchObject({
      requested: "auto",
      selected: "deepseek",
      selectionMode: "default",
      modelName: "deepseek-flash",
    });
  });

  it("falls back to OpenAI in auto mode when DeepSeek is unavailable", () => {
    const status = aiProviderStatus(
      env({
        DEEPSEEK_API_KEY: "replace-with-deepseek-key",
        OPENAI_API_KEY: "sk-live-openai-key",
      }),
    );

    expect(status).toMatchObject({
      requested: "auto",
      selected: "openai",
      selectionMode: "fallback",
      modelName: "gpt-6-luna",
      deepseekKeyConfigured: false,
      openaiKeyConfigured: true,
    });
  });

  it("keeps DeepSeek first with both keys and preserves independent model overrides", () => {
    const both = {
      DEEPSEEK_API_KEY: "sentinel-deepseek-key",
      OPENAI_API_KEY: "sentinel-openai-key",
      AI_MODEL: "custom-openai-model",
      DEEPSEEK_MODEL: "custom-deepseek-model",
    };
    expect(aiProviderStatus(env(both))).toMatchObject({
      selected: "deepseek",
      modelName: "custom-deepseek-model",
    });
    const status = aiProviderStatus(env({ ...both, AI_PROVIDER: "openai" }));
    expect(status).toMatchObject({
      selected: "openai",
      modelName: "custom-openai-model",
      selectionMode: "explicit",
    });
    expect(JSON.stringify(status)).not.toContain("sentinel-");
  });

  it("fails closed for explicit OpenAI and keeps chat/extraction on that selection", () => {
    vi.stubEnv("AI_PROVIDER", "openai");
    vi.stubEnv("AI_MODEL", "gpt-6-luna");
    vi.stubEnv("DEEPSEEK_API_KEY", "sentinel-deepseek-key");
    vi.stubEnv("OPENAI_API_KEY", "replace-with-openai-key");
    expect(aiProviderStatus(getOptionalEnv())).toMatchObject({
      selected: null,
      failureClass: "provider.missing_openai_key",
    });
    expect(() => selectedModel()).toThrow(/OPENAI_API_KEY/);
    expect(selectedMemoryExtractionModel()).toBeNull();
    vi.stubEnv("OPENAI_API_KEY", "sentinel-openai-key");
    for (const selected of [selectedModel(), selectedMemoryExtractionModel()]) {
      expect(selected).toMatchObject({
        provider: "openai",
        modelName: "gpt-6-luna",
        selectionMode: "explicit",
      });
    }
  });

  it("honors explicit provider overrides without silently falling through", () => {
    const status = aiProviderStatus(
      env({
        AI_PROVIDER: "deepseek",
        DEEPSEEK_API_KEY: "replace-with-deepseek-key",
        OPENAI_API_KEY: "sk-live-openai-key",
      }),
    );

    expect(status.selected).toBeNull();
    expect(status.failureClass).toBe("provider.missing_deepseek_key");
    expect(status.remediation).toMatch(/remove AI_PROVIDER=deepseek/);
  });

  it("reports an actionable no-provider state when keys are missing or placeholders", () => {
    const status = aiProviderStatus(
      env({
        DEEPSEEK_API_KEY: "replace-with-deepseek-key",
        OPENAI_API_KEY: "replace-with-openai-key",
      }),
    );

    expect(status.selected).toBeNull();
    expect(status.failureClass).toBe("provider.no_configured_key");
    expect(status.remediation).toMatch(
      /placeholder example values are ignored/,
    );
    expect(hasConfiguredSecret("replace-with-openai-key")).toBe(false);
  });

  it("selects OpenRouter only explicitly and rejects missing or placeholder keys", () => {
    expect(env({}).OPENROUTER_MODEL).toBe("nvidia/nemotron-3.5-lightning:free");
    expect(() => env({ OPENROUTER_MODEL: "   " })).toThrow();
    const status = aiProviderStatus(
      env({
        AI_PROVIDER: "openrouter",
        OPENROUTER_API_KEY: "sentinel-router-key",
      }),
    );
    expect(status).toMatchObject({
      selected: "openrouter",
      selectionMode: "explicit",
      modelName: "nvidia/nemotron-3.5-lightning:free",
      openrouterKeyConfigured: true,
    });
    expect(JSON.stringify(status)).not.toContain("sentinel-router-key");
    for (const key of [undefined, "", "   ", "replace-with-openrouter-key"]) {
      expect(
        aiProviderStatus(
          env({
            AI_PROVIDER: "openrouter",
            OPENROUTER_API_KEY: key,
            DEEPSEEK_API_KEY: "ds-configured",
          }),
        ),
      ).toMatchObject({
        selected: null,
        failureClass: "provider.missing_openrouter_key",
        openrouterKeyConfigured: false,
      });
    }
    expect(
      aiProviderStatus(env({ OPENROUTER_API_KEY: "sentinel-router-key" }))
        .selected,
    ).toBeNull();
    expect(
      aiProviderStatus(
        env({
          OPENROUTER_API_KEY: "sentinel-router-key",
          DEEPSEEK_API_KEY: "ds-configured",
        }),
      ).selected,
    ).toBe("deepseek");
    expect(
      aiProviderStatus(
        env({
          OPENROUTER_API_KEY: "sentinel-router-key",
          OPENAI_API_KEY: "sk-configured",
        }),
      ).selected,
    ).toBe("openai");
  });

  it("selects Anthropic only explicitly with the catalog-projected model", () => {
    const status = aiProviderStatus(
      env({
        AI_PROVIDER: "anthropic",
        ANTHROPIC_API_KEY: "sk-ant-sentinel",
        ANTHROPIC_MODEL: "claude-literal",
      }),
    );
    expect(status).toMatchObject({
      selected: "anthropic",
      selectionMode: "explicit",
      modelName: "claude-literal",
      anthropicKeyConfigured: true,
    });
    expect(JSON.stringify(status)).not.toContain("sk-ant-sentinel");
    for (const key of [undefined, "", "   ", "replace-with-anthropic-key"]) {
      expect(
        aiProviderStatus(
          env({
            AI_PROVIDER: "anthropic",
            ANTHROPIC_API_KEY: key,
            ANTHROPIC_MODEL: "claude-literal",
            DEEPSEEK_API_KEY: "ds-configured",
          }),
        ),
      ).toMatchObject({
        selected: null,
        failureClass: "provider.missing_anthropic_key",
        anthropicKeyConfigured: false,
      });
    }
    expect(
      aiProviderStatus(
        env({
          ANTHROPIC_API_KEY: "sk-ant-sentinel",
          ANTHROPIC_MODEL: "claude-literal",
        }),
      ).selected,
    ).toBeNull();
    expect(
      aiProviderStatus(
        env({
          ANTHROPIC_API_KEY: "sk-ant-sentinel",
          OPENAI_API_KEY: "sk-configured",
        }),
      ).selected,
    ).toBe("openai");
    expect(() => env({ ANTHROPIC_MODEL: "   " })).toThrow();
  });
  it("keeps Anthropic out of extraction with and without cloud keys", () => {
    vi.stubEnv("AI_PROVIDER", "anthropic");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-sentinel");
    vi.stubEnv("ANTHROPIC_MODEL", "claude-literal");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    expect(selectedMemoryExtractionModel()).toBeNull();
    expect(memoryExtractionSelection().selected).toBeNull();
    vi.stubEnv("OPENAI_API_KEY", "sk-extractor");
    expect(selectedMemoryExtractionModel()?.provider).toBe("openai");
  });

  it.each(["auto", "openai", "deepseek", "ollama", "openrouter", "anthropic"])(
    "shares metadata extraction selection with actual construction for %s",
    (provider) => {
      vi.stubEnv("AI_PROVIDER", provider);
      for (const [openai, deepseek] of [
        ["", ""],
        ["sk-synthetic", ""],
        ["", "ds-synthetic"],
        ["sk-synthetic", "ds-synthetic"],
      ]) {
        vi.stubEnv("OPENAI_API_KEY", openai);
        vi.stubEnv("DEEPSEEK_API_KEY", deepseek);
        const metadata = memoryExtractionSelection();
        const actual = selectedMemoryExtractionModel();
        expect(metadata.selected).toBe(actual?.provider ?? null);
        expect(metadata.modelName).toBe(actual?.modelName ?? null);
        expect(metadata).not.toHaveProperty("model");
        expect(JSON.stringify(metadata)).not.toContain("synthetic");
      }
    },
  );
  it("keeps OpenRouter out of extraction with and without cloud keys", () => {
    vi.stubEnv("AI_PROVIDER", "openrouter");
    vi.stubEnv("OPENROUTER_API_KEY", "sentinel-router-key");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    expect(selectedMemoryExtractionModel()).toBeNull();
    vi.stubEnv("OPENAI_API_KEY", "sk-extractor");
    expect(selectedMemoryExtractionModel()?.provider).toBe("openai");
    vi.stubEnv("DEEPSEEK_API_KEY", "ds-extractor");
    expect(selectedMemoryExtractionModel()?.provider).toBe("deepseek");
    vi.stubEnv("OPENROUTER_API_KEY", "replace-with-openrouter-key");
    expect(() => selectedModel()).toThrow(/OPENROUTER_API_KEY/);
  });

  it("accepts explicit Ollama chat with local defaults and no cloud key", () => {
    const status = aiProviderStatus(env({ AI_PROVIDER: "ollama" }));

    expect(status).toMatchObject({
      requested: "ollama",
      selected: "ollama",
      selectionMode: "explicit",
      modelName: "qwen3.5:4b",
      deepseekKeyConfigured: false,
      openaiKeyConfigured: false,
      ollamaBaseUrlLoopback: true,
      failureClass: null,
    });
    expect(isLoopbackAiBaseUrl("http://127.0.0.1:11434/v1")).toBe(true);
  });

  it("rejects explicit Ollama chat configured with a non-loopback endpoint", () => {
    const status = aiProviderStatus(
      env({
        AI_PROVIDER: "ollama",
        OLLAMA_BASE_URL: "https://example.com:11434/v1",
      }),
    );

    expect(status.selected).toBeNull();
    expect(status).toMatchObject({
      failureClass: "provider.ollama_non_loopback",
      ollamaBaseUrlLoopback: false,
    });
    expect(JSON.stringify(status)).not.toContain("https://example.com");
  });

  it("constructs the explicit Ollama chat model through the trainer-chat selector", () => {
    vi.stubEnv("AI_PROVIDER", "ollama");
    vi.stubEnv("OLLAMA_MODEL", "qwen3.5:4b");
    vi.stubEnv("OLLAMA_BASE_URL", "http://127.0.0.1:11434/v1");

    const selection = selectedModel();

    expect(selection).toMatchObject({
      provider: "ollama",
      selectionMode: "explicit",
      modelName: "qwen3.5:4b",
    });
    expect(selection.model).toBeTruthy();
  });

  it("keeps memory extraction off the Ollama chat provider", () => {
    vi.stubEnv("AI_PROVIDER", "ollama");
    vi.stubEnv("OLLAMA_MODEL", "qwen3.5:4b");
    vi.stubEnv("OLLAMA_BASE_URL", "http://127.0.0.1:11434/v1");

    expect(selectedMemoryExtractionModel()).toBeNull();

    vi.stubEnv("DEEPSEEK_API_KEY", "ds-live-memory-key");
    expect(selectedMemoryExtractionModel()).toMatchObject({
      provider: "deepseek",
      selectionMode: "default",
      modelName: "deepseek-flash",
    });
  });
});
