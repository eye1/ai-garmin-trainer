import { afterEach, describe, expect, it, vi } from "vitest";
import {
  autoSyncAttempt,
  evaluateAutoSync,
} from "../src/lib/garmin/auto-sync-policy";
import {
  discoveryState,
  TRUNCATED_DISCOVERY_DETAIL,
} from "../src/lib/garmin/discovery-policy";
import { historyState } from "../src/lib/garmin/history-policy";
import {
  historicalAction,
  type SyncOperation,
} from "../src/lib/garmin/sync-policy";
import {
  autoSyncLifetime,
  createAutoSyncSchedule,
} from "../src/lib/garmin/auto-sync-lifetime";

const AUTO_SYNC_INTERVAL_MS = 3_600_000;
const success = "2026-11-20T12:00:00.000Z";
const start = Date.parse(success);
function completed() {
  const history = historyState(null, "2026-11-20", "2026-11-20");
  history.outcome = "settled";
  history.updatedAt = success;
  history.health.nextDate =
    history.body.nextDate =
    history.activities.nextDate =
      null;
  const operation: SyncOperation = {
    version: 1,
    intent: "latest",
    outcome: "settled",
    updatedAt: success,
    stopReason: null,
    detailsAttempted: 0,
    detailsProcessed: 0,
    detailsFailed: 0,
    detailsRemaining: 0,
  };
  return {
    enabled: true,
    keyReady: true,
    history,
    discovery: null,
    sync: {
      historical: historicalAction({
        history,
        discovery: null,
        repairs: [],
        exists: true,
        active: false,
        limit: history.limit,
      }),
      detailsRemaining: 0,
      operation,
      latest: null,
    },
    attempt: null,
    now: start + AUTO_SYNC_INTERVAL_MS,
  };
}

function dueAutoSync(input: Parameters<typeof evaluateAutoSync>[0]) {
  return evaluateAutoSync(input).attempt;
}

const pauseAt = "2026-11-20T12:30:00.000Z";
const limit = "2026-11-20";

