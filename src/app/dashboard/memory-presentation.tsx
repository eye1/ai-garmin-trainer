import type { SummaryInspection } from "./memory-inspection";
import type { DensifyReview } from "@/lib/memory/summary-densify";
import { safeFailureDiagnostic } from "@/lib/diagnostics/provider-failure";
import { providerFailureMeaning } from "@/lib/diagnostics/provider-failure-rules";

export function memoryStatus(memory: SummaryInspection) {
  if (!memory.enabled)
    return "Saved summary and preferences retained, not in use";
  if (
    memory.state === "unselected" ||
    memory.reason === "summary_unsupported_model"
  )
    return "Choose a memory model in Settings.";
  if (memory.rebuild?.operation?.state === "active")
    return "Updating memory from chat history";
  const notice = memoryUpdateNotice(memory);
  if (notice) return notice.message;
  if (memory.processing?.state === "running")
    return "Updating memory from recent conversations";
  if (
    memory.processing?.state === "delayed" &&
    !["interrupted", "invalidated"].includes(
      memory.rebuild?.operation?.state ?? "",
    )
  )
    return "Memory updates are waiting before another attempt. Saved memory is unchanged.";
  const reasons: Record<string, string> = {
    summary_missing_key: "Add the provider key in Settings to process memory.",
    summary_provider_failure: "The provider could not finish a memory update.",
    summary_interrupted: "An update was interrupted. Its cost may be unknown.",
    summary_invalid_output: "The update could not be safely saved.",
    summary_input_capacity: "The provider could not accept this update.",
    summary_impossible_capacity: "Memory could not fit this request.",
    summary_correction_pending:
      "A conversation correction is waiting to be processed.",
    summary_invalidated:
      "Saved memory was erased by a privacy change. New updates do not restore earlier history; use Update from chat history.",
    summary_configuration_changed:
      "Settings changed during an update. Review again.",
    summary_rebuild_review_required: "The history update needs a new review.",
    summary_rebuild_unavailable: "History update status needs checking.",
  };
  if (memory.failureDetail && ["stale", "unavailable"].includes(memory.state))
    return memory.failureDetail;
  if (memory.reason)
    return (
      reasons[memory.reason] ??
      "Memory needs attention. Check saved memory before trying again."
    );
  if (memory.pending) return "Recent conversation updates pending";
  return memory.state === "never-produced"
    ? "No automatic memory saved yet"
    : memory.state === "fresh"
      ? memory.stored.text || memory.preferences.length
        ? "Saved memory available"
        : "No saved memories"
      : "Saved memory unavailable · check again";
}

export function densifyStatus(review: DensifyReview): string {
  switch (review.state) {
    case "discarded":
      return "Candidate discarded. Saved summary unchanged.";
    case "cancelled":
      return "Densify cancelled. Sent requests may still incur cost; saved summary unchanged.";
    case "timed-out":
      return "Densify timed out. Saved summary unchanged. Try again or choose another model; the request may still incur cost.";
    case "failed":
      return `${review.failureDetail ?? "Densify could not finish. Refresh before trying again."} Saved summary unchanged.`;
    default:
      return "Densify unavailable or expired. Saved summary unchanged; refresh before a new deliberate request.";
  }
}

