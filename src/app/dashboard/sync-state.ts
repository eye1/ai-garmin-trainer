import type { SyncOperation } from "@/lib/garmin/sync-policy";
import type { ImportSummaryPayload, Status, SyncRunState } from "./contracts";
import {
  formatSyncCounts,
  formatSyncOutcome,
  formatSyncRunStatus,
  formatSyncWork,
  syncFailureRecovery,
} from "./sync-presentation";

export function autoSyncStoppedNotice(
  summary: Pick<
    ImportSummaryPayload,
    "autoSync" | "sync" | "syncActive" | "lastSuccessfulSyncAt"
  > | null,
  isSyncing: boolean,
) {
  const operation = summary?.sync?.operation;
  const autoSync = summary?.autoSync;
  if (
    isSyncing ||
    summary?.syncActive ||
    autoSync?.state !== "waiting" ||
    (autoSync.reason !== "last-sync-unfinished" &&
      autoSync.reason !== "history-recovery") ||
    operation?.outcome !== "failed" ||
    operation.stopReason === "cancelled"
  )
    return null;
  return {
    keyNeedsAttention: operation.stopReason === "auth",
    lastSuccessfulSyncAt: summary?.lastSuccessfulSyncAt ?? null,
  };
}

function savedKind(
  outcome: SyncOperation["outcome"],
): SyncRunState["kind"] | undefined {
  switch (outcome) {
    case "settled":
      return "completed";
    case "failed":
    case "running":
      return outcome;
    case "cancelled":
    case "budget-limited":
      return "paused";
  }
}

const pills = {
  completed: { kind: "ok", label: "Complete" },
  failed: { kind: "error", label: "Failed" },
  paused: { kind: "idle", label: "Paused" },
  idle: { kind: "idle", label: "Ready" },
  running: { kind: "idle", label: "Ready" },
} as const satisfies Record<
  SyncRunState["kind"],
  { kind: Status["kind"]; label: string }
>;

export function syncViewState({
  importSummary,
  summaryKnown,
  isSyncing,
  syncRun,
}: {
  importSummary: Pick<
    ImportSummaryPayload,
    "sync" | "syncActive" | "autoSync"
  > | null;
  summaryKnown?: boolean;
  isSyncing: boolean;
  syncRun: SyncRunState;
}) {
  const known = summaryKnown !== false;
  const sync = importSummary?.sync;
  const operation = sync?.operation;
  const latest = sync?.latest;
  const active = isSyncing || (known && importSummary?.syncActive === true);
  const kind =
    syncRun.kind === "idle" && operation
      ? savedKind(operation.outcome)
      : syncRun.kind;
  const pill = active
    ? ({ kind: "busy", label: "Syncing" } as const)
    : pills[kind ?? "idle"];
  const operationInvalid = known && sync?.operationInvalid;
  const recheckDiscovery =
    !active &&
    !operationInvalid &&
    known &&
    sync?.historical?.retry === "truncated-discovery";
  const savedDiscoveryFailure =
    recheckDiscovery &&
    syncRun.kind === "idle" &&
    operation?.intent === "history" &&
    operation.outcome === "failed" &&
    operation.stopReason === "protocol";
  const recovery =
    known &&
    syncRun.kind === "idle" &&
    !savedDiscoveryFailure &&
    operation?.outcome === "failed"
      ? syncFailureRecovery(operation.stopReason ?? "connector")
      : syncRun.recovery;
  const autoSync = known ? importSummary?.autoSync : undefined;
  const retry =
    !active && autoSync?.state === "scheduled" && autoSync.retry === true;
  const savedWorkSummary =
    known && operation && !savedDiscoveryFailure
      ? formatSyncWork(operation, retry && operation.intent === "latest")
      : undefined;
  const workSummary = operationInvalid
    ? "Saved sync state needs recovery. Preserve it; do not reset or replay."
    : recovery
      ? retry
        ? "Saved progress is retained. Auto-sync will retry, or run Sync latest now."
        : undefined
      : retry
        ? savedWorkSummary
        : (syncRun.workSummary ?? savedWorkSummary);
  const currentMessage = active
    ? isSyncing
      ? (syncRun.phase ?? "Syncing…")
      : "Syncing…"
    : operationInvalid
      ? "Sync outcome unknown. Refresh import summary."
      : syncRun.kind !== "idle"
        ? formatSyncRunStatus(syncRun)
        : !known
          ? "Status unavailable. Refresh import summary before syncing."
          : operation
            ? formatSyncOutcome(
                operation.intent === "latest"
                  ? "Latest refresh"
                  : operation.intent === "history"
                    ? "Historical import"
                    : "Sync",
                operation.outcome,
              )
            : latest
              ? formatSyncOutcome("Latest refresh", latest.outcome)
              : "Ready to refresh recent data.";
  const savedCounts = operation ?? latest;
  const countSummary =
    syncRun.kind === "idle"
      ? known && savedCounts
        ? formatSyncCounts(savedCounts)
        : undefined
      : syncRun.countSummary;
  return {
    active,
    kind: kind ?? "paused",
    pill,
    recheckDiscovery,
    savedDiscoveryFailure,
    recovery,
    autoSync,
    workSummary,
    currentMessage,
    countSummary,
  };
}
