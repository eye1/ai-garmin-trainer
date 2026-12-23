/** @vitest-environment jsdom */
import React from "react";
import { readFileSync } from "node:fs";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSyncFeature } from "../src/app/dashboard/use-sync";
import { SyncView } from "../src/app/dashboard/sync-view";
import {
  formatSyncFinalMessage,
  formatSyncCounts,
  formatSyncResultLine,
} from "../src/app/dashboard/sync-presentation";
import {
  emptyAthleteBaseline,
  emptyBodyMetrics,
  emptySyncRun,
  type ImportSummaryPayload,
} from "../src/app/dashboard/contracts";

const summary = (
  state: "available" | "complete" = "available",
): ImportSummaryPayload => ({
  autoSync: { state: "off" },
  activities: 8,
  healthDays: 20,
  detailedActivities: 0,
  athleteBaseline: emptyAthleteBaseline,
  bodyMetrics: emptyBodyMetrics,
  syncActive: false,
  sync: {
    latest: null,
    historical: {
      state,
      action: state === "available" ? "continue" : null,
      next:
        state === "available" ? { family: "health", date: "2026-09-01" } : null,
      limit: "2026-09-01",
      savedLimit: "2026-09-01",
      noDataBefore: null,
      recovery: null,
      remoteLowerBound: null,
      interrupted: false,
      reason:
        state === "available"
          ? "Older work is available within the selected exploration scope."
          : "Selected exploration range checked. Remote earliest history remains unknown.",
    },
  },
});
const response = (value: unknown) => new Response(JSON.stringify(value));
const ports = () => ({
  setStatus: vi.fn(),
  refreshHealthAfterSync: vi.fn(async () => {}),
  runAction: vi.fn(async () => {}),
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const recoveryReason =
  "Saved history or its selected limit needs recovery. Preserve checkpoints; do not reset or replay.";
function mixedSummary(): ImportSummaryPayload {
  const value = summary();
  value.sync!.latest = {
    version: 1,
    outcome: "settled",
    updatedAt: "2026-11-06T20:00:00Z",
    activitiesProcessed: 6,
    healthDaysRefreshed: 14,
  };
  value.sync!.historical = {
    ...value.sync!.historical,
    state: "blocked",
    action: null,
    next: null,
    reason: recoveryReason,
  };
  return value;
}
function SyncHarness({ visible = true }: { visible?: boolean }) {
  const sync = useSyncFeature(ports());
  const load = React.useEffectEvent(() =>
    sync.loadImportSummary("startup", false),
  );
  const background = (work: Promise<unknown>) => {
    work.catch((error: unknown) => {
      throw error;
    });
  };
  React.useEffect(() => {
    background(load());
  }, []);
  return (
    <>
      <button onClick={() => background(sync.refreshSummary())}>
        Test refresh
      </button>
      {visible ? (
        <SyncView
          {...sync}
          closeSyncView={vi.fn()}
          syncCloseRef={{ current: null }}
          syncLogRef={{ current: null }}
          runInBackground={background}
          verifyConnection={vi.fn()}
          status={{ kind: "idle", message: "Ready" }}
        />
      ) : null}
    </>
  );
}

describe("concise Sync presentation", () => {
  it("renders one auto-sync line from the passive summary and updates it after settlement", async () => {
    vi.useFakeTimers();
    try {
      const value = summary("complete");
      const fetch = vi.fn(async () => response(value));
      vi.stubGlobal("fetch", fetch);
      await act(async () => {
        render(<SyncHarness />);
      });
      const card = within(
        screen.getByRole("region", { name: "Run Garmin sync" }),
      );
      expect(
        card.getByText("Auto-sync off — turn on in Settings"),
      ).toBeTruthy();
      value.autoSync = { state: "waiting", reason: "history-unfinished" };
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(
        card.getByText("Auto-sync waiting: history import not finished"),
      ).toBeTruthy();
      const nextDueAt = "2026-11-20T13:00:00Z";
      value.autoSync = { state: "scheduled", nextDueAt, due: true };
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(card.getByText("Auto-sync on · due now")).toBeTruthy();
      value.syncActive = true;
      value.autoSync = { state: "waiting", reason: "sync-running" };
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(card.getByText("Auto-sync waiting: sync running")).toBeTruthy();
      value.syncActive = false;
      value.autoSync = { state: "scheduled", nextDueAt, due: false };
      const time = new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
        minute: "2-digit",
      }).format(new Date(nextDueAt));
      await act(() => vi.advanceTimersByTimeAsync(5000));
      const label = card.getByText("Auto-sync on · next after");
      expect(label.parentElement?.textContent).toBe(
        `Auto-sync on · next after ${time}`,
      );
      expect(card.getByText(time).getAttribute("datetime")).toBe(nextDueAt);
      expect(card.getAllByText(/^Auto-sync/)).toHaveLength(1);
      expect(fetch.mock.calls).toEqual(
        Array.from({ length: 5 }, () => ["/api/summary"]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows retry time, due now and recovery guidance only when the passive summary schedules a retry", async () => {
    vi.useFakeTimers();
    try {
      const value = summary("complete");
      const nextDueAt = "2026-11-20T13:00:00Z";
      value.sync!.operation = {
        version: 1,
        intent: "latest",
        outcome: "failed",
        stopReason: "network",
        updatedAt: "2026-11-20T12:00:00Z",
        detailsAttempted: 0,
        detailsProcessed: 0,
        detailsFailed: 0,
        detailsRemaining: 0,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response(value)),
      );
      await act(async () => {
        render(<SyncHarness />);
      });
      const card = within(
        screen.getByRole("region", { name: "Run Garmin sync" }),
      );
      const retryNote = /Auto-sync will retry, or run Sync latest now\./;
      const explicitNote =
        /Resolve the failure, refresh summary, then explicitly retry\./;
      expect(card.getByText(explicitNote)).toBeTruthy();
      expect(card.queryByText(retryNote)).toBeNull();

      value.autoSync = {
        state: "scheduled",
        nextDueAt,
        due: false,
        retry: true,
      };
      await act(() => vi.advanceTimersByTimeAsync(5000));
      const line = card.getByText("Auto-sync on · retry after").parentElement!;
      const time = line.querySelector("time");
      expect(time?.dateTime).toBe(nextDueAt);
      expect(time?.textContent).toBe(
        new Intl.DateTimeFormat(undefined, {
          hour: "numeric",
          minute: "2-digit",
        }).format(new Date(nextDueAt)),
      );
      expect(card.getByText(retryNote).textContent).toContain(
        "Connection unavailable.",
      );
      expect(card.queryByText(explicitNote)).toBeNull();

      value.autoSync = { ...value.autoSync, due: true };
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(card.getByText("Auto-sync on · retry due now")).toBeTruthy();
      expect(card.getByText(retryNote)).toBeTruthy();

      value.sync!.operation.stopReason = "auth";
      value.autoSync = { state: "waiting", reason: "last-sync-unfinished" };
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(
        card.getByText(/Auto-sync waiting: last sync did not finish/),
      ).toBeTruthy();
      expect(card.getByText(explicitNote).textContent).toContain(
        "Authentication could not be verified.",
      );
      expect(card.queryByText(retryNote)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not borrow old latest success when current operation bytes are unsupported", async () => {
    const value = mixedSummary();
    value.sync!.operationInvalid = true;
    const fetch = vi.fn(async () => response(value));
    vi.stubGlobal("fetch", fetch);
    render(<SyncHarness />);
    await screen.findByText("Sync outcome unknown. Refresh import summary.");
    expect(screen.queryByText("Latest refresh finished.")).toBeNull();
    expect(
      screen.getByText(/Saved sync state needs recovery/).closest("details"),
    ).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Sync now — import latest Garmin data" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([
    "attempt-limit",
    "operation-deadline",
    "batch-limit",
    "detail-failure",
    "request-timeout",
    "cancelled",
    "no-progress",
  ] as const)(
    "keeps durable %s and remaining detail visible with details closed and no passive POST",
    async (stopReason) => {
      const value = summary("complete");
      value.sync!.operation = {
        version: 1,
        intent: "latest",
        outcome: stopReason === "cancelled" ? "cancelled" : "budget-limited",
        stopReason,
        updatedAt: "2026-11-09T12:00:00Z",
        detailsAttempted: 3,
        detailsProcessed: 2,
        detailsFailed: 1,
        detailsRemaining: 7,
      };
      value.sync!.detailsRemaining = 7;
      const fetch = vi.fn(async () => response(value));
      vi.stubGlobal("fetch", fetch);
      render(<SyncHarness />);
      const warning = await screen.findByText(
        /7 known activity details remain/,
      );
      expect(warning.closest("details")).toBeNull();
      expect(
        screen.getByText(/Saved progress is retained/, {
          selector: ".sync-work-status",
        }).textContent,
      ).toContain("explicitly");
      expect(
        (
          screen.getByText("Technical details")
            .parentElement as HTMLDetailsElement
        ).open,
      ).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("renders actual live detail phase and attempted/completed/remaining units outside diagnostics", async () => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        url === "/api/sync" ? new Response(stream) : response(summary()),
      ),
    );
    render(<SyncHarness />);
    const start = await screen.findByRole("button", {
      name: "Sync now — import latest Garmin data",
    });
    await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
    fireEvent.click(start);
    await act(async () => {
      controller.enqueue(
        new TextEncoder().encode(
          JSON.stringify({
            type: "progress",
            stage: "detail",
            detailsAttempted: 3,
            detailsProcessed: 2,
            detailsRemaining: 7,
          }) + "\n",
        ),
      );
    });
    expect(
      within(screen.getByRole("region", { name: "Run Garmin sync" })).getByRole(
        "status",
      ).textContent,
    ).toContain("Fetching activity details");
    const counts = screen.getByText(
      /2 details completed · 3 attempted · 7 remaining/,
    );
    expect(counts.closest("details")).toBeNull();
    await act(async () => {
      controller.enqueue(
        new TextEncoder().encode(
          JSON.stringify({
            type: "result",
            status: "budget-limited",
            stopReason: "attempt-limit",
            detailsRemaining: 7,
          }) + "\n",
        ),
      );
      controller.close();
    });
    expect(
      await screen.findByText(/Cumulative attempt limit reached/),
    ).toBeTruthy();
  });
  it("separates fresh and reloaded 6/14 latest success from one visible recovery warning without passive effects", async () => {
    const fetch = vi.fn((url: string) =>
      Promise.resolve(
        url === "/api/sync"
          ? new Response(
              `${JSON.stringify({ type: "result", status: "completed", intent: "latest", activitiesProcessed: 6, healthDaysRefreshed: 14, sync: mixedSummary().sync })}\n`,
            )
          : response(mixedSummary()),
      ),
    );
    vi.stubGlobal("fetch", fetch);
    const view = render(<SyncHarness />);
    await screen.findByText("Latest refresh finished.");
    const card = screen.getByRole("region", { name: "Run Garmin sync" });
    const details = within(card).getByText("Technical details")
      .parentElement as HTMLDetailsElement;
    const disclosure = within(card).getByText("Technical details");
    disclosure.focus();
    expect(document.activeElement).toBe(disclosure);
    expect(details.open).toBe(false);
    expect(
      within(card)
        .getByText("Older history needs attention.")
        .closest("details"),
    ).toBeNull();
    expect(within(card).queryByText(recoveryReason)).toBeNull();
    expect(
      within(card).getByText(
        "6 activity records processed · 14 health dates refreshed",
      ),
    ).toBeTruthy();
    expect(
      within(card).queryByRole("button", {
        name: /Continue|Import older|Reset|Replay/,
      }),
    ).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(
      within(card).getByRole("button", {
        name: "Sync now — import latest Garmin data",
      }),
    );
    await waitFor(() =>
      expect(
        within(card).getByLabelText("Current sync progress log").textContent,
      ).toContain("Result: completed"),
    );
    expect(
      within(card).getAllByText("Older history needs attention."),
    ).toHaveLength(1);
    expect(within(card).getByRole("status").textContent).toBe(
      "Latest refresh finished.",
    );
    expect(
      within(card).getByLabelText("Current sync progress log").textContent,
    ).toContain("older history needs attention");
    expect(card.textContent).not.toContain(recoveryReason);
    expect(details.open).toBe(false);
    details.open = true;
    fireEvent(details, new Event("toggle"));
    fireEvent.click(screen.getByText("Test refresh"));
    await act(async () => {});
    expect(details.open).toBe(true);
    expect(card.textContent).not.toMatch(
      /Preserve checkpoints|Historical operations:|Exploration scope:|Reads use the local read-only connector/,
    );
    view.rerender(<SyncHarness visible={false} />);
    view.rerender(<SyncHarness />);
    const restored = screen.getByText("Technical details")
      .parentElement as HTMLDetailsElement;
    expect(restored.open).toBe(true);
    restored.open = false;
    fireEvent(restored, new Event("toggle"));
    view.rerender(<SyncHarness visible={false} />);
    view.rerender(<SyncHarness />);
    expect(
      (
        screen.getByText("Technical details")
          .parentElement as HTMLDetailsElement
      ).open,
    ).toBe(false);
    expect(
      fetch.mock.calls.filter(([url]) => url === "/api/sync"),
    ).toHaveLength(1);
  });
  it.each([
    ["completed", "finished"],
    ["failed", "failed"],
    ["cancelled", "cancelled"],
    ["budget-limited", "safety limit"],
    ["running", "interrupted"],
    ["partial", "unknown"],
    [undefined, "unknown"],
  ])(
    "keeps %s distinct without borrowing history diagnostics",
    (status, expected) => {
      const event = {
        intent: "latest" as const,
        status,
        sync: mixedSummary().sync,
      };
      expect(formatSyncFinalMessage(event)).toContain(expected);
      expect(formatSyncFinalMessage(event)).not.toContain(recoveryReason);
      expect(formatSyncResultLine(event)).toContain(
        "older history needs attention",
      );
      expect(formatSyncResultLine(event)).not.toContain(recoveryReason);
      expect(formatSyncCounts(event)).toBeUndefined();
    },
  );
  it.each(["failed", "cancelled", "budget-limited", "running"] as const)(
    "renders durable %s honestly after reload",
    async (outcome) => {
      const value = mixedSummary();
      value.sync!.latest!.outcome = outcome;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response(value)),
      );
      render(<SyncHarness />);
      await screen.findByText(
        new RegExp(
          `Latest refresh ${outcome === "budget-limited" ? "paused" : outcome === "running" ? "interrupted" : outcome}`,
        ),
      );
      expect(screen.getByText("Older history needs attention.")).toBeTruthy();
      expect(screen.queryByText("Latest refresh finished.")).toBeNull();
    },
  );
  it.each(["partial", "unexpected", undefined])(
    "does not promote an unrecognized %s result into completed or refresh Health",
    async (status) => {
      const fetch = vi.fn((url: string) =>
        Promise.resolve(
          url === "/api/sync"
            ? new Response(`${JSON.stringify({ type: "result", status })}\n`)
            : response(mixedSummary()),
        ),
      );
      vi.stubGlobal("fetch", fetch);
      const dependencies = ports();
      const { result } = renderHook(() => useSyncFeature(dependencies));
      await act(() => result.current.loadImportSummary("startup", false));
      await act(() => result.current.syncNow("latest"));
      expect(result.current.syncRun.kind).toBe("failed");
      expect(result.current.syncRun.failureSummary).toContain(
        "outcome unknown",
      );
      expect(result.current.syncPillLabel).not.toBe("Complete");
      expect(result.current.syncRun.lines.at(-1)?.text).not.toContain(
        "Result: completed",
      );
      expect(dependencies.refreshHealthAfterSync).not.toHaveBeenCalled();
    },
  );
  it("keeps stale summary unconfirmed and disables latest without inviting recovery", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("unavailable")));
    render(<SyncHarness />);
    await act(async () => {});
    expect(
      screen
        .getByRole("button", { name: "Sync now — import latest Garmin data" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen.getByText(
        "Status unavailable. Refresh import summary before syncing.",
      ),
    ).toBeTruthy();
  });
});

