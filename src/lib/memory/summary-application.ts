import {
  minimizeSummarySource,
  SUMMARY_SYSTEM,
  validateSummaryReplacement,
  type SummaryStorage,
  type SummaryCandidate,
  type MinimizedSource,
  type SummaryPatchRejection,
  type SummaryValueDiagnostic,
} from "./summary-policy";

import type { ProviderFailureDiagnostic } from "../ai/debug-types";
import { noteLocalFailure } from "../diagnostics/local-failure";
import { transientProviderFailure } from "../diagnostics/provider-failure";

const SUMMARY_TRANSIENT_BACKOFF_MS = [60_000, 300_000, 1_800_000];

export type SummaryGeneration = {
  failure?(error: unknown): ProviderFailureDiagnostic | undefined;
  generate(
    system: string,
    prompt: string,
    signal: AbortSignal,
    format?: "replacement" | "incremental" | "maintenance",
  ): Promise<{
    patch: unknown;
    usage: {
      input: number | null;
      output: number | null;
      cached: number | null;
    };
  }>;
};
function boundedGeneration<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("summary_interrupted"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}
const ENGINE_FAILURES = new Set([
  "summary_interrupted",
  "summary_configuration_changed",
  "summary_missing_key",
  "summary_budget_unavailable",
  "summary_invalid_output",
  "summary_publication_conflict",
  "summary_input_capacity",
  "summary_impossible_capacity",
  "summary_invalid_unicode",
  "summary_transport_unsupported",
  "summary_invalid_generation_input",
  "summary_model_unselected",
]);
export function createSummaryEngine(ports: {
  storage: SummaryStorage;
  generation: SummaryGeneration | null;
  now(): number;
  identity(): string;
  current(): boolean;
  jitter(): number;
  recordFailure?(record: {
    failure: ProviderFailureDiagnostic | undefined;
    attempt: number;
    outcome: "retry_scheduled" | "parked";
  }): void;
  holdLease?(
    job: NonNullable<ReturnType<SummaryStorage["admit"]>>,
    signal: AbortSignal,
  ): () => void;
}) {
  let running = false;
  return {
    async tick(signal: AbortSignal): Promise<void> {
      if (running || signal.aborted || !ports.current()) return;
      running = true;
      const { storage } = ports;
      let job: ReturnType<SummaryStorage["admit"]> = null;
      let releaseLease: (() => void) | undefined;
      let operation = "Admit summary maintenance";
      try {
        job = storage.admit(ports.now(), ports.identity());
        if (!job) return;
        releaseLease = ports.holdLease?.(job, signal);
        if (signal.aborted || !ports.current())
          throw new Error("summary_interrupted");
        const inputs: MinimizedSource[] = job.sources.flatMap((source) => {
          const safe = minimizeSummarySource(source);
          return safe ? [safe] : [];
        });
        let candidate: SummaryCandidate | null;
        if (!inputs.length) {
          candidate = validateSummaryReplacement(
            { summary: job.previous.text, exclude: [] },
            job,
            [],
          );
        } else {
          operation = "Reserve summary generation";
          if (!ports.generation) throw new Error("summary_missing_key");
          if (!storage.reserve(job, ports.now()))
            throw new Error("summary_budget_unavailable");
          const admitted = inputs;
          const inputPositions = new Map(
            admitted.map((input, index) => [input.sourceId, index]),
          );
          const messagePositions = new Map(
            job.sources.flatMap((source) => {
              const index = inputPositions.get(source.sourceId);
              return source.identity && index !== undefined
                ? [[source.identity.messageId, index] as const]
                : [];
            }),
          );
          const contextOrigins = new Map(
            job.sources.map((source) => [
              source.sourceId,
              source.identity?.contextUserMessageId
                ? messagePositions.get(source.identity.contextUserMessageId)
                : undefined,
            ]),
          );
          const prompt = JSON.stringify({
            now: ports.now(),
            targetCharacters: job.cap,
            previous: job.previous.text,
            currentProfile: job.profile ?? null,
            newSources: admitted.map((source) => ({
              user: source.user,
              ...(source.referent
                ? {
                    assistantContext: source.referent,
                    ...(contextOrigins.get(source.sourceId) !== undefined
                      ? {
                          assistantContextOrigin: contextOrigins.get(
                            source.sourceId,
                          ),
                        }
                      : {}),
                  }
                : {}),
              ...(source.contextLimitation
                ? { contextLimitation: source.contextLimitation }
                : {}),
              createdAt: source.createdAt ?? null,
              ...(source.referent
                ? {
                    assistantContextCreatedAt: source.referentCreatedAt ?? null,
                  }
                : {}),
            })),
            allowance:
              "Generated summary only; manual preferences are composed separately. Select useful durable coaching knowledge from both prior text and new eligible input, then consolidate into one complete replacement. The advisory target is not a quota; concise underfull text is valid. Omit low-value content from summary, not via exclude. Identical text means no useful change; if unable to safely revise, refuse rather than erase prior state.",
          });
          operation = "Generate summary draft";
          const output = await boundedGeneration(
            ports.generation.generate(
              SUMMARY_SYSTEM,
              prompt,
              signal,
              "maintenance",
            ),
            signal,
          );
          operation = "Validate summary draft";
          let rejection: SummaryPatchRejection | undefined;
          let diagnostic: SummaryValueDiagnostic | undefined;
          candidate = validateSummaryReplacement(
            output.patch,
            job,
            admitted,
            (code, detail) => {
              rejection = code;
              diagnostic = detail;
            },
          );
          operation = "Record summary generation usage";
          storage.usage(job, output.usage, rejection, diagnostic);
          operation = "Validate summary draft";
        }
        if (!candidate) throw new Error("summary_invalid_output");
        signal.throwIfAborted();
        if (!ports.current()) throw new Error("summary_configuration_changed");
        operation = "Publish saved summary";
        if (!storage.publish(job, candidate, ports.now()))
          throw new Error("summary_publication_conflict");
      } catch (error) {
        if (!signal.aborted) noteLocalFailure(operation, error);
        if (job) {
          const reason = signal.aborted
            ? "summary_interrupted"
            : error instanceof Error && ENGINE_FAILURES.has(error.message)
              ? error.message
              : "summary_provider_failure";
          const providerFailure = ports.generation?.failure?.(error);
          const jitter = Math.min(15000, Math.max(0, ports.jitter()));
          const routine = !job.import && !job.rebuild && !job.manualRewrite;
          const transient =
            !signal.aborted &&
            reason === "summary_provider_failure" &&
            (routine
              ? transientProviderFailure(providerFailure)
              : typeof error === "object" &&
                error !== null &&
                "statusCode" in error &&
                [500, 502, 503, 504].includes(Number(error.statusCode)));
          let scheduled = false;
          const attempt = storage.fail(
            job,
            reason,
            ports.now(),
            transient && routine
              ? (ordinal) => {
                  const backoff = SUMMARY_TRANSIENT_BACKOFF_MS[ordinal - 1];
                  scheduled = backoff !== undefined;
                  return scheduled ? backoff + jitter : undefined;
                }
              : transient
                ? 60000 + jitter
                : reason === "summary_publication_conflict"
                  ? 300000
                  : undefined,
            providerFailure,
          );
          if (transient && !routine) scheduled = true;
          if (
            attempt > 0 &&
            reason === "summary_provider_failure" &&
            !signal.aborted
          )
            ports.recordFailure?.({
              failure: providerFailure,
              attempt,
              outcome: scheduled ? "retry_scheduled" : "parked",
            });
        }
      } finally {
        releaseLease?.();
        running = false;
      }
    },
  };
}