afterEach(() => vi.useRealTimers());
describe("hourly current-scope admission", () => {
  it("admits once at the elapsed boundary, not before or after clock rollback; reopen/wake does not replay missed hours", () => {
    const state = completed();
    expect(dueAutoSync({ ...state, now: state.now - 1 })).toBeNull();
    expect(evaluateAutoSync({ ...state, now: start - 1 })).toEqual({
      status: {
        state: "scheduled",
        nextDueAt: "2026-11-20T13:00:00.000Z",
        due: false,
      },
      attempt: null,
    });
    const { attempt, status } = evaluateAutoSync(state);
    expect(status).toEqual({
      state: "scheduled",
      nextDueAt: "2026-11-20T13:00:00.000Z",
      due: true,
    });
    expect(attempt).toMatchObject({
      version: 1,
      scope: state.history.limit,
      lastSuccessAt: success,
    });
    expect(autoSyncAttempt(JSON.stringify(attempt))).toEqual(attempt);
    expect(
      dueAutoSync({
        ...state,
        attempt,
        now: state.now + 20 * AUTO_SYNC_INTERVAL_MS,
      }),
    ).toBeNull();
    expect(
      dueAutoSync({ ...state, now: state.now + 20 * AUTO_SYNC_INTERVAL_MS }),
    ).not.toBeNull();
  });
  it("reconstructs legacy successful history without inventing a timestamp and lets manual success postpone the hour", () => {
    const state = completed();
    expect(
      dueAutoSync({ ...state, sync: { ...state.sync, operation: null } }),
    ).not.toBeNull();
    state.sync.operation.updatedAt = new Date(state.now - 1000).toISOString();
    expect(dueAutoSync(state)).toBeNull();
    state.sync.operation.updatedAt = "invalid";
    expect(dueAutoSync(state)).toBeNull();
  });
  it.each(["cancelled", "budget-limited"] as const)(
    "admits complete %s history and discovery without counting the pause as a success",
    (outcome) => {
      const state = completed();
      state.history.outcome = outcome;
      state.history.updatedAt = pauseAt;
      const discovery = {
        ...discoveryState(null, limit, null),
        operation: {
          phase: "settled" as const,
          startedAt: success,
          updatedAt: pauseAt,
          attempts: 1,
          batches: 1,
          outcome,
          stopReason: null,
        },
      };
      expect(dueAutoSync({ ...state, discovery })?.lastSuccessAt).toBe(success);
      const legacy = { ...state.sync, operation: null };
      expect(evaluateAutoSync({ ...state, discovery, sync: legacy })).toEqual({
        status: { state: "waiting", reason: "last-sync-unfinished" },
        attempt: null,
      });
      const latest = {
        version: 1 as const,
        outcome: "settled" as const,
        updatedAt: success,
        activitiesProcessed: 0,
        healthDaysRefreshed: 0,
      };
      expect(
        dueAutoSync({ ...state, discovery, sync: { ...legacy, latest } })
          ?.lastSuccessAt,
      ).toBe(success);
    },
  );
  it.each(["running", "failed"] as const)(
    "refuses %s history and discovery",
    (outcome) => {
      const state = completed();
      const discovery = {
        ...discoveryState(null, limit, null),
        operation: {
          phase: "settled" as const,
          startedAt: success,
          updatedAt: pauseAt,
          attempts: 1,
          batches: 1,
          outcome,
          stopReason: null,
        },
      };
      const blocked = {
        status: { state: "waiting", reason: "history-recovery" },
        attempt: null,
      };
      expect(evaluateAutoSync({ ...state, discovery })).toEqual(blocked);
      state.history.outcome = outcome;
      expect(evaluateAutoSync(state)).toEqual(blocked);
    },
  );
  it("waits for explicit Continue even if a truncated discovery failure is actionable", () => {
    const state = completed();
    state.history.outcome = "failed";
    state.history.failureClass = "protocol";
    const discovery = discoveryState(null, limit, limit);
    discovery.operation = {
      phase: "settled",
      startedAt: success,
      updatedAt: pauseAt,
      attempts: 1,
      batches: 0,
      outcome: "failed",
      stopReason: TRUNCATED_DISCOVERY_DETAIL,
    };
    state.sync.historical = historicalAction({
      history: state.history,
      discovery,
      repairs: [],
      exists: true,
      limit,
      active: false,
    });
    expect(state.sync.historical.action).toBe("continue");
    expect(evaluateAutoSync({ ...state, discovery })).toEqual({
      status: { state: "waiting", reason: "history-recovery" },
      attempt: null,
    });
  });
  it.each(["running", "failed", "cancelled", "budget-limited"] as const)(
    "never retries a %s latest operation",
    (outcome) => {
      const state = completed();
      state.sync.operation.outcome = outcome;
      expect(evaluateAutoSync(state)).toEqual({
        status: { state: "waiting", reason: "last-sync-unfinished" },
        attempt: null,
      });
    },
  );
  const remaining = [
    [
      "repair",
      (history, _discovery) => {
        history.unresolvedHealth = [limit];
      },
    ],
    [
      "health",
      (_history, discovery) => {
        discovery.positiveDates = [limit];
      },
    ],
    [
      "health",
      (history, _discovery) => {
        history.health.nextDate = limit;
      },
    ],
    [
      "activities",
      (history, _discovery) => {
        history.activities.nextDate = limit;
      },
    ],
    [
      "body",
      (history, _discovery) => {
        history.body.nextDate = limit;
      },
    ],
    [
      "hint",
      (_history, discovery) => {
        discovery.nextHintEnd = limit;
      },
    ],
  ] as const satisfies readonly (readonly [
    string,
    (
      history: ReturnType<typeof historyState>,
      discovery: ReturnType<typeof discoveryState>,
    ) => void,
  ])[];
  describe.each(["cancelled", "budget-limited"] as const)(
    "%s history",
    (outcome) => {
      it.each(remaining)("waits when %s work remains", (family, seed) => {
        const state = completed();
        state.history.outcome = outcome;
        const discovery = discoveryState(null, limit, null);
        seed(state.history, discovery);
        const historical = historicalAction({
          history: state.history,
          discovery,
          repairs: [],
          exists: true,
          active: false,
          limit,
        });
        expect(historical.next?.family).toBe(family);
        expect(
          evaluateAutoSync({
            ...state,
            discovery,
            sync: { ...state.sync, historical },
          }),
        ).toEqual({
          status: { state: "waiting", reason: "history-unfinished" },
          attempt: null,
        });
      });
    },
  );
  it("refuses missing history, incompatible scope, recovery, unresolved work, unknown operation and live claim", () => {
    const state = completed();
    expect(dueAutoSync({ ...state, history: null })).toBeNull();
    expect(
      dueAutoSync({ ...state, sync: { ...state.sync, detailsRemaining: 1 } }),
    ).toBeNull();
    expect(
      dueAutoSync({
        ...state,
        sync: { ...state.sync, operationInvalid: true },
      }),
    ).toBeNull();
    for (const historical of [
      { ...state.sync.historical, state: "active" as const },
      { ...state.sync.historical, state: "available" as const },
      { ...state.sync.historical, limit: null },
      { ...state.sync.historical, recovery: "failed" as const },
    ])
      expect(
        dueAutoSync({ ...state, sync: { ...state.sync, historical } }),
      ).toBeNull();
  });
  it.each([
    "",
    "{}",
    "null",
    '{"version":99}',
    '{"version":1,"scope":null,"lastSuccessAt":"bad","attemptedAt":"bad"}',
    '{"version":1,"scope":"2026-02-30","lastSuccessAt":"2026-11-20T12:00:00Z","attemptedAt":"2026-11-20T13:00:00Z"}',
  ])("preserves/refuses unsupported attempt bytes %s", (raw) => {
    expect(() => autoSyncAttempt(raw)).toThrow();
    expect(autoSyncAttempt(null)).toBeNull();
  });
});

describe("owned timer lifetime", () => {
  it("coalesces concurrent ticks and a long operation; shutdown cancels and never reschedules", async () => {
    vi.useFakeTimers();
    autoSyncLifetime().stopping = false;
    let settle!: () => void;
    const signals: AbortSignal[] = [];
    const tick = vi.fn((signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<void>((resolve) => {
        settle = resolve;
      });
    });
    const owner = createAutoSyncSchedule(tick);
    const first = owner.run();
    await owner.run();
    await vi.advanceTimersByTimeAsync(20 * AUTO_SYNC_INTERVAL_MS);
    expect(tick).toHaveBeenCalledTimes(1);
    const signal = signals[0];
    owner.stop();
    expect(signal.aborted).toBe(true);
    expect(autoSyncLifetime().stopping).toBe(true);
    settle();
    await first;
    await vi.advanceTimersByTimeAsync(2 * AUTO_SYNC_INTERVAL_MS);
    expect(tick).toHaveBeenCalledTimes(1);
  });
  it("reevaluates after readiness/wake without immediate transport-error retries", async () => {
    vi.useFakeTimers();
    const tick = vi.fn(async () => {
      throw new Error("unavailable");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const owner = createAutoSyncSchedule(tick);
    await owner.run();
    expect(warn).toHaveBeenCalledWith(
      "Trainer operation failed",
      expect.objectContaining({ operation: "Run automatic Garmin sync" }),
    );
    await vi.advanceTimersByTimeAsync(29_999);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(2);
    owner.stop();
    warn.mockRestore();
  });
});