function syncElement(
  overrides: Partial<React.ComponentProps<typeof SyncView>> = {},
) {
  return (
    <SyncView
      closeSyncView={vi.fn()}
      syncCloseRef={{ current: null }}
      syncPillKind="ok"
      syncPillLabel="Complete"
      runInBackground={vi.fn()}
      syncNow={vi.fn()}
      isSyncing={false}
      syncRun={emptySyncRun}
      syncLogRef={{ current: null }}
      importSummary={mixedSummary()}
      summaryKnown
      verifyConnection={vi.fn()}
      refreshSummary={vi.fn()}
      detailGarminId=""
      setDetailGarminId={vi.fn()}
      backfillDetail={vi.fn()}
      refreshDetailCoverage={vi.fn()}
      status={{ kind: "idle", message: "Ready" }}
      {...overrides}
    />
  );
}

describe("live Sync feedback", () => {
  it("keeps Sync and Memory busy cues animated with a scoped static reduced-motion fallback", () => {
    const css = readFileSync("src/app/style.css", "utf8");
    expect(css).toContain(
      ".sync-action-card details:not([open]) > :not(summary)",
    );
    expect(css).toMatch(
      /details:not\(\[open\]\) > :not\(summary\)\s*\{\s*display: none;/,
    );
    expect(css).toMatch(
      /\.sync-busy-cue,\s*\.memory-busy-cue\s*\{[^}]*animation: sync-busy-turn/,
    );
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.sync-busy-cue,\s*\.memory-busy-cue\s*\{\s*animation: none;\s*border-color: var\(--accent\)/,
    );
  });
  it.each(["local latest", "local history", "backend-only"])(
    "prioritizes %s over old success and removes busy on settlement",
    (scenario) => {
      const backend = scenario === "backend-only";
      const value = mixedSummary();
      value.syncActive = backend;
      const run = {
        ...emptySyncRun,
        kind: "completed" as const,
        finalMessage: "Latest refresh finished.",
        countSummary: "Old counts",
      };
      const view = render(
        syncElement({
          isSyncing: !backend,
          summaryKnown: backend,
          importSummary: value,
          syncRun: run,
          cancelSync: vi.fn(),
        }),
      );
      const card = screen.getByRole("region", { name: "Run Garmin sync" });
      const status = within(card).getByRole("status");
      expect(status.textContent).toBe("Syncing…");
      expect(status.closest("details")).toBeNull();
      expect(
        status.querySelector(".sync-busy-cue")?.getAttribute("aria-hidden"),
      ).toBe("true");
      expect(within(card).getAllByRole("status")).toHaveLength(1);
      expect(within(card).queryByText("Latest refresh finished.")).toBeNull();
      expect(
        within(card).getByText("Sync in progress").hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(card).getByRole("button", { name: "Cancel sync" }),
      ).toBeTruthy();
      if (backend) expect(within(card).queryByText("Old counts")).toBeNull();
      view.rerender(syncElement());
      expect(card.querySelector(".sync-busy-cue")).toBeNull();
      expect(within(card).getByRole("status").textContent).toBe(
        "Latest refresh finished.",
      );
    },
  );
  it("does not animate stale server claims, loading, persisted running or maintenance", () => {
    const value = mixedSummary();
    value.syncActive = true;
    const view = render(
      syncElement({ importSummary: value, summaryKnown: false }),
    );
    expect(document.querySelector(".sync-busy-cue")).toBeNull();
    expect(
      screen.getByText(
        "Status unavailable. Refresh import summary before syncing.",
      ),
    ).toBeTruthy();
    value.syncActive = false;
    value.sync!.latest!.outcome = "running";
    view.rerender(
      syncElement({
        importSummary: value,
        status: { kind: "busy", message: "Verify connector: working" },
      }),
    );
    expect(document.querySelector(".sync-busy-cue")).toBeNull();
    expect(screen.getByText(/Latest refresh interrupted/)).toBeTruthy();
  });
  it.each(["failed", "paused", "running", "completed"] as const)(
    "does not interpolate verbose raw %s final messages with details closed or open",
    (kind) => {
      const props = {
        syncRun: { ...emptySyncRun, kind, finalMessage: recoveryReason },
      };
      const view = render(syncElement(props));
      expect(document.body.textContent).not.toContain(recoveryReason);
      view.rerender(syncElement({ ...props, technicalOpen: true }));
      expect(document.body.textContent).not.toContain(recoveryReason);
      expect(document.querySelector(".sync-busy-cue")).toBeNull();
    },
  );
  it("supersedes old local success with later backend settlement without discarding diagnostics", async () => {
    let value = mixedSummary();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/api/sync"
          ? new Response(
              '{"type":"result","status":"completed","intent":"latest"}\n',
            )
          : response(value),
      ),
    );
    const { result } = renderHook(() => useSyncFeature(ports()));
    await act(() => result.current.loadImportSummary("startup", false));
    await act(() => result.current.syncNow());
    expect(result.current.syncRun.kind).toBe("completed");
    value = { ...mixedSummary(), syncActive: true };
    await act(() => result.current.refreshSummary());
    expect(result.current.syncPillLabel).toBe("Syncing");
    value = mixedSummary();
    value.sync!.latest!.outcome = "failed";
    await act(() => result.current.refreshSummary());
    expect(result.current.syncRun.kind).toBe("idle");
    expect(result.current.syncRun.lines.at(-1)?.text).toContain(
      "Result: completed",
    );
    const view = render(syncElement({ ...result.current }));
    expect(
      screen.getByText(
        "Latest refresh failed. Refresh import summary for status.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Latest refresh finished.")).toBeNull();
    expect(view.container.querySelector(".sync-busy-cue")).toBeNull();
  });
  it("does not let passive polling supersede a pending explicit summary refresh", async () => {
    vi.useFakeTimers();
    try {
      let complete!: (value: Response) => void;
      const fetch = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            complete = resolve;
          }),
      );
      vi.stubGlobal("fetch", fetch);
      const { result } = renderHook(() => useSyncFeature(ports()));
      let pending!: Promise<void>;
      act(() => {
        pending = result.current.refreshSummary();
      });
      await act(() => vi.advanceTimersByTimeAsync(15000));
      expect(fetch).toHaveBeenCalledTimes(1);
      await act(async () => {
        complete(response(mixedSummary()));
        await pending;
      });
      expect(result.current.summaryKnown).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it("uses the durable failed outcome for the status pill on a fresh reopen", async () => {
    const value = mixedSummary();
    value.sync = {
      ...value.sync!,
      operation: {
        version: 1,
        intent: "latest",
        outcome: "failed",
        updatedAt: "2026-11-20T12:00:00Z",
        stopReason: "rate-limit",
        detailsAttempted: 0,
        detailsProcessed: 0,
        detailsFailed: 0,
        detailsRemaining: 0,
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(value)),
    );
    const { result } = renderHook(() => useSyncFeature(ports()));
    await act(() => result.current.loadImportSummary("startup", false));
    expect(result.current.syncPillLabel).toBe("Failed");
    expect(result.current.syncPillKind).toBe("error");
  });
  it("passively observes automatic work and settlement across hidden views, refreshes data once, and cancels the backend owner", async () => {
    vi.useFakeTimers();
    try {
      let value = mixedSummary();
      value.sync = {
        ...value.sync!,
        operation: {
          version: 1,
          intent: "latest",
          outcome: "settled",
          updatedAt: "2026-11-20T12:00:00Z",
          stopReason: null,
          detailsAttempted: 0,
          detailsProcessed: 0,
          detailsFailed: 0,
          detailsRemaining: 0,
        },
      };
      const fetch = vi.fn(async (url: string) =>
        response(url === "/api/sync" ? { cancelled: true } : value),
      );
      vi.stubGlobal("fetch", fetch);
      const dependencies = ports();
      const refresh = vi.spyOn(dependencies, "refreshHealthAfterSync");
      const { result, unmount } = renderHook(() =>
        useSyncFeature(dependencies),
      );
      await act(() => result.current.loadImportSummary("startup", false));
      value = {
        ...value,
        syncActive: true,
        sync: {
          ...value.sync!,
          operation: {
            ...value.sync!.operation!,
            outcome: "running",
            updatedAt: "2026-11-20T13:00:00Z",
          },
        },
      };
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(result.current.syncPillLabel).toBe("Syncing");
      expect(result.current.summaryKnown).toBe(true);
      await act(async () => result.current.cancelSync());
      expect(fetch).toHaveBeenCalledWith("/api/sync", { method: "DELETE" });
      value = {
        ...value,
        syncActive: false,
        sync: {
          ...value.sync!,
          operation: {
            ...value.sync!.operation!,
            outcome: "settled",
            updatedAt: "2026-11-20T13:00:05Z",
          },
        },
      };
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(result.current.syncPillLabel).toBe("Complete");
      expect(refresh).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(refresh).toHaveBeenCalledTimes(1);
      const calls = fetch.mock.calls.length;
      unmount();
      await vi.advanceTimersByTimeAsync(10000);
      expect(fetch).toHaveBeenCalledTimes(calls);
    } finally {
      vi.useRealTimers();
    }
  });
  it("reconciles backend-only activity through an explicit summary refresh", async () => {
    let complete!: (response: Response) => void;
    const value = mixedSummary();
    value.syncActive = true;
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(value))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            complete = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue(response(mixedSummary()));
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useSyncFeature(ports()));
    await act(() => result.current.loadImportSummary("startup", false));
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.syncPillLabel).toBe("Syncing");
    await act(() => result.current.syncNow());
    expect(fetch).toHaveBeenCalledTimes(1);
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.refreshSummary();
    });
    expect(result.current.summaryKnown).toBe(false);
    expect(result.current.syncPillKind).not.toBe("busy");
    await act(async () => {
      complete(response(value));
      await pending;
    });
    expect(result.current.syncPillKind).toBe("busy");
    await act(() => result.current.refreshSummary());
    expect(result.current.syncPillKind).not.toBe("busy");
    await act(() => result.current.refreshSummary());
    expect(result.current.syncPillLabel).not.toBe("Syncing");
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});

