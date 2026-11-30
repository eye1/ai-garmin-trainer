import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import { z } from "zod";
import {
  currentSchemaVersion,
  LATEST_SCHEMA_VERSION,
  runIntegrityCheck,
} from "../db/migrations";
import { aiProviderStatus, isLoopbackAiBaseUrl } from "../ai/providers";
import { getOptionalEnv, hasConfiguredSecret } from "../env";
import {
  isLoopbackUrl,
  OLLAMA_DEFAULT_BASE_URL,
  OLLAMA_DEFAULT_EMBEDDING_MODEL,
} from "../memory/config";
import { redactDiagnosticValue } from "./redaction";

type DoctorStatus = "pass" | "warn" | "fail";
type DoctorCheck = {
  id: string;
  status: DoctorStatus;
  className: string;
  message: string;
  remediation?: string;
};
export type DoctorReport = {
  ok: boolean;
  generatedAt: string;
  contractVersion: 1;
  supportedBoundary: string;
  facts: Record<string, unknown>;
  checks: DoctorCheck[];
};

function check(
  checks: DoctorCheck[],
  status: DoctorStatus,
  id: string,
  className: string,
  message: string,
  remediation?: string,
): void {
  checks.push({ id, status, className, message, remediation });
}

function parseMajor(version: string): number {
  return Number(version.replace(/^v/, "").split(".")[0] ?? 0);
}

function commandVersion(command: string, args = ["--version"]): string | null {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .slice(0, 80);
  } catch {
    return null;
  }
}

function loopbackHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname;
    return ["localhost", "127.0.0.1", "::1"].includes(host);
  } catch {
    return false;
  }
}

type OllamaProbe = {
  ok: boolean;
  className: string;
  message: string;
  remediation?: string;
};

function configuredOllamaModel(model: string): string {
  return model === "text-embedding-3-small"
    ? OLLAMA_DEFAULT_EMBEDDING_MODEL
    : model;
}

function ollamaEndpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/api/embed`;
}

function ollamaChatEndpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

function probeOllamaEmbedding(
  baseUrl: string,
  model: string,
  timeoutMs: string,
): OllamaProbe {
  if (!isLoopbackUrl(baseUrl))
    return {
      ok: false,
      className: "memory.ollama_non_loopback",
      message:
        "Ollama memory embeddings are configured with a non-loopback base URL; value content is not printed.",
      remediation:
        "Set MEMORY_EMBEDDING_BASE_URL=http://127.0.0.1:11434 or leave it unset for the local default.",
    };
  const timeoutSeconds = Math.max(
    1,
    Math.ceil(Number.parseInt(timeoutMs, 10) / 1000) || 8,
  ).toString();
  try {
    const output = execFileSync(
      "curl",
      [
        "-sS",
        "--max-time",
        timeoutSeconds,
        "-X",
        "POST",
        ollamaEndpoint(baseUrl),
        "-H",
        "content-type: application/json",
        "--data",
        JSON.stringify({ model, input: "memory readiness probe" }),
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const parsed = JSON.parse(output) as {
      embeddings?: unknown[];
      embedding?: unknown;
      error?: unknown;
    };
    const vector = parsed.embeddings?.[0] ?? parsed.embedding;
    if (
      Array.isArray(vector) &&
      vector.length > 0 &&
      vector.every(
        (value) => typeof value === "number" && Number.isFinite(value),
      )
    )
      return {
        ok: true,
        className: "memory.ollama_ready",
        message: `Ollama embedding model ${model} returned a valid local vector; vector content is not printed.`,
      };
    const error = typeof parsed.error === "string" ? parsed.error : "";
    if (error.toLowerCase().includes("not found"))
      return {
        ok: false,
        className: "memory.ollama_model_missing",
        message: `Ollama embedding model ${model} is not available locally.`,
        remediation: `Run ollama pull ${model}, then rerun npm run doctor.`,
      };
    return {
      ok: false,
      className: "memory.ollama_invalid_embedding",
      message: `Ollama embedding model ${model} did not return a valid embedding vector; vector content is not printed.`,
      remediation:
        "Confirm the configured model supports embeddings, or set MEMORY_EMBEDDING_MODEL=nomic-embed-text.",
    };
  } catch {
    return {
      ok: false,
      className: "memory.ollama_unavailable",
      message:
        "Ollama embedding probe could not reach the local daemon or timed out.",
      remediation:
        "Start Ollama on the local machine, verify http://127.0.0.1:11434 is reachable, and rerun npm run doctor.",
    };
  }
}

function probeOllamaChat(
  baseUrl: string,
  model: string,
  timeoutMs: string,
): OllamaProbe {
  if (!isLoopbackAiBaseUrl(baseUrl))
    return {
      ok: false,
      className: "provider.ollama_non_loopback",
      message:
        "Ollama chat is configured with a non-loopback base URL; value content is not printed.",
      remediation:
        "Set OLLAMA_BASE_URL=http://127.0.0.1:11434/v1 or leave it unset for the local default.",
    };
  const timeoutSeconds = Math.max(
    1,
    Math.ceil(Number.parseInt(timeoutMs, 10) / 1000) || 8,
  ).toString();
  try {
    const output = execFileSync(
      "curl",
      [
        "-sS",
        "--max-time",
        timeoutSeconds,
        "-X",
        "POST",
        ollamaChatEndpoint(baseUrl),
        "-H",
        "content-type: application/json",
        "--data",
        JSON.stringify({
          model,
          messages: [{ role: "user", content: "doctor readiness probe" }],
          max_tokens: 1,
          stream: false,
        }),
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const parsed = JSON.parse(output) as {
      choices?: Array<{ message?: { content?: unknown } }>;
      error?: unknown;
    };
    if (typeof parsed.choices?.[0]?.message?.content === "string")
      return {
        ok: true,
        className: "provider.ollama_chat_ready",
        message: `Ollama chat model ${model} answered a local readiness probe; response content is not printed.`,
      };
    const error = typeof parsed.error === "string" ? parsed.error : "";
    if (error.toLowerCase().includes("not found"))
      return {
        ok: false,
        className: "provider.ollama_model_missing",
        message: `Ollama chat model ${model} is not available locally.`,
        remediation: `Run ollama pull ${model}, then rerun npm run doctor.`,
      };
    return {
      ok: false,
      className: "provider.ollama_invalid_response",
      message:
        "Ollama chat readiness probe returned an invalid OpenAI-compatible response; response content is not printed.",
      remediation:
        "Confirm OLLAMA_BASE_URL points at the /v1 OpenAI-compatible endpoint and the configured model supports chat.",
    };
  } catch {
    return {
      ok: false,
      className: "provider.ollama_unavailable",
      message:
        "Ollama chat probe could not reach the local daemon or timed out.",
      remediation:
        "Start Ollama on the local machine, verify http://127.0.0.1:11434/v1 is reachable, and rerun npm run doctor.",
    };
  }
}

function databaseFacts(databasePath: string): Record<string, unknown> {
  if (!existsSync(databasePath)) return { configured: true, exists: false };
  try {
    const db = new Database(databasePath, {
      readonly: true,
      fileMustExist: true,
    });
    const facts = {
      configured: true,
      exists: true,
      schemaVersion: currentSchemaVersion(db),
      latestSchemaVersion: LATEST_SCHEMA_VERSION,
      integrity: runIntegrityCheck(db),
    };
    db.close();
    return facts;
  } catch (error) {
    return {
      configured: true,
      exists: true,
      errorClass: "database.unreadable",
      error: error instanceof Error ? error.message : "unreadable database",
    };
  }
}

export function runDoctor(
  input: Record<string, string | undefined> = process.env,
): DoctorReport {
  const checks: DoctorCheck[] = [];
  const nodeVersion = process.version;
  const npmVersion = commandVersion("npm");

  if (parseMajor(nodeVersion) >= 22) {
    check(
      checks,
      "pass",
      "runtime.node",
      "runtime.supported",
      `Node ${nodeVersion} is supported.`,
    );
  } else {
    check(
      checks,
      "fail",
      "runtime.node",
      "runtime.unsupported_node",
      `Node ${nodeVersion} is below the supported source-beta minimum of 22.x.`,
      "Install Node 22 or newer before running the app.",
    );
  }

  const platformSupported =
    process.platform === "darwin" || process.platform === "linux";
  check(
    checks,
    platformSupported ? "pass" : "warn",
    "runtime.platform",
    platformSupported
      ? "runtime.supported_platform"
      : "runtime.unsupported_platform",
    `${process.platform}/${process.arch} detected; macOS Apple Silicon is primary and Ubuntu x64 is secondary for source beta.`,
    platformSupported
      ? undefined
      : "Use macOS Apple Silicon or Ubuntu LTS for supported clean-machine validation.",
  );

  let env = getOptionalEnv(input);
  let envError: string | null = null;
  try {
    env = getOptionalEnv(input);
  } catch (error) {
    envError =
      error instanceof z.ZodError
        ? error.issues.map((i) => i.path.join(".")).join(", ")
        : String(error);
  }

  if (envError) {
    check(
      checks,
      "fail",
      "config.env_parse",
      "config.invalid_env",
      `Environment could not be parsed: ${envError}.`,
      "Copy .env.example to .env.local and correct URL/date/provider values.",
    );
  }

  check(
    checks,
    "pass",
    "config.garmin_history_start_date",
    "config.optional_history_limit",
    env.GARMIN_HISTORY_START_DATE
      ? "An optional history exploration limit is configured; it does not prove remote coverage."
      : "Automatic bounded Garmin history discovery is configured; no start date is required.",
  );

  const provider = aiProviderStatus(env);
  const providerKeyPresent = Boolean(provider.selected);
  check(
    checks,
    providerKeyPresent ? "pass" : "fail",
    "provider.key",
    providerKeyPresent
      ? "provider.configured"
      : (provider.failureClass ?? "provider.missing_key"),
    providerKeyPresent
      ? `AI provider ${provider.selected}/${provider.modelName} is selected by ${provider.selectionMode} configuration; provider configuration values are not printed.`
      : `No usable AI provider configuration is available for ${provider.requested}; missing and placeholder key values are treated as absent.`,
    providerKeyPresent ? undefined : provider.remediation,
  );

  if (provider.selected === "openrouter") {
    check(
      checks,
      "warn",
      "provider.openrouter_remote",
      "provider.openrouter_not_probed",
      "OpenRouter configuration is present; remote model availability, authentication and tool support have not been probed.",
      "Run a bounded loopback chat/tool smoke with the configured model. Free models may be unavailable or rate limited; no automatic model substitution is used.",
    );
  }

  if (provider.selected === "anthropic") {
    check(
      checks,
      "warn",
      "provider.anthropic_remote",
      "provider.anthropic_not_probed",
      "Anthropic configuration is present; remote model availability, authentication, tool support and API credit balance have not been probed.",
      "Run a bounded chat/tool smoke with the configured model. Plan credits and balance are visible only in the Claude Console; no automatic model substitution is used.",
    );
  }

  if (provider.selected === "ollama") {
    const probe = probeOllamaChat(
      env.OLLAMA_BASE_URL,
      env.OLLAMA_MODEL,
      env.MEMORY_TIMEOUT_MS,
    );
    check(
      checks,
      probe.ok ? "pass" : "fail",
      "provider.ollama_chat",
      probe.className,
      probe.message,
      probe.remediation,
    );
  }

  const memoryEnabled = ["1", "true", "yes", "on"].includes(
    env.MEMORY_ENABLED.toLowerCase(),
  );
  const memoryEmbeddingModel =
    env.MEMORY_EMBEDDING_PROVIDER === "ollama"
      ? configuredOllamaModel(env.MEMORY_EMBEDDING_MODEL)
      : env.MEMORY_EMBEDDING_MODEL;
  const memoryEmbeddingConfigured =
    env.MEMORY_EMBEDDING_PROVIDER === "deterministic" ||
    (env.MEMORY_EMBEDDING_PROVIDER === "openai" &&
      hasConfiguredSecret(env.OPENAI_API_KEY)) ||
    env.MEMORY_EMBEDDING_PROVIDER === "ollama";
  if (memoryEnabled && env.MEMORY_EMBEDDING_PROVIDER === "ollama") {
    const probe = probeOllamaEmbedding(
      env.MEMORY_EMBEDDING_BASE_URL?.trim() || OLLAMA_DEFAULT_BASE_URL,
      memoryEmbeddingModel,
      env.MEMORY_TIMEOUT_MS,
    );
    check(
      checks,
      probe.ok ? "pass" : "fail",
      "memory.embedding",
      probe.className,
      probe.message,
      probe.remediation,
    );
  } else {
    check(
      checks,
      !memoryEnabled || memoryEmbeddingConfigured ? "pass" : "fail",
      "memory.embedding",
      !memoryEnabled || memoryEmbeddingConfigured
        ? "memory.embedding_configured_or_disabled"
        : "memory.embedding_missing_openai_key",
      memoryEnabled
        ? `Embedded SQLite memory embedding provider ${env.MEMORY_EMBEDDING_PROVIDER}/${memoryEmbeddingModel} ${memoryEmbeddingConfigured ? "is configured" : "is missing a valid OpenAI key or deterministic mode"}; key value is not printed.`
        : "Embedded SQLite memory is disabled; embedding key is not required.",
      !memoryEnabled || memoryEmbeddingConfigured
        ? undefined
        : "Set a valid OPENAI_API_KEY, MEMORY_EMBEDDING_PROVIDER=ollama with a local embedding model, or MEMORY_EMBEDDING_PROVIDER=deterministic before enabling memory; DeepSeek chat does not imply embeddings.",
    );
  }
  check(
    checks,
    "pass",
    "memory.vector",
    "memory.sqlite_embedded",
    memoryEnabled
      ? "Semantic memory vectors persist in the app-owned SQLite database; no hosted/vector sidecar service is configured."
      : "Semantic memory is disabled; embedded SQLite vector storage will be used when enabled.",
  );

  // The official Personal API key lives only in native private Settings and
  // reaches the owned backend as a startup capability; this source CLI never
  // reads it, contacts Garmin or needs Python/uv/uvx for Garmin access.
  check(
    checks,
    "pass",
    "garmin.connection",
    "garmin.native_settings_owned",
    "Garmin uses the official Personal API with a key saved in native desktop Settings; doctor does not read the key or contact Garmin.",
  );

  const loopback = loopbackHost(env.NEXT_PUBLIC_APP_URL);
  check(
    checks,
    loopback ? "pass" : "fail",
    "network.loopback",
    loopback ? "network.loopback_only" : "network.unsupported_exposure",
    `Configured app URL is ${loopback ? "loopback/local" : "not loopback"}; LAN/public exposure is unsupported.`,
    loopback
      ? undefined
      : "Keep NEXT_PUBLIC_APP_URL on loopback for diagnostics; launch the Tauri app using docs/desktop.md, never expose its backend.",
  );

  const dbFacts = databaseFacts(env.DATABASE_PATH);
  const dbIntegrity = dbFacts.integrity;
  check(
    checks,
    dbIntegrity === "ok" || dbFacts.exists === false ? "pass" : "fail",
    "database.integrity",
    dbIntegrity === "ok" || dbFacts.exists === false
      ? "database.ready_or_new"
      : "database.integrity_failed",
    dbFacts.exists === false
      ? "SQLite database does not exist yet; migration will create it."
      : `SQLite schema version ${dbFacts.schemaVersion ?? "unknown"}/${LATEST_SCHEMA_VERSION}; integrity ${dbIntegrity ?? "unknown"}.`,
    dbIntegrity === "ok" || dbFacts.exists === false
      ? undefined
      : "Stop the app, restore from a known-good backup, and rerun npm run db:migrate.",
  );

  const facts = redactDiagnosticValue({
    nodeVersion,
    npmVersion: npmVersion ?? "missing",
    platform: process.platform,
    arch: process.arch,
    appUrlLoopback: loopback,
    database: dbFacts,
    garmin: {
      access: "official-personal-api",
      settingsOwner: "native-desktop",
    },
    provider: {
      requested: provider.requested,
      selected: provider.selected ?? "none",
      selectionMode: provider.selectionMode ?? "none",
      model: provider.modelName ?? "none",
      keyPresent: providerKeyPresent,
      deepseekKeyPresent: provider.deepseekKeyConfigured,
      openaiKeyPresent: provider.openaiKeyConfigured,
      openrouterKeyPresent: provider.openrouterKeyConfigured,
      anthropicKeyPresent: provider.anthropicKeyConfigured,
      ollamaBaseUrlLoopback: provider.ollamaBaseUrlLoopback,
    },
    memory: {
      enabled: memoryEnabled,
      provider: "app-sqlite-vector",
      vectorProvider: "sqlite",
      embeddingProvider: env.MEMORY_EMBEDDING_PROVIDER,
      embeddingConfigured: memoryEmbeddingConfigured,
      embeddingModel: memoryEmbeddingModel,
      ollamaBaseUrlLoopback:
        env.MEMORY_EMBEDDING_PROVIDER === "ollama"
          ? isLoopbackUrl(
              env.MEMORY_EMBEDDING_BASE_URL?.trim() || OLLAMA_DEFAULT_BASE_URL,
            )
          : undefined,
    },
  }) as Record<string, unknown>;

  return {
    ok: checks.every((item) => item.status !== "fail"),
    generatedAt: new Date().toISOString(),
    contractVersion: 1,
    supportedBoundary:
      "local source beta with official Garmin Personal API access; macOS Apple Silicon primary, Ubuntu LTS secondary; LAN/public exposure unsupported",
    facts,
    checks,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  return [
    `Source-beta doctor: ${report.ok ? "PASS" : "FAIL"}`,
    `Boundary: ${report.supportedBoundary}`,
    ...report.checks.map(
      (item) =>
        `${item.status.toUpperCase()} ${item.id} [${item.className}]: ${item.message}${item.remediation ? ` Remediation: ${item.remediation}` : ""}`,
    ),
  ].join("\n");
}
