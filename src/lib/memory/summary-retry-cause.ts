import type { ProviderFailureDiagnostic } from "../ai/debug-types";
import { providerFailureMeaning } from "../diagnostics/provider-failure-rules";

export const SUMMARY_RETRY_CAUSES = [
  "plan_limit",
  "quota",
  "credits",
  "sign_in",
  "denied",
  "no_connection",
  "model_unavailable",
  "rate_limit",
  "unreachable",
  "service",
  "rejected",
  "other_http_error",
  "timeout",
  "connection_changed",
  "interrupted",
  "unusable_output",
  "update_interrupted",
  "unrecognized",
] as const;

export type SummaryRetryCause = (typeof SUMMARY_RETRY_CAUSES)[number];

export function summaryProviderTimedOut(failure?: ProviderFailureDiagnostic) {
  return (
    (failure?.status !== undefined &&
      [408, 504, 522, 524, 598, 599].includes(failure.status)) ||
    failure?.category === "deadline_exceeded"
  );
}

export function summaryRetryCause(
  reason: string | null,
  failure?: ProviderFailureDiagnostic,
): SummaryRetryCause {
  if (reason === "summary_missing_key") return "no_connection";
  if (reason === "summary_invalid_output") return "unusable_output";
  if (reason === "summary_interrupted") return "update_interrupted";
  if (reason === "summary_admission_changed") return "connection_changed";
  if (failure?.connectFailed) return "unreachable";
  if (summaryProviderTimedOut(failure)) return "timeout";
  if (
    failure?.category === "billing_error" ||
    failure?.category === "credit_balance_error"
  )
    return "credits";
  return providerFailureMeaning(failure).kind;
}