describe("truthful Sync UI admission", () => {
  it("dispatches distinct explicit intents, and never treats an unchecked history object as authority", async () => {
    const fetch = vi.fn((url: string) =>
      Promise.resolve(
        url === "/api/sync"
          ? new Response('{"type":"result","status":"completed"}\n')
          : response(summary()),
      ),
    );
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useSyncFeature(ports()));
    await act(() => result.current.syncNow());
    expect(fetch).not.toHaveBeenCalled();
    await act(() => result.current.loadImportSummary("startup", false));
    await act(() => result.current.syncNow("latest"));
    await act(() => result.current.syncNow("history"));
    expect(
      fetch.mock.calls
        .filter(([url]) => url === "/api/sync")
        .map((call) =>
          JSON.parse(
            (call as unknown as [string, RequestInit])[1].body as string,
          ),
        ),
    ).toEqual([{ intent: "latest" }, { intent: "history" }]);
  });
  it("retains facts but invalidates stale summary eligibility until an explicit successful refresh", async () => {
    let fails = false;
    const fetch = vi.fn(() =>
      fails
        ? Promise.reject(new Error("unavailable"))
        : Promise.resolve(response(summary())),
    );
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useSyncFeature(ports()));
    await act(() => result.current.loadImportSummary("startup", false));
    fails = true;
    await act(() => result.current.refreshSummary());
    expect(result.current.importSummary?.activities).toBe(8);
    expect(result.current.summaryKnown).toBe(false);
    await act(() => result.current.syncNow("history"));
    await act(() => result.current.syncNow("latest"));
    expect(fetch).toHaveBeenCalledTimes(2);
    fails = false;
    await act(() => result.current.refreshSummary());
    expect(result.current.summaryKnown).toBe(true);
  });
  it("ignores superseded summary reads rather than restoring stale continuation", async () => {
    let finish!: (value: Response) => void;
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(response(summary("complete")));
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useSyncFeature(ports()));
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.loadImportSummary("startup", false);
    });
    await act(() => result.current.refreshSummary());
    await act(async () => {
      finish(response(summary()));
      await pending;
    });
    expect(result.current.importSummary?.sync?.historical.state).toBe(
      "complete",
    );
  });
  it("keeps technical logs collapsed and non-live while concise state and actual history action stay visible", () => {
    const syncNow = vi.fn(async () => {});
    const element = (
      <SyncView
        closeSyncView={vi.fn()}
        syncCloseRef={{ current: null }}
        syncPillKind="idle"
        syncPillLabel="Ready"
        runInBackground={vi.fn()}
        syncNow={syncNow}
        isSyncing={false}
        syncRun={{
          ...emptySyncRun,
          lines: [{ text: "Sanitized diagnostic", severity: "info" }],
        }}
        syncLogRef={{ current: null }}
        importSummary={summary()}
        summaryKnown
        verifyConnection={vi.fn()}
        refreshSummary={vi.fn()}
        detailGarminId=""
        setDetailGarminId={vi.fn()}
        backfillDetail={vi.fn()}
        refreshDetailCoverage={vi.fn()}
        status={{ kind: "idle", message: "Ready" }}
      />
    );
    const view = render(element);
    const log = screen.getByLabelText("Current sync progress log");
    expect(log.closest("details")?.open).toBe(false);
    expect(log.hasAttribute("aria-live")).toBe(false);
    expect(screen.getByText("Technical details").tagName).toBe("SUMMARY");
    expect(
      screen.getByRole("button", { name: "Continue historical import" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Sync now — import latest Garmin data",
      }),
    );
    expect(syncNow).toHaveBeenCalledWith("latest");
    fireEvent.click(
      screen.getByRole("button", { name: "Continue historical import" }),
    );
    expect(syncNow).toHaveBeenCalledWith("history");
    view.rerender(
      React.cloneElement(element, { isSyncing: true, summaryKnown: false }),
    );
    expect(
      screen
        .getAllByRole("status")
        .filter((el) => el.classList.contains("sync-current-status")),
    ).toHaveLength(1);
    expect(screen.queryByText(/Summary truth is not confirmed/)).toBeNull();
  });
});

