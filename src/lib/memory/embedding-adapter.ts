import { createHash } from "node:crypto";
import { LocalFailure, localException } from "../diagnostics/local-failure";
import type { MemoryRuntimeConfig } from "./config";

function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timer = new Promise<never>((_, reject) => {
    timeout = setTimeout(
      () =>
        reject(
          new LocalFailure("memory_embedding_timeout", `${label} timed out.`),
        ),
      timeoutMs,
    );
  });
  return Promise.race([operation, timer]).finally(() => {
    if (timeout) clearTimeout(timeout);
  });
}

export function stableId(prefix: string, parts: string[]): string {
  return `${prefix}-${createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 24)}`;
}

function deterministicEmbedding(text: string, dims: number): number[] {
  const vector = Array.from({ length: dims }, () => 0);
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const word of words) {
    const digest = createHash("sha256").update(word).digest();
    const index = digest.readUInt32BE(0) % dims;
    const sign = digest[4]! % 2 === 0 ? 1 : -1;
    vector[index] += sign;
  }
  return normalize(vector);
}

function normalize(vector: number[]): number[] {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm > 0 ? vector.map((value) => value / norm) : vector;
}

function providerVector(vector: unknown, label: string): number[] {
  if (
    !Array.isArray(vector) ||
    vector.length === 0 ||
    !vector.every(
      (value) => typeof value === "number" && Number.isFinite(value),
    )
  )
    throw new LocalFailure(
      "memory_embedding_invalid_vector",
      `${label} response did not contain a nonempty finite vector.`,
    );
  const normalized = normalize(vector);
  if (!normalized.some((value) => value !== 0))
    throw new LocalFailure(
      "memory_embedding_invalid_vector",
      `${label} vector could not be normalized to nonzero values.`,
    );
  return normalized;
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${path}`;
}

async function embeddingResponse<T>(
  operation: Promise<Response>,
  label: string,
  timeout: number,
  missingModel?: string,
): Promise<T> {
  let response: Response;
  try {
    response = await withTimeout(operation, timeout, label);
  } catch (error) {
    if (error instanceof LocalFailure) throw error;
    const { code, errorClass } = localException(error);
    throw new LocalFailure(
      "memory_embedding_transport_failed",
      `${label} request did not complete (${code ?? errorClass}).`,
      error,
    );
  }
  if (!response.ok) {
    const recovery =
      response.status === 404 && missingModel
        ? `; model not found, run ollama pull ${missingModel}`
        : "";
    throw new LocalFailure(
      "memory_embedding_http_failed",
      `${label} returned HTTP ${response.status}${recovery}.`,
    );
  }
  try {
    return (await response.json()) as T;
  } catch (error) {
    throw new LocalFailure(
      "memory_embedding_response_invalid",
      `${label} returned an unreadable JSON response.`,
      error,
    );
  }
}

export function createEmbedding(config: MemoryRuntimeConfig) {
  return async function embedding(text: string): Promise<number[]> {
    if (config.embeddingProvider === "deterministic")
      return deterministicEmbedding(text, config.embeddingDims);
    if (config.embeddingProvider === "ollama") {
      const url = joinUrl(config.embeddingBaseUrl!, "/api/embed");
      const body = await embeddingResponse<{
        embeddings?: unknown[];
        embedding?: unknown;
      } | null>(
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: config.embeddingModel, input: text }),
        }),
        "memory embedding Ollama",
        config.timeoutMs,
        config.embeddingModel,
      );
      return providerVector(
        body?.embeddings?.[0] ?? body?.embedding,
        "memory embedding Ollama",
      );
    }
    if (!config.embeddingApiKey)
      throw new LocalFailure(
        "memory_embedding_key_missing",
        "Memory embedding provider key is missing.",
      );
    const url = joinUrl(
      config.embeddingBaseUrl ?? "https://api.openai.com/v1",
      "/embeddings",
    );
    const body = await embeddingResponse<{
      data?: Array<{ embedding?: unknown }>;
    } | null>(
      fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.embeddingApiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: config.embeddingModel,
          input: text,
          dimensions: config.embeddingDims,
        }),
      }),
      "memory embedding",
      config.timeoutMs,
    );
    return providerVector(body?.data?.[0]?.embedding, "memory embedding");
  };
}
