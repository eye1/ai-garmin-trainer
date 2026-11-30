import { safeFailureDiagnostic } from "../diagnostics/provider-failure";
export {
  safeFailureDiagnostic,
  safeFailureCategory,
  RECEIPT_CALL_DIFFERENCES,
  SDK_DROPPED_KINDS,
} from "../diagnostics/provider-failure";

const providerTypes = new Set([
  "invalid_request_error",
  "authentication_error",
  "billing_error",
  "credit_balance_error",
  "permission_error",
  "not_found_error",
  "request_too_large",
  "rate_limit_error",
  "api_error",
  "overloaded_error",
  "insufficient_quota",
  "rate_limit_exceeded",
  "server_error",
  "invalid_api_key",
  "model_not_found",
  "context_length_exceeded",
]);

/** A bounded SDK projection: no text, body, request fields or arbitrary identifiers. */
function boundedStatus(error: unknown): {
  status?: number;
  errorType?: string;
} {
  let current = error;
  for (let depth = 0; depth < 3; depth += 1) {
    if (!current || typeof current !== "object") break;
    const candidate = current as {
      statusCode?: unknown;
      lastError?: unknown;
      data?: { error?: { type?: unknown; code?: unknown } };
    };
    const status = candidate.statusCode;
    if (
      typeof status === "number" &&
      Number.isInteger(status) &&
      status >= 100 &&
      status <= 599
    ) {
      const errorType = [
        candidate.data?.error?.type,
        candidate.data?.error?.code,
      ].find(
        (value): value is string =>
          typeof value === "string" && providerTypes.has(value),
      );
      return { status, ...(errorType ? { errorType } : {}) };
    }
    current = candidate.lastError;
  }
  return {};
}

export function providerFailureDiagnostic(
  provider: string | undefined,
  error: unknown,
) {
  if (error instanceof ProviderRequestFailure) return error.failure;
  if (provider === "chatgpt" && error && typeof error === "object") {
    const failure = safeFailureDiagnostic(
      (error as { failure?: unknown }).failure,
    );
    if (failure) return failure;
  }
  const { status } = boundedStatus(error);
  return status === undefined
    ? undefined
    : safeFailureDiagnostic({
        category: `http_${status}`,
        stage: "upstream_request",
        status,
      });
}

function providerLabel(provider: string | undefined) {
  return (
    new Map([
      ["chatgpt", "ChatGPT plan"],
      ["openai", "OpenAI"],
      ["anthropic", "Anthropic"],
      ["openrouter", "OpenRouter"],
      ["deepseek", "DeepSeek"],
      ["ollama", "Ollama"],
    ]).get(provider ?? "") ?? "Configured model provider"
  );
}

export class ProviderRequestFailure extends Error {
  readonly failure: ReturnType<typeof safeFailureDiagnostic>;
  constructor(
    readonly code: string,
    provider: string | undefined,
    error: unknown,
  ) {
    super(providerFailureMessage(provider, error));
    this.name = "ProviderRequestFailure";
    this.failure = providerFailureDiagnostic(provider, error);
  }
}

export function providerFailureMessage(
  provider: string | undefined,
  error: unknown,
): string {
  if (error instanceof ProviderRequestFailure) return error.message;
  const label = providerLabel(provider);
  const { status, errorType } = boundedStatus(error);
  const diagnostic = providerFailureDiagnostic(provider, error);
  const errorClass =
    error instanceof TypeError
      ? "TypeError"
      : error instanceof SyntaxError
        ? "SyntaxError"
        : error instanceof Error
          ? "Error"
          : "NonErrorThrown";
  const http = status ?? diagnostic?.status;
  const context = [
    http && `HTTP ${http}`,
    diagnostic?.stage.replaceAll("_", " "),
    errorType ?? diagnostic?.category,
    !diagnostic ? errorClass : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const cause =
    http === 402 ||
    (http === 400 &&
      (errorType === "billing_error" || errorType === "credit_balance_error"))
      ? "API credits or balance exhausted. Check provider billing."
      : http === 401 || http === 403
        ? "authentication/permission failed. Check the selected connection in Settings."
        : http === 429
          ? "rate limit reached. Retry later."
          : http === 400 || http === 404 || http === 413 || http === 422
            ? "rejected the model or chat/tool request. Check model and tool support."
            : http && http >= 500
              ? "service could not complete the request."
              : error instanceof Error && error.message === "provider_timeout"
                ? "request deadline expired."
                : "request did not return a usable response.";
  return `${label} ${cause}${context ? ` (${context})` : ""} No alternate model was selected.`;
}