describe("limited progress continuing into automatic discovery", () => {
  const discoverReason =
    "Saved progress stopped at a date limit. Automatic discovery can continue farther back; imported data will be kept.";
  function reconcilable(): ImportSummaryPayload {
    const value = summary();
    value.sync!.operation = {
      version: 1,
      intent: "latest",
      outcome: "settled",
      updatedAt: "2026-11-15T09:00:00Z",
      stopReason: null,
      detailsAttempted: 2,
      detailsProcessed: 2,
      detailsFailed: 0,
      detailsRemaining: 0,
      activitiesProcessed: 10,
      healthDaysRefreshed: 14,
    };
    value.sync!.historical = {
      state: "available",
      action: "discover",
      next: { family: "health", date: "2024-05-31" },
      limit: null,
      savedLimit: "2024-06-01",
      noDataBefore: null,
      recovery: null,
      remoteLowerBound: null,
      interrupted: false,
      reason: discoverReason,
    };
    return value;
  }
  it("shows latest success separately and dispatches exactly one explicit discover", async () => {
    let body: string | undefined;
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/sync") {
        body = String(init?.body);
        return new Response(
          `${JSON.stringify({ type: "result", status: "completed", intent: "discover", sync: summary("complete").sync })}\n`,
        );
      }
      return response(reconcilable());
    });
    vi.stubGlobal("fetch", fetch);
    render(<SyncHarness />);
    const card = await screen.findByRole("region", { name: "Run Garmin sync" });
    await within(card).findByText("Latest refresh finished.");
    expect(
      within(card).getByText(
        "10 activity records processed · 14 health dates refreshed · 2 details completed · 2 attempted · 0 remaining",
      ),
    ).toBeTruthy();
    expect(
      within(card).queryByText("Older history needs attention."),
    ).toBeNull();
    expect(
      within(card).getByText(/Saved progress stopped at 2024-06-01/)
        .textContent,
    ).toContain("Total history unknown.");
    expect(
      within(card).queryByRole("button", {
        name: /Continue|Import older|Reset/,
      }),
    ).toBeNull();
    const details = within(card).getByText("Technical details")
      .parentElement as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(
      within(details).getByText(
        /Saved scope: 2024-06-01; current scope: automatic discovery/,
      ),
    ).toBeTruthy();
    expect(
      fetch.mock.calls.filter(([url]) => url === "/api/sync"),
    ).toHaveLength(0);
    const button = within(card).getByRole("button", {
      name: "Discover older history",
    });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() =>
      expect(within(card).getByRole("status").textContent).toContain(
        "Older history discovery finished",
      ),
    );
    expect(
      fetch.mock.calls.filter(([url]) => url === "/api/sync"),
    ).toHaveLength(1);
    expect(JSON.parse(body!)).toEqual({ intent: "discover" });
  });
  it.each([
    ["inconsistent", "Saved progress records disagree"],
    ["scope-changed", "uses another date limit (2024-06-01)"],
    ["unsupported", "Use a compatible app build"],
    ["no-progress", "made no progress"],
  ] as const)(
    "explains blocked %s recovery once without an executable action",
    async (recovery, text) => {
      const value = reconcilable();
      value.sync!.historical = {
        ...value.sync!.historical,
        state: "blocked",
        action: null,
        next: null,
        limit: "2023-01-01",
        recovery,
        reason: "server reason",
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response(value)),
      );
      render(<SyncHarness />);
      const card = await screen.findByRole("region", {
        name: "Run Garmin sync",
      });
      await within(card).findByText("Latest refresh finished.");
      expect(
        within(card).getAllByText("Older history needs attention."),
      ).toHaveLength(1);
      expect(
        within(card)
          .getByText(new RegExp(text.replace(/[()]/g, "\\$&")))
          .closest("details"),
      ).toBeNull();
      expect(card.textContent).not.toMatch(/delete|reset|log in|sign in/i);
      expect(
        within(card).queryByRole("button", {
          name: /Discover|Continue|Import older/,
        }),
      ).toBeNull();
    },
  );
  it("hook refuses discover when the summary does not offer it and history when it does", async () => {
    const fetch = vi.fn(async (_url: string) => response(reconcilable()));
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useSyncFeature(ports()));
    await act(() => result.current.loadImportSummary("startup", false));
    await act(() => result.current.syncNow("history"));
    expect(
      fetch.mock.calls.filter(([url]) => url === "/api/sync"),
    ).toHaveLength(0);
    fetch.mockImplementation(async (_url: string) => response(summary()));
    await act(() => result.current.loadImportSummary("startup", false));
    await act(() => result.current.syncNow("discover"));
    expect(
      fetch.mock.calls.filter(([url]) => url === "/api/sync"),
    ).toHaveLength(0);
  });
});

