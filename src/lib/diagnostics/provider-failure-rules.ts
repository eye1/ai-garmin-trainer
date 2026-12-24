import type { ProviderFailureDiagnostic } from "../ai/debug-types";

type HttpFailureKind =
  | "credits"
  | "timeout"
  | "sign_in"
  | "denied"
  | "rate_limit"
  | "service"
  | "rejected"
  | "other_http_error";

type FailureKind =
  | HttpFailureKind
  | "plan_limit"
  | "quota"
  | "model_unavailable"
  | "connection_changed"
  | "interrupted"
  | "unrecognized";

function billingCode(code: string | undefined) {
  return code === "billing_error" || code === "credit_balance_error";
}

function httpFailureKind(
  status: number | undefined,
  code?: string,
): HttpFailureKind | undefined {
  if (status === undefined || status < 400) return undefined;
  if (status === 402 || (status === 400 && billingCode(code))) return "credits";
  if (status === 408) return "timeout";
  if (status === 401) return "sign_in";
  if (status === 403) return "denied";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "service";
  if ([400, 404, 413, 422].includes(status)) return "rejected";
  return "other_http_error";
}

function failureKind(
  failure: ProviderFailureDiagnostic | undefined,
  http: HttpFailureKind | undefined,
): FailureKind {
  const category = failure?.category;
  if (category === "subscription_sharing_usage_limit_exceeded")
    return "plan_limit";
  if (category === "model_not_found") return "model_unavailable";
  if (category === "insufficient_quota") return "quota";
  if (category === "deadline_exceeded" || http === "timeout") return "timeout";
  if (
    http === "sign_in" ||
    failure?.stage === "native_credential" ||
    category === "connection_unavailable"
  )
    return "sign_in";
  if (
    category === "connection_invalidated" ||
    category === "admission_invalidated"
  )
    return "connection_changed";
  if (
    category === "provider_transport_failed" ||
    category === "request_interrupted" ||
    category === "stream_interrupted"
  )
    return "interrupted";
  if (http === "denied") return "denied";
  if (category === "rate_limit_exceeded") return "rate_limit";
  return http ?? "unrecognized";
}

export function providerFailureMeaning(
  failure: ProviderFailureDiagnostic | undefined,
) {
  const httpKind = httpFailureKind(failure?.status, failure?.category);
  const kind = failureKind(failure, httpKind);
  const retryable =
    !failure ||
    (![
      "native_credential",
      "native_poll",
      "native_final_current",
      "local_admission",
      "aborted",
    ].includes(failure.stage) &&
      kind !== "quota" &&
      kind !== "plan_limit" &&
      kind !== "model_unavailable" &&
      (httpKind
        ? ["timeout", "rate_limit", "service"].includes(httpKind)
        : ["timeout", "rate_limit", "interrupted"].includes(kind) ||
          [
            "response_incomplete",
            "missing_completion",
            "request_failed",
            "generation_failed",
          ].includes(failure.category) ||
          /^http_(408|429|5[0-9]{2})$/.test(failure.category)));
  return { kind, httpKind, retryable };
}
