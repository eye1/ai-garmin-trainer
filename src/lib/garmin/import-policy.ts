import { SyncPause, historyFailureClass } from "./history-policy";
import { GarminSafeFailure } from "./failure";

export type GarminFailureReporter = (
  operation: string,
  error: unknown,
) => string;

export function describeGarminFailure(
  operation: string,
  error: unknown,
): string {
  if (error instanceof GarminSafeFailure) {
    return `${operation}: ${error.message}`;
  }
  const kind =
    error instanceof SyntaxError
      ? "SyntaxError"
      : error instanceof TypeError
        ? "TypeError"
        : error instanceof Error
          ? "Error"
          : "NonErrorThrown";
  return `${operation} failed (${kind}).`;
}

export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function compactError(
  error: unknown,
  report: GarminFailureReporter,
): string {
  if (
    error instanceof SyncPause ||
    ["auth", "rate-limit"].includes(historyFailureClass(error))
  )
    throw error;
  return report("Read Garmin source", error);
}

export function classifyDetailError(
  error: unknown,
  report: GarminFailureReporter,
): {
  errorClass: string;
  message: string;
  retryable: boolean;
} {
  const message =
    error instanceof Error ? error.message : "detail backfill failed";
  const normalized = message.toLowerCase();
  // Transport/protective messages are not stable source absence. In particular
  // "service is unavailable" must remain eligible for explicit recovery.
  const failureClass = historyFailureClass(error);
  const stableUnsupported =
    !["auth", "rate-limit", "network", "timeout"].includes(failureClass) &&
    /not found|unsupported|no fit/.test(normalized);
  const auth = failureClass === "auth";
  const timeout = /timeout|timed out|rate|429/.test(normalized);
  return {
    errorClass: auth
      ? "auth"
      : timeout
        ? "timeout"
        : stableUnsupported
          ? "unsupported"
          : "connector",
    message: report("Read or store activity detail", error),
    retryable: !stableUnsupported,
  };
}
