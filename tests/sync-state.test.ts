import { expect, it } from "vitest";
import {
  emptySyncRun,
  type ImportSummaryPayload,
} from "../src/app/dashboard/contracts";
import {
  autoSyncStoppedNotice,
  syncViewState,
} from "../src/app/dashboard/sync-state";
import type { SyncOperation, SyncState } from "../src/lib/garmin/sync-policy";

type ViewInput = Parameters<typeof syncViewState>[0];
const latest = {
  version: 1,
  outcome: "settled",
  updatedAt: "2026-11-20T12:00:00Z",
  activitiesProcessed: 6,
  healthDaysRefreshed: 14,
} as const;
const historical: SyncState["historical"] = {
  state: "available",
  action: "continue",
  next: null,
  limit: null,
  noDataBefore: null,
  savedLimit: null,
  recovery: null,
  remoteLowerBound: null,
  interrupted: false,
  reason: "",
};
function operation(fields: Partial<SyncOperation> = {}): SyncOperation {
  return {
    version: 1,
    intent: "latest",
    outcome: "failed",
    stopReason: "network",
    updatedAt: latest.updatedAt,
    detailsAttempted: 3,
    detailsProcessed: 2,
    detailsFailed: 1,
    detailsRemaining: 7,
    ...fields,
  };
}
function state({
  saved,
  run,
  autoSync = { state: "off" },
  syncActive,
  summaryKnown,
  isSyncing = false,
}: {
  saved?: Partial<SyncState>;
  run?: Partial<ViewInput["syncRun"]>;
  autoSync?: NonNullable<ViewInput["importSummary"]>["autoSync"];
  syncActive?: boolean;
  summaryKnown?: boolean;
  isSyncing?: boolean;
} = {}) {
  return syncViewState({
    isSyncing,
    summaryKnown,
    syncRun: { ...emptySyncRun, ...run },
    importSummary: {
      autoSync,
      syncActive,
      sync: { historical, latest: null, ...saved },
    },
  });
}
const retry = {
  state: "scheduled",
  nextDueAt: "2026-11-20T13:00:00Z",
  due: false,
  retry: true,
} as const;

it("uses only settled, user-action auto-sync failures for the notice", () => {
  const failure = operation({ stopReason: "auth" });
  const summary = {
    autoSync: { state: "waiting", reason: "history-recovery" },
    sync: { operation: failure, historical, latest },
  } satisfies Pick<ImportSummaryPayload, "autoSync" | "sync">;
  expect(autoSyncStoppedNotice(summary, false)).toEqual({
    keyNeedsAttention: true,
    lastSuccessfulSyncAt: null,
  });
  expect(autoSyncStoppedNotice(summary, true)).toBeNull();
  expect(
    autoSyncStoppedNotice({ ...summary, syncActive: true }, false),
  ).toBeNull();
  for (const autoSync of [
    { state: "off" },
    retry,
    { state: "waiting", reason: "history-unfinished" },
  ] as const)
    expect(autoSyncStoppedNotice({ ...summary, autoSync }, false)).toBeNull();
  for (const operation of [
    { ...failure, outcome: "cancelled" },
    { ...failure, stopReason: "cancelled" },
    { ...failure, outcome: "settled" },
  ] as const)
    expect(
      autoSyncStoppedNotice(
        { ...summary, sync: { ...summary.sync, operation } },
        false,
      ),
    ).toBeNull();
});

it.each([
  ["settled", "completed", "ok", "Complete"],
  ["failed", "failed", "error", "Failed"],
  ["running", "running", "idle", "Ready"],
  ["cancelled", "paused", "idle", "Paused"],
  ["budget-limited", "paused", "idle", "Paused"],
] as const)(
  "projects saved %s when there is no displayed run",
  (outcome, kind, color, label) => {
    const saved = { operation: operation({ outcome }) };
    expect(state({ saved })).toMatchObject({
      kind,
      pill: { kind: color, label },
      active: false,
    });
  },
);

it.each([
  ["completed", "ok", "Complete", "finished."],
  ["failed", "error", "Failed", "failed. Refresh import summary for status."],
  [
    "paused",
    "idle",
    "Paused",
    "paused. Refresh import summary to confirm settlement.",
  ],
  [
    "running",
    "idle",
    "Ready",
    "interrupted. Refresh import summary before continuing.",
  ],
] as const)(
  "prefers displayed %s with concise copy over a conflicting saved outcome",
  (kind, color, label, message) => {
    const saved = {
      operation: operation({
        outcome: kind === "failed" ? "settled" : "failed",
      }),
    };
    const run = {
      kind,
      finalMessage: "Private diagnostic",
      countSummary: "Live counts",
    };
    expect(state({ saved, run })).toMatchObject({
      kind,
      pill: { kind: color, label },
      currentMessage: `Sync ${message}`,
      countSummary: "Live counts",
    });
  },
);

const unavailable =
  "Status unavailable. Refresh import summary before syncing.";
it.each([
  [true, false, false, true, "Fetching activity details…"],
  [false, true, true, true, "Syncing…"],
  [false, true, false, false, unavailable],
] as const)(
  "keeps saved kind separate from activity (local=%s, backend=%s, known=%s)",
  (isSyncing, syncActive, summaryKnown, active, currentMessage) => {
    const saved = { operation: operation() };
    const run = { phase: "Fetching activity details…" };
    const result = state({ isSyncing, syncActive, summaryKnown, saved, run });
    expect(result).toMatchObject({ active, kind: "failed", currentMessage });
    expect(result.pill).toEqual(
      active
        ? { kind: "busy", label: "Syncing" }
        : { kind: "error", label: "Failed" },
    );
  },
);

