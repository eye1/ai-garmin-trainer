import type { GarminHistoryState } from "./history-policy";
import { discoveryDate, type GarminDiscoveryState } from "./discovery-policy";
import type { SyncOperation, SyncState, SyncStopReason } from "./sync-policy";

export const AUTO_SYNC_CHECKPOINT = "garmin_auto_sync_v1";
const AUTO_SYNC_INTERVAL_MS = 60 * 60 * 1000;
const RETRYABLE_LATEST_REASONS: ReadonlySet<SyncStopReason> = new Set([
  "network",
  "request-timeout",
  "rate-limit",
  "attempt-limit",
  "operation-deadline",
  "batch-limit",
]);

export type AutoSyncAttempt = {
  version: 1;
  scope: string | null;
  attemptedAt: string;
} & (
  | { lastSuccessAt: string; failedAt?: never }
  | { failedAt: string; lastSuccessAt?: never }
);

export function autoSyncAttempt(raw: string | null): AutoSyncAttempt | null {
  if (raw === null) return null;
  const value = JSON.parse(raw) as AutoSyncAttempt;
  if (
    !value ||
    ![
      "attemptedAt,lastSuccessAt,scope,version",
      "attemptedAt,failedAt,scope,version",
    ].includes(Object.keys(value).sort().join(",")) ||
    value.version !== 1 ||
    (value.scope !== null && !discoveryDate(value.scope)) ||
    ![value.failedAt ?? value.lastSuccessAt, value.attemptedAt].every(
      (date) => typeof date === "string" && Number.isFinite(Date.parse(date)),
    )
  )
    throw new Error(
      "Unsupported auto-sync checkpoint; preserve it for recovery.",
    );
  return value;
}

type AutoSyncWaitingReason =
  | "missing-key"
  | "history-unfinished"
  | "history-recovery"
  | "last-sync-unfinished"
  | "sync-running";

export type AutoSyncStatus =
  | { state: "off" }
  | { state: "waiting"; reason: AutoSyncWaitingReason }
  | { state: "scheduled"; nextDueAt: string; due: boolean; retry?: true };

function waiting(reason: AutoSyncWaitingReason) {
  return { status: { state: "waiting", reason } as const, attempt: null };
}

function historyNeedsRecovery(outcome: GarminHistoryState["outcome"]) {
  return outcome === "failed" || outcome === "running";
}

function retryableFailureAt(operation: SyncOperation | null | undefined) {
  if (
    operation?.intent === "latest" &&
    (operation.outcome === "failed" ||
      operation.outcome === "budget-limited") &&
    operation.stopReason !== null &&
    RETRYABLE_LATEST_REASONS.has(operation.stopReason)
  )
    return operation.updatedAt;
  return null;
}

function lastSuccess(history: GarminHistoryState, sync: SyncState) {
  if (sync.operation) return sync.operation.updatedAt;
  const historySuccess =
    history.outcome === "settled" ? history.updatedAt : null;
  const latest = sync.latest;
  if (
    latest &&
    (historySuccess === null ||
      Date.parse(latest.updatedAt) >= Date.parse(historySuccess))
  ) {
    if (latest.outcome !== "settled") return null;
    if (
      historySuccess === null ||
      Date.parse(latest.updatedAt) > Date.parse(historySuccess)
    )
      return latest.updatedAt;
  }
  return historySuccess;
}

export function evaluateAutoSync({
  enabled,
  keyReady,
  history,
  discovery,
  sync,
  attempt,
  latestInvalid = false,
  attemptInvalid = false,
  now,
}: {
  enabled: boolean;
  keyReady: boolean;
  history: GarminHistoryState | null;
  discovery: GarminDiscoveryState | null;
  sync: SyncState;
  attempt: AutoSyncAttempt | null;
  latestInvalid?: boolean;
  attemptInvalid?: boolean;
  now: number;
}): { status: AutoSyncStatus; attempt: AutoSyncAttempt | null } {
  if (!enabled) return { status: { state: "off" }, attempt: null };
  if (!keyReady) return waiting("missing-key");
  const historical = sync.historical;
  if (historical.state === "active") return waiting("sync-running");
  if (
    historical.state === "blocked" ||
    historical.recovery !== null ||
    historical.interrupted ||
    (history && historyNeedsRecovery(history.outcome)) ||
    (discovery?.operation &&
      historyNeedsRecovery(discovery.operation.outcome)) ||
    (sync.operation?.intent !== "latest" &&
      (sync.operation?.outcome === "running" ||
        sync.operation?.outcome === "failed"))
  )
    return waiting("history-recovery");
  if (
    !history ||
    history.limit !== historical.limit ||
    historical.savedLimit !== history.limit ||
    historical.state !== "complete" ||
    historical.next !== null ||
    sync.detailsRemaining !== 0
  )
    return waiting("history-unfinished");
  const operation = sync.operation;
  const failedAt = retryableFailureAt(operation);
  if (
    sync.operationInvalid ||
    latestInvalid ||
    attemptInvalid ||
    (operation && operation.outcome !== "settled" && failedAt === null)
  )
    return waiting("last-sync-unfinished");
  const basis = failedAt ?? lastSuccess(history, sync);
  const basisTime = basis === null ? NaN : Date.parse(basis);
  const dueAt = new Date(basisTime + AUTO_SYNC_INTERVAL_MS);
  if (
    basis === null ||
    !Number.isFinite(new Date(now).getTime()) ||
    !Number.isFinite(dueAt.getTime()) ||
    (failedAt !== null && now < basisTime) ||
    (attempt?.scope === history.limit &&
      (failedAt === null ? attempt.lastSuccessAt : attempt.failedAt) === basis)
  )
    return waiting("last-sync-unfinished");
  const due = now >= dueAt.getTime();
  return {
    status: {
      state: "scheduled",
      nextDueAt: dueAt.toISOString(),
      due,
      ...(failedAt === null ? {} : { retry: true }),
    },
    attempt: due
      ? {
          version: 1,
          scope: history.limit,
          attemptedAt: new Date(now).toISOString(),
          ...(failedAt === null ? { lastSuccessAt: basis } : { failedAt }),
        }
      : null,
  };
}
