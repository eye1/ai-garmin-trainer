import { safeFailureDiagnostic } from "../diagnostics/provider-failure";
import { providerFailureMeaning } from "../diagnostics/provider-failure-rules";
export {
  safeFailureDiagnostic,
  safeFailureCategory,
} from "../diagnostics/provider-failure";

export const CHATGPT_PLAN_USAGE_LIMIT =
  "You've reached your ChatGPT plan's usage limit for connected apps.";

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

function sdkFailure(error: unknown) {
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
      const fields = [candidate.data?.error?.type, candidate.data?.error?.code];
      const contextCode = fields.find(
        (value): value is string =>
          typeof value === "string" && providerTypes.has(value),
      );
      const category =
        fields.find(
          (value) =>
            value === "model_not_found" || value === "insufficient_quota",
        ) ??
        fields.find(
          (value) =>
            value === "billing_error" || value === "credit_balance_error",
        ) ??
        `http_${status}`;
      return { status, contextCode, category };
    }
    current = candidate.lastError;
  }
  return undefined;
}

function readProviderFailure(provider: string | undefined, error: unknown) {
  if (provider === "chatgpt" && error && typeof error === "object") {
    const diagnostic = safeFailureDiagnostic(
      (error as { failure?: unknown }).failure,
    );
    if (diagnostic) return { diagnostic };
  }
  const sdk = sdkFailure(error);
  return {
    diagnostic:
      sdk &&
      safeFailureDiagnostic({
        category: sdk.category,
        stage: "upstream_request",
        status: sdk.status,
      }),
    contextCode: sdk?.contextCode,
  };
}

export function providerFailureDiagnostic(
  provider: string | undefined,
  error: unknown,
) {
  return error instanceof ProviderRequestFailure
    ? error.failure
    : readProviderFailure(provider, error).diagnostic;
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
  const { diagnostic, contextCode } = readProviderFailure(provider, error);
  const { kind, httpKind } = providerFailureMeaning(diagnostic);
  if (kind === "plan_limit")
    return `${CHATGPT_PLAN_USAGE_LIMIT} Wait and try again, or choose another model. No alternate model was selected.`;
  const adviceKind =
    kind === "quota"
      ? kind
      : httpKind === "sign_in" || httpKind === "denied"
        ? "http_credentials"
        : (httpKind ?? kind);
  const errorClass =
    error instanceof TypeError
      ? "TypeError"
      : error instanceof SyntaxError
        ? "SyntaxError"
        : error instanceof Error
          ? "Error"
          : "NonErrorThrown";
  const http = diagnostic?.status;
  const advice: Partial<Record<typeof adviceKind, string>> = {
    quota: "API quota exhausted. Check provider billing.",
    credits: "API credits or balance exhausted. Check provider billing.",
    sign_in: "could not sign in. Renew your sign-in in Settings.",
    http_credentials:
      "authentication/permission failed. Check the selected connection in Settings.",
    model_unavailable:
      "model is not available on this connection. Choose another model.",
    timeout: "request timed out. Try again when ready.",
    interrupted:
      "connection to the provider was interrupted. Check your connection and try again.",
    rate_limit: "rate limit reached. Retry later.",
    rejected:
      "rejected the model or chat/tool request. Check model and tool support.",
    service: "service could not complete the request.",
  };
  const knownAdvice = advice[adviceKind];
  const cause =
    knownAdvice ??
    (error instanceof Error && error.message === "provider_timeout"
      ? "request deadline expired."
      : "request did not return a usable response.");
  const context = [
    http !== undefined && (http >= 400 || !knownAdvice) && `HTTP ${http}`,
    diagnostic?.stage.replaceAll("_", " "),
    contextCode ?? diagnostic?.category,
    !diagnostic ? errorClass : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  return `${label} ${cause}${context ? ` (${context})` : ""} No alternate model was selected.`;
}
