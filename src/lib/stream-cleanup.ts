import { acceptFailure } from "./diagnostics/accepted-failure";

export async function cancelWithoutMaskingOutcome(
  stream: { cancel(reason?: unknown): Promise<void> } | null | undefined,
  reason?: unknown,
): Promise<void> {
  await stream
    ?.cancel(reason)
    .catch((error: unknown) => acceptFailure("stream-cleanup", error));
}
