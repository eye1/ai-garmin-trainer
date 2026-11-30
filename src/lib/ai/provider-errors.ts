import { safeFailureDiagnostic } from "../diagnostics/provider-failure";
// Compatibility exports for existing adapter and debug consumers.
export {
  safeFailureDiagnostic,
  safeFailureCategory,
  RECEIPT_CALL_DIFFERENCES,
  SDK_DROPPED_KINDS,
} from "../diagnostics/provider-failure";

export function providerFailureDiagnostic(
  provider: string | undefined,
  error: unknown,
) {
  return provider === "chatgpt" && error && typeof error === "object"
    ? safeFailureDiagnostic((error as { failure?: unknown }).failure)
    : undefined;
}

/** SDK retries may wrap the final HTTP error. Inspect only a bounded chain. */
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
      data?: unknown;
    };
    if (typeof candidate.statusCode === "number") {
      // Anthropic's structured error.type is a closed token, never message text.
      const data = candidate.data as { error?: { type?: unknown } } | undefined;
      const type = data?.error?.type;
      return {
        status: candidate.statusCode,
        ...(typeof type === "string" && /^[a-z_]{1,64}$/.test(type)
          ? { errorType: type }
          : {}),
      };
    }
    current = candidate.lastError;
  }
  return {};
}

function anthropicFailureMessage(error: unknown): string {
  const { status, errorType } = boundedStatus(error);
  const tail = "No alternate model was selected.";
  if (
    status === 402 ||
    (status === 400 && /billing|credit/.test(errorType ?? ""))
  )
    return `Anthropic API credits or balance exhausted. Plan credits refresh monthly, or add credits in the Claude Console. ${tail}`;
  if (status === 401 || status === 403)
    return `Anthropic authentication/permission failed. Check the Console API key and its organization. ${tail}`;
  if (status === 429)
    return `Anthropic rate limit reached. Retry later. ${tail}`;
  if (status === 400 || status === 404 || status === 413 || status === 422)
    return `Anthropic rejected the model or chat/tool request. Check the model ID and tool support. ${tail}`;
  return `Anthropic unavailable or overloaded, or returned an invalid response. Retry later. ${tail}`;
}

/** Do not persist upstream error text, headers, or response bodies. */
export function providerFailureMessage(
  provider: string | undefined,
  error: unknown,
): string {
  if (provider === "chatgpt") {
    const category = providerFailureDiagnostic(provider, error)?.category;
    return `ChatGPT plan request unavailable${category ? ` (${category})` : ""}. Check the connection or model in native Settings; no paid fallback.`;
  }
  if (provider === "anthropic") return anthropicFailureMessage(error);
  if (provider !== "openrouter")
    return error instanceof Error ? error.message : "provider_exception";

  const { status } = boundedStatus(error);
  if (status === 401 || status === 403)
    return "OpenRouter provider authentication/permission failed. Check the API key and account routing/privacy settings.";
  if (status === 429)
    return "OpenRouter provider rate limit reached. Retry later; no alternate model was selected.";
  if (status === 400 || status === 404 || status === 422)
    return "OpenRouter provider rejected the model or chat/tool request. Check OPENROUTER_MODEL and tool support; no alternate model was selected.";
  return "OpenRouter provider unavailable or returned an invalid response. Retry later and check model availability; no alternate model was selected.";
}