export function SummaryFailureDetails({
  memory,
}: {
  memory: SummaryInspection;
}) {
  if (
    !memory.enabled ||
    !memory.reason ||
    memory.processing?.state === "running" ||
    memory.rebuild?.operation?.state === "active"
  )
    return null;
  const failure = safeFailureDiagnostic(memory.providerFailure);
  if (!failure && memory.reason !== "summary_provider_failure") return null;
  return (
    <details className="memory-failure-details">
      <summary>Provider failure details</summary>
      {failure ? (
        <dl>
          <dt>Category</dt>
          <dd>{failure.category}</dd>
          <dt>Stage</dt>
          <dd>{failure.stage}</dd>
          {failure.status !== undefined && (
            <>
              <dt>HTTP status</dt>
              <dd>{failure.status}</dd>
            </>
          )}
          {failure.elapsedMs !== undefined && (
            <>
              <dt>Elapsed</dt>
              <dd>{failure.elapsedMs} ms</dd>
            </>
          )}
          {failure.requestId && (
            <>
              <dt>Request ID</dt>
              <dd>{failure.requestId}</dd>
            </>
          )}
          {failure.responseCorrelation && (
            <>
              <dt>Response ID (response.created)</dt>
              <dd>{failure.responseCorrelation.id}</dd>
            </>
          )}
          {failure.receipt && (
            <>
              <dt>Receipt</dt>
              <dd>{failure.receipt.receipt}</dd>
            </>
          )}
          {failure.receipt?.receipt === "present" && (
            <>
              <dt>Text comparison</dt>
              <dd>{failure.receipt.text}</dd>
              <dt>Call comparison</dt>
              <dd>
                {failure.receipt.calls}; observed{" "}
                {failure.receipt.observedCalls}, receipt{" "}
                {failure.receipt.receiptCalls}
                {failure.receipt.callDifferences
                  ? `; differences: ${failure.receipt.callDifferences.join(", ")}`
                  : ""}
              </dd>
            </>
          )}
          {failure.dropped?.map(({ kind, count }) => (
            <div key={kind}>
              <dt>SDK discarded {kind}</dt>
              <dd>{count}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>Diagnostic details were not recorded for this attempt.</p>
      )}
      <p className="secondary-copy">
        Closed observations only, not a confirmed cause. No response text or
        error body is shown.
      </p>
    </details>
  );
}

export function memoryCoverageNote(memory: SummaryInspection) {
  return memory.enabled &&
    memory.coverageLost &&
    memory.reason !== "summary_invalidated"
    ? "Earlier history is no longer covered after a privacy change. Use Update from chat history to review it."
    : null;
}

function memoryFailureCause(memory: SummaryInspection): string {
  if (memory.reason === "summary_missing_key") return "no_connection";
  if (memory.reason === "summary_invalid_output") return "unusable_output";
  if (memory.reason === "summary_interrupted") return "update_interrupted";
  const failure = memory.providerFailure ?? undefined;
  if (failure?.connectFailed) return "unreachable";
  if (failure?.status === 504) return "timeout";
  if (memory.reason === "summary_admission_changed")
    return "connection_changed";
  if (
    failure?.category === "billing_error" ||
    failure?.category === "credit_balance_error"
  )
    return "credits";
  return providerFailureMeaning(failure).kind;
}

const MEMORY_CAUSE_COPY: Record<string, string> = {
  plan_limit:
    "you've reached your ChatGPT plan's usage limit for connected apps.",
  quota:
    "your API quota is used up. Check usage and billing with your provider.",
  credits: "your API credits are used up. Add credits with your provider.",
  sign_in:
    "Outbeat couldn't sign in to the provider. Sign in again or check the key in Settings.",
  denied: "the provider refused access. Check the connection in Settings.",
  no_connection:
    "the memory model's connection isn't set up. Check it in Settings.",
  model_unavailable:
    "the memory model isn't available. Choose another model in Settings.",
  rate_limit: "the provider's rate limit was reached.",
  unreachable:
    "Outbeat can't reach the provider. Check your internet connection.",
  service: "the provider's service is having problems.",
  rejected: "the provider rejected the request. Another memory model may work.",
  other_http_error:
    "the provider refused the request. Check the connection in Settings.",
  timeout: "the provider took too long to respond.",
  connection_changed: "the provider connection changed. Check it in Settings.",
  interrupted:
    "the provider connection was interrupted. Check your internet connection.",
  unusable_output: "the model's answer couldn't be saved.",
  update_interrupted: "the update was interrupted.",
};

export function memoryUpdateNotice(memory: SummaryInspection | null) {
  if (!memory || !canRetrySummary(memory)) return null;
  const cadence = memory.processing?.retryCadence;
  const parked = memory.processing?.state === "parked";
  if (!cadence && !parked) return null;
  const cause = memoryFailureCause(memory);
  const next =
    cadence === "hourly"
      ? "Outbeat tries again about every hour."
      : cadence === "daily"
        ? "Outbeat tries again about once a day."
        : "Updates are paused.";
  return {
    cause,
    message: `Memory isn't updating: ${MEMORY_CAUSE_COPY[cause] ?? "the provider didn't finish the update."} ${next}`,
  };
}

export function canRetrySummary(memory: SummaryInspection) {
  if (
    !memory.enabled ||
    memory.processing?.state === "inactive" ||
    memory.rebuild?.operation?.state === "active"
  )
    return false;
  if (memory.processing?.retryCadence) return true;
  return (
    [
      "summary_provider_failure",
      "summary_interrupted",
      "summary_invalid_output",
      "summary_publication_conflict",
      "summary_missing_key",
      "summary_admission_changed",
    ].includes(memory.reason ?? "") &&
    !["interrupted", "invalidated"].includes(
      memory.rebuild?.operation?.state ?? "",
    )
  );
}

export function historyBlockers(memory: SummaryInspection) {
  const r = memory.rebuild;
  if (!r) return ["History review is unavailable. Check saved memory again."];
  const reasons: string[] = [];
  if (
    r.operation &&
    !["active", "complete", "cancelled", "interrupted", "invalidated"].includes(
      r.operation.state,
    )
  )
    reasons.push(
      "The previous update needs a compatible build to check its status.",
    );
  if (!r.enabled) reasons.push("Turn memory On before updating.");
  if (!r.model || r.model === "unselected")
    reasons.push("Choose a memory model in Settings.");
  if (r.capability !== "configured-not-probed")
    reasons.push("The configured provider is unavailable. Check Settings.");
  if (!r.complete) reasons.push("The history review is incomplete.");
  if (r.limitExceeded)
    reasons.push(
      "Too much history for one update. Select fewer conversations.",
    );
  if (!r.counts.includedUserMessages)
    reasons.push("No usable messages in this selection.");
  if (!r.ready && !reasons.length && r.operation?.state !== "active")
    reasons.push("History is not ready. Check update status and review again.");
  return reasons;
}

export function HistoryReview({
  memory,
  confirmation = false,
}: {
  memory: SummaryInspection;
  confirmation?: boolean;
}) {
  const r = memory.rebuild;
  if (!r) return <p>History review unavailable. Nothing has been started.</p>;
  const reasons: Record<string, string> = {
    "not-selected": "Outside your selected conversations",
    "unproven-legacy-or-cleared-original":
      "Older messages need explicit permission to reuse",
    "known-clear": "Messages covered by a recorded memory clear",
    "linked-cutoff": "Messages covered by a recorded memory clear",
    suppressed: "Sources you asked memory to forget",
    "incomplete-linked-turn": "Unfinished conversations",
    "oversized-message": "Messages too long to include",
    "unsafe-or-unresolved-context":
      "Excluded under the earlier content policy or unclear context",
    "no-save-or-unresolved-context": "No-save request or unclear context",
    "unsupported-time": "Unavailable message dates",
    "orphan-message": "Conversation no longer available",
  };
  return (
    <>
      <p>
        <strong>
          {r.counts.includedUserMessages}{" "}
          {r.counts.includedUserMessages === 1 ? "message" : "messages"}{" "}
          included
        </strong>{" "}
        from {r.counts.includedChats}{" "}
        {r.counts.includedChats === 1 ? "conversation" : "conversations"};{" "}
        {r.counts.excludedUserMessages} excluded from retained history.
      </p>
      {!confirmation && !!r.counts.excludedUserMessages && (
        <ul className="memory-exclusions">
          {Object.entries(r.reasons).map(([reason, count]) => (
            <li key={reason}>
              {count} — {reasons[reason] ?? "Unavailable in this version"}
            </li>
          ))}
        </ul>
      )}
      {confirmation ? (
        <>
          {r.selection?.includeLegacy && (
            <p className="memory-notice">
              <strong>
                Older conversations may include things once cleared.
              </strong>{" "}
              You allowed their reuse. Known forgotten sources and recorded
              clears stay excluded.
            </p>
          )}
          <p>
            Updates send selected usable text to your selected AI provider (
            {r.configuredProvider}) and may incur charges.{" "}
            {r.estimatedUsd.priceBasis ===
            "chatgpt-plan-or-credits/observed-tokens-not-api-money" ? (
              "This uses your selected ChatGPT plan or credits; API token-price estimates do not apply. "
            ) : r.estimatedUsd.conservativeMaximum !== null &&
              r.estimatedUsd.conservativeMaximum > 0 ? (
              <>
                Conservative upper estimate: $
                {r.estimatedUsd.conservativeMaximum.toFixed(4)} — not predicted
                billing or a spending cap.{" "}
              </>
            ) : (
              "Cost is not known in advance. "
            )}
            The previous generated summary stays until the update succeeds. A
            successful update replaces all generated text, including direct
            summary edits. Separately authored preferences and conversations are
            preserved.
          </p>
          <p>
            Keep the app open. Cancelling stops further work, not text already
            sent or charges incurred. Uncertain requests are not automatically
            repeated.
          </p>
        </>
      ) : (
        <p>
          Review is local; nothing is sent until you confirm. Memory keeps
          useful context, not every detail.
        </p>
      )}
    </>
  );
}

export function HistoryProgress({
  memory,
  unavailable = false,
}: {
  memory: SummaryInspection;
  unavailable?: boolean;
}) {
  const op = memory.rebuild?.operation;
  if (!op) return null;
  const failure =
    op.state === "interrupted" &&
    [
      "summary_invalid_output",
      "summary_provider_failure",
      "summary_missing_key",
      "summary_input_capacity",
      "summary_budget_unavailable",
    ].includes(op.reason ?? "");
  const states: Record<string, string> = {
    active: "Updating from history",
    complete: "Saved memory updated",
    cancelled: "History update cancelled",
    interrupted: failure
      ? "History update failed"
      : "History update interrupted",
    invalidated: "History review changed",
  };
  const reasons: Record<string, string> = {
    summary_invalid_output:
      "The AI response did not meet memory's structure, size or source rules. It was not saved.",
    summary_provider_failure: "The AI provider could not finish the request.",
    summary_missing_key:
      "The selected provider is unavailable. Check its key and model in Settings.",
    summary_input_capacity:
      "The selected provider could not accept this request. Review a smaller selection or the model in Settings.",
    summary_budget_unavailable:
      "The request could not be admitted. Review Settings before a new update.",
    summary_interrupted:
      "The app or request stopped before the update finished.",
    summary_configuration_changed:
      "Settings changed during the update. Review the current configuration.",
  };
  const known = Object.hasOwn(states, op.state);
  return (
    <div
      className="memory-notice"
      data-history-state={
        unavailable ? "unreadable" : failure ? "failed" : op.state
      }
    >
      <h4>
        {unavailable
          ? "Update status unavailable"
          : (states[op.state] ?? "History update status unknown")}
      </h4>
      <p role="status" aria-live="polite" aria-atomic="true">
        {unavailable ? "Last known: " : ""}
        {op.processed} of {op.total} included messages processed
        {op.state === "active" && op.processed === op.total
          ? "; finishing — not yet saved"
          : "."}
      </p>
      {op.state === "active" && op.processed < op.total && (
        <progress
          aria-label="Included messages processed"
          value={op.processed}
          max={op.total || 1}
        />
      )}
      {unavailable ? (
        <p>
          Connection lost. Reconnecting automatically to the same operation; no
          work is repeated. Its current outcome is unknown.
        </p>
      ) : op.state === "active" ? (
        <p>
          Previous memory stays available. Keep the app open; progress updates
          automatically.
        </p>
      ) : op.state === "complete" ? (
        <p>
          The complete replacement was saved. Separate preferences and
          conversations remain; new chat turns use available valid memory.
        </p>
      ) : (
        <>
          <p>
            {op.state === "cancelled"
              ? "Further work was stopped. Text already sent and charges cannot be recalled."
              : op.state === "invalidated"
                ? "History, memory or permissions changed. Review the current selection before starting again."
                : (reasons[op.reason ?? ""] ??
                  (known
                    ? "The update stopped before a complete result could be saved."
                    : "A compatible build must reconcile this operation before any new update."))}
          </p>
          <p>
            No completed replacement was saved by this update. Previous memory
            was not replaced; independent Clear, privacy or Off changes still
            apply. Earlier request costs may be unknown. Nothing is repeated
            automatically.
          </p>
        </>
      )}
    </div>
  );
}
