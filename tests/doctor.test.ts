import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runDoctor } from "../src/lib/diagnostics/doctor";
import { redactDiagnosticValue } from "../src/lib/diagnostics/redaction";

const curl = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return {
    ...actual,
    execFileSync: (...args: Parameters<typeof actual.execFileSync>) =>
      args[0] === "curl" ? curl(...args) : actual.execFileSync(...args),
  };
});

const baseEnv = {
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  DATABASE_PATH: join(
    mkdtempSync(join(tmpdir(), "doctor-db-")),
    "trainer.sqlite",
  ),
  GARMIN_HISTORY_START_DATE: "2024-01-01",
  AI_PROVIDER: "openai",
  AI_MODEL: "gpt-4o-mini",
  OPENAI_API_KEY: "sk-testdoctorredacted",
};

describe("source-beta doctor and redaction", () => {
  it("reports stable failure classes without printing secret values", () => {
    const report = runDoctor(baseEnv);
    const text = JSON.stringify(report);
    expect(report.checks.map((item) => item.className)).toContain(
      "network.loopback_only",
    );
    expect(text).not.toContain("sk-testdoctorredacted");
  });

  it("reports native-owned official Garmin access without probing Python, uvx, tokens or Garmin", () => {
    const report = runDoctor(baseEnv);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "garmin.connection",
        status: "pass",
        className: "garmin.native_settings_owned",
      }),
    );
    expect(report.facts.garmin).toEqual({
      access: "official-personal-api",
      settingsOwner: "native-desktop",
    });
    const text = JSON.stringify(report);
    expect(text).not.toMatch(/python|uvx|garmin_mcp|token dir/i);
  });

  it("fails closed for unsupported LAN/public exposure", () => {
    const report = runDoctor({
      ...baseEnv,
      NEXT_PUBLIC_APP_URL: "http://0.0.0.0:3000",
    });
    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        className: "network.unsupported_exposure",
        remediation: expect.stringContaining("Tauri"),
      }),
    );
    expect(JSON.stringify(report)).not.toContain("start:local");
    expect(report.checks).not.toContainEqual(
      expect.objectContaining({
        remediation: expect.stringContaining("next start"),
      }),
    );
  });

  it("reports DeepSeek-first selection without embedding diagnostics", () => {
    const report = runDoctor({
      ...baseEnv,
      AI_PROVIDER: "auto",
      DEEPSEEK_API_KEY: "ds-live-doctor-key",
      OPENAI_API_KEY: "replace-with-openai-key",
    });
    const providerFacts = report.facts.provider as {
      selected: string;
      selectionMode: string;
      deepseekKeyPresent: boolean;
      openaiKeyPresent: boolean;
    };
    const text = JSON.stringify(report);

    expect(providerFacts).toMatchObject({
      selected: "deepseek",
      selectionMode: "default",
      deepseekKeyPresent: true,
      openaiKeyPresent: false,
    });
    expect(report.facts).not.toHaveProperty("memory");
    expect(report.checks.some((check) => check.id.startsWith("memory."))).toBe(
      false,
    );
    expect(text).not.toContain("ds-live-doctor-key");
  });

  it("probes only local chat when Ollama is selected", () => {
    curl.mockClear();
    curl.mockReturnValueOnce(
      '{"choices":[{"message":{"content":"private probe output"}}]}',
    );
    const report = runDoctor({
      ...baseEnv,
      AI_PROVIDER: "ollama",
      OLLAMA_MODEL: "local-chat",
    });
    expect(curl).toHaveBeenCalledOnce();
    expect(curl).toHaveBeenCalledWith(
      "curl",
      expect.arrayContaining([
        "--max-time",
        "8",
        "http://127.0.0.1:11434/v1/chat/completions",
      ]),
      expect.any(Object),
    );
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "provider.ollama_chat",
        status: "pass",
      }),
    );
    expect(JSON.stringify(report)).not.toContain("private probe output");
  });

  it("reports OpenRouter configuration without treating it as remote readiness or exposing its key", () => {
    const report = runDoctor({
      ...baseEnv,
      AI_PROVIDER: "openrouter",
      OPENROUTER_API_KEY: "sentinel-router-key",
    });
    expect(report.facts.provider).toMatchObject({
      selected: "openrouter",
      openrouterKeyPresent: true,
      model: "nvidia/nemotron-3.5-lightning:free",
    });
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        className: "provider.openrouter_not_probed",
        status: "warn",
      }),
    );
    expect(JSON.stringify(report)).not.toContain("sentinel-router-key");
    const missing = runDoctor({
      ...baseEnv,
      AI_PROVIDER: "openrouter",
      OPENROUTER_API_KEY: "replace-with-openrouter-key",
    });
    expect(missing.checks).toContainEqual(
      expect.objectContaining({
        className: "provider.missing_openrouter_key",
        status: "fail",
      }),
    );
  });

  it("reports Anthropic configuration as a boolean without probing or exposing its key", () => {
    const report = runDoctor({
      ...baseEnv,
      AI_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "sk-ant-sentinel-key",
      ANTHROPIC_MODEL: "claude-literal",
    });
    expect(report.facts.provider).toMatchObject({
      selected: "anthropic",
      anthropicKeyPresent: true,
      model: "claude-literal",
    });
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        className: "provider.anthropic_not_probed",
        status: "warn",
      }),
    );
    expect(JSON.stringify(report)).not.toContain("sk-ant-sentinel-key");
    const missing = runDoctor({
      ...baseEnv,
      AI_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "replace-with-anthropic-key",
    });
    expect(missing.checks).toContainEqual(
      expect.objectContaining({
        className: "provider.missing_anthropic_key",
        status: "fail",
      }),
    );
  });

  it("fails closed for non-loopback Ollama chat URLs without printing the endpoint", () => {
    const report = runDoctor({
      ...baseEnv,
      AI_PROVIDER: "ollama",
      OLLAMA_BASE_URL: "https://example.com:11434/v1",
      OPENAI_API_KEY: "replace-with-openai-key",
    });
    const providerCheck = report.checks.find(
      (item) => item.id === "provider.key",
    );
    const providerFacts = report.facts.provider as {
      selected: string;
      ollamaBaseUrlLoopback: boolean;
    };

    expect(report.ok).toBe(false);
    expect(providerCheck).toMatchObject({
      status: "fail",
      className: "provider.ollama_non_loopback",
    });
    expect(providerFacts).toMatchObject({
      selected: "none",
      ollamaBaseUrlLoopback: false,
    });
    expect(JSON.stringify(report)).not.toContain("https://example.com:11434");
  });

  it("redacts credentials, token contents, prompts, precise GPS, and raw payload canaries", () => {
    const raw = `OPENAI_API_KEY=sk-live-secret refresh_token="garmin-refresh" prompt="what did I say" lat=46.123456 lon=13.987654 rawPayload="connector body"`;
    const redacted = redactDiagnosticValue(raw);
    expect(redacted).not.toContain("sk-live-secret");
    expect(redacted).not.toContain("garmin-refresh");
    expect(redacted).not.toContain("what did I say");
    expect(redacted).not.toContain("46.123456");
    expect(redacted).not.toContain("connector body");
    expect(redactDiagnosticValue({ apiKey: "sk-live-secret" })).toEqual({
      apiKey: "<redacted>",
    });
  });
});
