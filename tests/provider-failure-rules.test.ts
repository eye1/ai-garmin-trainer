import { expect, it } from "vitest";
import {
  providerFailureDiagnostic,
  providerFailureMessage,
} from "@/lib/ai/provider-errors";
import type { ProviderFailureDiagnostic } from "@/lib/ai/debug-types";
import { providerFailureMeaning } from "@/lib/diagnostics/provider-failure-rules";

const privateText = "Private provider text claiming insufficient_quota";
const api = (statusCode: number, code?: string, type?: string) => ({
  statusCode,
  data: { error: { type, code, message: privateText } },
});
const openai = (error: unknown) => ({ provider: "openai", error });
const chatgpt = (
  category: string,
  stage: ProviderFailureDiagnostic["stage"] = "upstream_read",
  status?: number,
) => ({
  provider: "chatgpt",
  error: { failure: { category, stage, status, message: privateText } },
});

it.each([
  [
    "SDK retry wrapper with API quota",
    openai({ lastError: api(429, "insufficient_quota", "rate_limit_error") }),
    "insufficient_quota",
    "quota",
    false,
    /API quota exhausted.*Check provider billing.*HTTP 429/,
  ],
  [
    "quota in HTTP 200 stream",
    chatgpt("insufficient_quota", "upstream_read", 200),
    "insufficient_quota",
    "quota",
    false,
    /API quota exhausted.*Check provider billing/,
  ],
  [
    "HTTP 402",
    openai(api(402)),
    "http_402",
    "credits",
    false,
    /credits or balance exhausted.*provider billing/,
  ],
  [
    "400 with billing code",
    openai(api(400, "billing_error")),
    "billing_error",
    "credits",
    false,
    /credits or balance exhausted.*provider billing/,
  ],
  [
    "400 with credit balance type",
    openai(api(400, undefined, "credit_balance_error")),
    "credit_balance_error",
    "credits",
    false,
    /credits or balance exhausted.*provider billing/,
  ],
  [
    "400 with a billing code and a generic SDK type",
    openai(api(400, "billing_error", "invalid_request_error")),
    "billing_error",
    "credits",
    false,
    /credits or balance exhausted.*provider billing.*HTTP 400/,
  ],
  [
    "400 with a credit balance code and a generic SDK type",
    openai(api(400, "credit_balance_error", "invalid_request_error")),
    "credit_balance_error",
    "credits",
    false,
    /credits or balance exhausted.*provider billing.*HTTP 400/,
  ],
  [
    "ChatGPT sign-in",
    chatgpt("connection_unavailable", "native_credential"),
    "connection_unavailable",
    "sign_in",
    false,
    /Renew your sign-in in Settings/,
  ],
  [
    "provider deadline",
    chatgpt("deadline_exceeded", "generation"),
    "deadline_exceeded",
    "timeout",
    true,
    /request timed out/,
  ],
  [
    "HTTP 408",
    openai(api(408)),
    "http_408",
    "timeout",
    true,
    /request timed out.*HTTP 408/,
  ],
  [
    "interrupted stream",
    chatgpt("stream_interrupted"),
    "stream_interrupted",
    "interrupted",
    true,
    /connection to the provider was interrupted/,
  ],
  [
    "interrupted request",
    chatgpt("request_interrupted", "upstream_request"),
    "request_interrupted",
    "interrupted",
    true,
  ],
  [
    "failed transport",
    chatgpt("provider_transport_failed"),
    "provider_transport_failed",
    "interrupted",
    true,
  ],
  [
    "stream model missing",
    chatgpt("model_not_found", "upstream_read", 200),
    "model_not_found",
    "model_unavailable",
    false,
    /model is not available.*Choose another model/,
  ],
  [
    "stream rate limit",
    chatgpt("rate_limit_exceeded", "upstream_read", 200),
    "rate_limit_exceeded",
    "rate_limit",
    true,
    /rate limit reached.*Retry later/,
  ],
  [
    "ChatGPT connected-app usage limit",
    chatgpt("subscription_sharing_usage_limit_exceeded", "upstream_read", 200),
    "subscription_sharing_usage_limit_exceeded",
    "plan_limit",
    false,
    /ChatGPT plan's usage limit for connected apps/,
  ],
  ["HTTP 400", openai(api(400)), "http_400", "rejected", false],
  [
    "HTTP 401",
    openai(api(401)),
    "http_401",
    "sign_in",
    false,
    /authentication\/permission failed.*HTTP 401/,
  ],
  [
    "HTTP 403",
    openai(api(403)),
    "http_403",
    "denied",
    false,
    /authentication\/permission failed.*HTTP 403/,
  ],
  [
    "HTTP 404 with model code",
    openai(api(404, "model_not_found", "invalid_request_error")),
    "model_not_found",
    "model_unavailable",
    false,
    /rejected the model.*HTTP 404/,
  ],
  ["HTTP 404 alone", openai(api(404)), "http_404", "rejected", false],
  [
    "text-only quota with HTTP 429",
    openai(api(429)),
    "http_429",
    "rate_limit",
    true,
    /rate limit reached.*HTTP 429/,
  ],
  [
    "ChatGPT non-200 HTTP error",
    chatgpt("http_429", "upstream_request", 429),
    "http_429",
    "rate_limit",
    true,
    /rate limit reached.*HTTP 429/,
  ],
  [
    "HTTP 503",
    openai(api(503)),
    "http_503",
    "service",
    true,
    /service could not complete.*HTTP 503/,
  ],
  [
    "connection changed",
    chatgpt("connection_invalidated", "native_poll"),
    "connection_invalidated",
    "connection_changed",
    false,
    /did not return a usable response/,
  ],
  [
    "stale admission",
    chatgpt("admission_invalidated", "local_admission"),
    "admission_invalidated",
    "connection_changed",
    false,
  ],
  [
    "aborted",
    chatgpt("request_aborted", "aborted"),
    "request_aborted",
    "unrecognized",
    false,
  ],
  [
    "incomplete stream",
    chatgpt("response_incomplete", "stream_validation", 200),
    "response_incomplete",
    "unrecognized",
    true,
  ],
  [
    "missing completion",
    chatgpt("missing_completion", "stream_validation", 200),
    "missing_completion",
    "unrecognized",
    true,
  ],
  [
    "unsupported output",
    chatgpt("unsupported_output", "stream_validation", 200),
    "unsupported_output",
    "unrecognized",
    false,
  ],
  [
    "SDK decode failure",
    chatgpt("incomplete_sdk_decoding", "sdk_decode", 200),
    "incomplete_sdk_decoding",
    "unrecognized",
    false,
  ],
  [
    "unrecognized category",
    chatgpt(privateText, "generation"),
    "request_failed",
    "unrecognized",
    true,
    /did not return a usable response/,
  ],
  [
    "unclassified generation failure",
    chatgpt("generation_failed", "generation"),
    "generation_failed",
    "unrecognized",
    true,
  ],
  [
    "no structured failure",
    openai(new Error(privateText)),
    undefined,
    "unrecognized",
    true,
    /did not return a usable response/,
  ],
  [
    "app deadline",
    openai(new Error("provider_timeout")),
    undefined,
    "unrecognized",
    true,
    /request deadline expired/,
  ],
] as const)(
  "%s",
  (_name, { provider, error }, category, kind, retryable, advice?) => {
    const failure = providerFailureDiagnostic(provider, error);
    expect(failure?.category).toBe(category);
    expect(providerFailureMeaning(failure)).toMatchObject({ kind, retryable });
    expect(JSON.stringify(failure ?? null)).not.toContain(privateText);
    if (advice) {
      const message = providerFailureMessage(provider, error);
      expect(message).toMatch(advice);
      expect(message).toContain("No alternate model was selected.");
      expect(message).not.toContain(privateText);
      expect(message).not.toContain("HTTP 200");
    }
  },
);