describe("automatic discovery that found the start of the data", () => {
  it.each(["history", "latest"] as const)(
    "offers one explicit recovery alongside a saved %s failure",
    async (intent) => {
      let value = summary();
      value.sync!.operation = {
        version: 1,
        intent,
        outcome: "failed",
        updatedAt: "2026-09-21T09:00:00Z",
        stopReason: "protocol",
        detailsAttempted: 0,
        detailsProcessed: 0,
        detailsFailed: 0,
        detailsRemaining: 0,
      };
      value.sync!.historical = {
        ...value.sync!.historical,
        limit: null,
        savedLimit: null,
        next: { family: "hint", date: "2026-09-07" },
        retry: "truncated-discovery",
        reason:
          "Continue to recheck the last discovery window. Imported data will be kept.",
      };
      const fetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/sync" && init?.method === "POST") {
          value = summary("complete");
          return new Response(
            `${JSON.stringify({ type: "result", status: "completed", intent: "history", sync: value.sync })}\n`,
          );
        }
        return response(value);
      });
      vi.stubGlobal("fetch", fetch);
      render(<SyncHarness />);
      const card = await screen.findByRole("region", {
        name: "Run Garmin sync",
      });
      const button = await within(card).findByRole("button", {
        name: "Continue historical import",
      });
      const posts = () =>
        fetch.mock.calls.filter(
          ([url, init]) => url === "/api/sync" && init?.method === "POST",
        );
      expect(
        within(card).queryByText("Older history needs attention."),
      ).toBeNull();
      expect(
        within(card).getByText(
          "Recheck the last discovery window without losing imported data.",
        ),
      ).toBeTruthy();
      expect(Boolean(within(card).queryByText("Garmin connection help"))).toBe(
        intent === "latest",
      );
      expect(Boolean(within(card).queryByText(/Resolve the failure/))).toBe(
        intent === "latest",
      );
      expect(posts()).toHaveLength(0);
      fireEvent.click(button);
      await waitFor(() =>
        expect(
          within(card).queryByRole("button", {
            name: "Continue historical import",
          }),
        ).toBeNull(),
      );
      expect(posts()).toHaveLength(1);
      expect(JSON.parse(String(posts()[0][1]?.body))).toEqual({
        intent: "history",
      });
    },
  );

  it("shows a terminal no-older-data state with no historical action", async () => {
    const value = summary("complete");
    value.sync!.historical = {
      ...value.sync!.historical,
      limit: null,
      savedLimit: null,
      noDataBefore: "2024-07-15",
      reason: "No older Garmin data found before 2024-07-15.",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(value)),
    );
    render(<SyncHarness />);
    const card = await screen.findByRole("region", { name: "Run Garmin sync" });
    expect(
      await within(card).findByText("Older history complete."),
    ).toBeTruthy();
    expect(
      within(card).getByText("No Garmin data found before 2024-07-15."),
    ).toBeTruthy();
    expect(
      within(card).queryByRole("button", {
        name: /Discover|Continue|Import older/,
      }),
    ).toBeNull();
    expect(card.textContent).not.toContain("remote earliest history unknown");
  });
});

describe("cancel reaches the server", () => {
  it("sends an explicit DELETE to /api/sync when Cancel sync is pressed", async () => {
    let release: (() => void) | undefined;
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/sync" && init?.method === "POST")
        return new Response(
          new ReadableStream({
            start(controller) {
              release = () => controller.close();
            },
          }),
        );
      if (url === "/api/sync" && init?.method === "DELETE") {
        release?.();
        return response({ cancelled: true });
      }
      return response(summary());
    });
    vi.stubGlobal("fetch", fetch);
    render(<SyncHarness />);
    const card = await screen.findByRole("region", { name: "Run Garmin sync" });
    await within(card).findByRole("button", {
      name: "Continue historical import",
    });
    fireEvent.click(
      within(card).getByRole("button", { name: "Continue historical import" }),
    );
    fireEvent.click(
      await within(card).findByRole("button", { name: "Cancel sync" }),
    );
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) => url === "/api/sync" && init?.method === "DELETE",
        ),
      ).toBe(true),
    );
  });
});
