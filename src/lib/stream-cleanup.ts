import { acceptFailure } from "./diagnostics/accepted-failure";

export async function cancelWithoutMaskingOutcome(
  stream: { cancel(reason?: unknown): Promise<void> } | null | undefined,
  reason?: unknown,
): Promise<void> {
  await stream
    ?.cancel(reason)
    .catch((error: unknown) =>
      acceptFailure(
        "Stream cancellation failure must not replace the original outcome",
        error,
      ),
    );
}