it.each([
  ["settled", "finished."],
  ["failed", "failed. Refresh import summary for status."],
  ["cancelled", "cancelled. Saved progress is retained."],
  ["budget-limited", "paused at its safety limit."],
  ["running", "interrupted. Refresh import summary before continuing."],
] as const)(
  "uses latest %s for fallback copy and counts, not for the status kind",
  (outcome, message) => {
    const result = state({ saved: { latest: { ...latest, outcome } } });
    expect(result).toMatchObject({
      kind: "idle",
      pill: { kind: "idle", label: "Ready" },
      currentMessage: `Latest refresh ${message}`,
      countSummary: "6 activity records processed · 14 health dates refreshed",
    });
  },
);

it("reports invalid operation ahead of older success or a live result", () => {
  expect(
    state({
      saved: { latest, operationInvalid: true },
      run: { kind: "completed", workSummary: "Old work" },
    }),
  ).toMatchObject({
    currentMessage: "Sync outcome unknown. Refresh import summary.",
    workSummary:
      "Saved sync state needs recovery. Preserve it; do not reset or replay.",
  });
});

it("takes saved counts from the operation before latest, only when known", () => {
  const saved = { latest, operation: operation({ intent: "history" }) };
  expect(state({ saved })).toMatchObject({
    countSummary: "2 details completed · 3 attempted · 7 remaining",
    currentMessage:
      "Historical import failed. Refresh import summary for status.",
  });
  expect(state({ saved, summaryKnown: false, autoSync: retry })).toMatchObject({
    countSummary: undefined,
    workSummary: undefined,
    autoSync: undefined,
  });
  expect(state().currentMessage).toBe("Ready to refresh recent data.");
});

it.each([
  ["auth", "auth"],
  ["rate-limit", "rate-limit"],
  ["network", "network"],
  ["request-timeout", "network"],
  ["protocol", "protocol"],
  [null, "connector"],
] as const)("maps saved failure %s to %s recovery", (stopReason, recovery) => {
  const saved = { operation: operation({ stopReason }) };
  expect(state({ saved }).recovery).toBe(recovery);
  expect(
    state({ saved, run: { kind: "failed", recovery: "auth" } }).recovery,
  ).toBe("auth");
});

const discovery = { ...historical, retry: "truncated-discovery" } as const;
it.each([
  ["history", "protocol", "idle", true],
  ["latest", "protocol", "idle", false],
  ["history", "network", "idle", false],
  ["history", "protocol", "failed", false],
] as const)(
  "suppresses the saved discovery failure only for the recheck (intent=%s, reason=%s, run=%s)",
  (intent, stopReason, kind, suppressed) => {
    const saved = {
      historical: discovery,
      operation: operation({ intent, stopReason }),
    };
    const result = state({
      saved,
      run: kind === "failed" ? { kind, recovery: "protocol" } : { kind },
    });
    expect(result.recheckDiscovery).toBe(true);
    expect(result.savedDiscoveryFailure).toBe(suppressed);
    expect(result.recovery).toBe(suppressed ? null : stopReason);
  },
);

it.each([
  { syncActive: true },
  { summaryKnown: false },
  { saved: { operationInvalid: true } },
])("withholds the discovery recheck under %j", ({ saved, ...flags }) => {
  expect(
    state({ ...flags, saved: { historical: discovery, ...saved } })
      .recheckDiscovery,
  ).toBe(false);
});

it.each([
  ["attempt-limit", "Cumulative attempt limit reached"],
  ["operation-deadline", "Operation time limit reached"],
  ["batch-limit", "Internal batch time limit reached"],
  ["detail-failure", "An activity detail failed"],
  ["request-timeout", "A read timed out"],
  ["cancelled", "Cancelled"],
  ["no-progress", "No safe progress"],
] as const)(
  "keeps saved %s distinct in the work summary",
  (stopReason, label) => {
    const outcome = stopReason === "cancelled" ? "cancelled" : "budget-limited";
    const result = state({
      saved: { operation: operation({ outcome, stopReason }) },
    });
    expect(result.recovery).toBeNull();
    expect(result.workSummary).toBe(
      `${label}. Saved progress is retained. Refresh summary, then explicitly sync or continue saved history.`,
    );
  },
);

it("prefers live work except for a scheduled retry, which describes only saved latest as automatic", () => {
  const run = { kind: "failed", workSummary: "Live work" } as const;
  const saved = { operation: operation() };
  const input = { run, saved, autoSync: retry };
  expect(state({ run, saved }).workSummary).toBe("Live work");
  expect(
    state({
      ...input,
      autoSync: { state: "scheduled", nextDueAt: retry.nextDueAt, due: false },
    }).workSummary,
  ).toBe("Live work");
  expect(state({ ...input, isSyncing: true }).workSummary).toBe("Live work");
  expect(state(input).workSummary).toContain(
    "Auto-sync will retry, or run Sync latest now.",
  );
  expect(
    state({ ...input, saved: { operation: operation({ intent: "history" }) } })
      .workSummary,
  ).toContain("Resolve the failure, refresh summary, then explicitly retry.");
  expect(state({ run, autoSync: retry }).workSummary).toBeUndefined();
});
