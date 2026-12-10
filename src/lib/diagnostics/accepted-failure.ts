import { acceptedFailureReasons } from "./accepted-failure-reasons";
import { noteLocalFailure } from "./local-failure";

export type AcceptedFailureReason = keyof typeof acceptedFailureReasons;

export function acceptFailure(
  reason: AcceptedFailureReason,
  error: unknown,
): void {
  noteLocalFailure(`Accepted failure: ${reason}`, error);
}
