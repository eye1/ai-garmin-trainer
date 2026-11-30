import type { GarminImportPorts } from "./import-ports";
import {
  AUTO_SYNC_CHECKPOINT,
  autoSyncAttempt,
  dueAutoSync,
} from "./auto-sync-policy";
import {
  historicalAction,
  historicalIntentAdmitted,
  latestSyncState,
  LATEST_CHECKPOINT,
  nextHistoricalWork,
  SYNC_CHECKPOINT,
  syncOperation,
  type SyncOperation,
  type SyncStopReason,
  type SyncIntent,
  type SyncState,
} from "./sync-policy";
import type { GarminHistoryState } from "./history-policy";
import {
  automaticFloor,
  historyScope,
  reconcileToAutomatic,
} from "./scope-policy";
import type { GarminDiscoveryState } from "./discovery-policy";
import {
  BatchEnd,
  DISCOVERY_CHECKPOINT,
  DISCOVERY_LIMITS,
  LIVE_SMOKE_LIMITS,
  discoveryState,
} from "./discovery-policy";
import type { GarminSyncResult, ProgressReporter } from "./import-contracts";
import { describeGarminFailure, isoDate } from "./import-policy";
import {
  FRESHNESS_CHECKPOINT,
  coveredHealth,
  downloadedHealth,
  latestFreshness,
  latestHealthDates,
  localDate,
  transitionToCoverage,
} from "./latest-policy";
import { dayCoverage } from "./coverage-policy";
import type { PrimaryUpload } from "./primary-upload";
import { createBaselineImports } from "./baseline-import";
import { createDetailImports } from "./detail-import";
import {
  HISTORY_CHECKPOINT,
  SYNC_LIMITS,
  SyncPause,
  UnrecognizedHealthReply,
  checked,
  healthHasMetrics,
  historyDateAllowed,
  historyFailureClass,
  historyState,
  historyWindowStart,
  savedHistoryState,
  shiftDate,
} from "./history-policy";

type SyncOptions = {
  cancelled?: () => boolean;
  interactive?: boolean;
  finiteLiveSmoke?: boolean;
  intent?: SyncIntent;
};

class NoHistoryProgress extends Error {
  constructor() {
    super(
      "Garmin history made no forward progress; unresolved work is retained for explicit recovery.",
    );
  }
}

export function createGarminImports({
  store,
  createReader,
  historyStartDate,
  clock,
  wait,
  reportFailure = describeGarminFailure,
}: GarminImportPorts) {
  const baseline = createBaselineImports(store, clock, reportFailure);
  const details = createDetailImports(store, createReader, reportFailure);
  let running = false;
  // Explicit server-side cancel; independent of HTTP disconnect propagation.
  let cancelRequested = false;

  function repairCandidates(
    state: GarminHistoryState,
    today: string,
    recentStart: string,
    handled = new Set<string>(),
  ) {
    const range = {
      startDate:
        state.limit ??
        [
          store.healthHistoryBounds?.().oldestStored,
          state.health.oldestChecked,
          ...state.unresolvedHealth,
        ]
          .filter((date): date is string => Boolean(date))
          .sort()[0] ??
        recentStart,
      endDate: shiftDate(recentStart, -1),
    };
    function select(startDate: string) {
      const search = { ...range, startDate };
      if (startDate > range.endDate) return [];
      return [
        ...new Set([
          ...state.unresolvedHealth,
          ...store.listDailyHealthMissingGapDates(search),
          ...store.listDailyHealthRepairCandidateDates(search),
          ...store.listDailyHealthIntensityRepairCandidateDates(search),
        ]),
      ]
        .filter(
          (date) =>
            date >= startDate &&
            date <= range.endDate &&
            date <= today &&
            !handled.has(date),
        )
        .sort();
    }
    const next = select(
      state.repairAfter ? shiftDate(state.repairAfter, 1) : range.startDate,
    );
    return next.length || !state.repairAfter ? next : select(range.startDate);
  }

  function syncSummary(active = running) {
    const limit = historyStartDate() || null;
    const today = isoDate(clock());
    const recentStart =
      limit && limit > shiftDate(today, -13) ? limit : shiftDate(today, -13);
    const rawHistory = store.getCheckpoint(HISTORY_CHECKPOINT);
    const rawDiscovery = store.getCheckpoint(DISCOVERY_CHECKPOINT);
    let history: GarminHistoryState = historyState(null, limit, today);
    let discovery: GarminDiscoveryState | null = null;
    let invalid = false;
    try {
      // Validate against the saved scope first: reads never reset a changed limit.
      if (rawHistory) history = savedHistoryState(rawHistory);
      discovery = discoveryState(
        rawDiscovery,
        // Absent discovery is "no discovery progress" under the saved scope.
        rawDiscovery
          ? (JSON.parse(rawDiscovery) as GarminDiscoveryState).limit
          : history.limit,
        history.health.nextDate,
      );
    } catch (error) {
      reportFailure(
        "Read saved Garmin history and discovery checkpoints",
        error,
      );
      invalid = true;
    }
    const scope = historyScope({
      history: rawHistory && !invalid ? history : null,
      discovery: rawDiscovery && !invalid ? discovery : null,
      limit,
      invalid,
    });
    let latest: SyncState["latest"] = null;
    try {
      latest = latestSyncState(store.getCheckpoint(LATEST_CHECKPOINT));
    } catch (error) {
      reportFailure("Read saved latest Garmin checkpoint", error);
      /* Preserve unsupported bytes; no refresh result is claimed. */
    }
    let operation: SyncOperation | null = null;
    let operationInvalid = false;
    try {
      operation = syncOperation(store.getCheckpoint(SYNC_CHECKPOINT));
    } catch (error) {
      reportFailure("Read saved Garmin operation checkpoint", error);
      operationInvalid = true;
      /* Unsupported operation state remains unknown; never rewrite on read. */
    }
    const sync: SyncState = {
      operation,
      operationInvalid,
      detailsRemaining: store.listActivityIdsNeedingDetail().length,
      latest,
      historical: historicalAction({
        history,
        discovery,
        repairs:
          scope.kind === "blocked"
            ? []
            : repairCandidates(
                scope.kind === "reconcilable"
                  ? reconcileToAutomatic(history, null).history
                  : history,
                today,
                recentStart,
              ),
        exists: Boolean(rawHistory),
        discoveryExists: Boolean(rawDiscovery),
        active,
        limit,
        invalid,
      }),
    };
    return {
      sync,
      history: rawHistory && !invalid ? history : null,
      discovery: rawDiscovery && !invalid ? discovery : null,
    };
  }

  function runGarminSync(
    onProgress?: ProgressReporter,
    options?: SyncOptions & { intent?: undefined },
  ): Promise<GarminSyncResult & { history: GarminHistoryState }>;
  function runGarminSync(
    onProgress: ProgressReporter | undefined,
    options: SyncOptions,
  ): Promise<GarminSyncResult>;
  async function runGarminSync(
    onProgress: ProgressReporter = () => undefined,
    options: SyncOptions = {},
  ): Promise<GarminSyncResult> {
    if (running)
      throw new Error(
        "A Garmin sync is already running; refresh the durable summary before retrying.",
      );
    const limit = historyStartDate() || null;
    const started = clock().getTime();
    const today = isoDate(clock());
    const recentStart =
      limit && limit > shiftDate(today, -13) ? limit : shiftDate(today, -13);
    const historical = options.intent !== "latest";
    const healthToday = historical ? today : localDate(clock());
    let freshness = historical
      ? null
      : latestFreshness(
          store.getCheckpoint(FRESHNESS_CHECKPOINT),
          store.listStoredDailyHealthDates(),
          healthToday,
          limit,
        );
    let upload: PrimaryUpload = {
      kind: "unknown",
      reason: "unrecognized-reply",
    };
    // Unknown versions are preserved and refuse mutation, never silently reset.
    syncOperation(store.getCheckpoint(SYNC_CHECKPOINT));
    if (!historical) latestSyncState(store.getCheckpoint(LATEST_CHECKPOINT));
    // The transition must commit history and discovery together, which only
    // the interactive operation owns.
    if (options.intent === "discover" && !options.interactive)
      throw new Error(
        "Discover older history requires the interactive operation.",
      );
    // Server revalidation: an explicit intent runs only its own current action;
    // no request ever resets saved progress whose scope differs.
    if (
      historical &&
      !historicalIntentAdmitted(syncSummary().sync.historical, options.intent)
    )
      throw new Error(
        "Historical work is not actionable; refresh summary and preserve saved state for recovery.",
      );
    const rawHistory = historical
      ? store.getCheckpoint(HISTORY_CHECKPOINT)
      : null;
    // The explicit discover action plans the finite -> automatic transition
    // from validated snapshots; it is committed by the first coherent save.
    const reconciled =
      options.intent === "discover"
        ? reconcileToAutomatic(
            savedHistoryState(rawHistory!),
            (() => {
              const raw = store.getCheckpoint(DISCOVERY_CHECKPOINT);
              return raw
                ? discoveryState(
                    raw,
                    (JSON.parse(raw) as GarminDiscoveryState).limit,
                    null,
                  )
                : null;
            })(),
          )
        : null;
    // Latest work has independent settlement and never writes family/discovery state.
    const state = reconciled
      ? reconciled.history
      : historyState(rawHistory, limit, today);
    const interactive = Boolean(options.interactive);
    const operationLimits = interactive
      ? options.finiteLiveSmoke
        ? LIVE_SMOKE_LIMITS
        : DISCOVERY_LIMITS
      : SYNC_LIMITS;
    if (interactive && !wait)
      throw new Error("Interactive sync requires an owned pacing port.");
    const discovery =
      interactive && historical
        ? (reconciled?.discovery ??
          discoveryState(
            reconciled ? null : store.getCheckpoint(DISCOVERY_CHECKPOINT),
            limit,
            state.health.nextDate,
          ))
        : undefined;
    if (discovery)
      discovery.operation = {
        phase: "recent",
        startedAt: clock().toISOString(),
        updatedAt: clock().toISOString(),
        attempts: 0,
        batches: 0,
        outcome: "running",
        stopReason: null,
      };
    const localHealth = store.healthHistoryBounds?.();
    // Local metric evidence describes imported data only, not remote inception.
    if (
      localHealth?.oldestWithMetrics &&
      (!state.health.oldestImported ||
        localHealth.oldestWithMetrics < state.health.oldestImported)
    )
      state.health.oldestImported = localHealth.oldestWithMetrics;
    const syncRunId = store.recordSyncRun("running", {
      coverageStart: recentStart,
      coverageEnd: today,
    });
    let operations = 0;
    let batchOperations = 0;
    let batchStarted = started;
    let lastDispatch: number | null = null;
    let readFailure: unknown;
    const overallRemaining = () =>
      Math.max(0, operationLimits.milliseconds - (clock().getTime() - started));
    const checkStop = (admitting = false) => {
      if (control.cancelled()) throw new SyncPause("cancelled");
      if (readFailure) throw readFailure;
      if (
        overallRemaining() <= 0 ||
        (admitting && operations >= operationLimits.operations)
      )
        throw new SyncPause("budget-limited");
      // Only a pre-dispatch boundary can renew an internal batch. Never replay
      // an in-flight timeout or reset cumulative attempts/the operation clock.
      if (
        admitting &&
        (batchOperations >= SYNC_LIMITS.operations ||
          clock().getTime() - batchStarted >= SYNC_LIMITS.milliseconds)
      ) {
        if (!interactive) throw new SyncPause("budget-limited");
        batchOperations = 0;
        batchStarted = clock().getTime();
      }
    };
    const control = {
      cancelled: () => cancelRequested || Boolean(options.cancelled?.()),
      remainingMs: () =>
        Math.min(
          overallRemaining(),
          Math.max(
            0,
            SYNC_LIMITS.milliseconds - (clock().getTime() - batchStarted),
          ),
        ),
      failed: interactive
        ? (error: unknown) => {
            if (!(error instanceof BatchEnd)) readFailure ??= error;
          }
        : undefined,
      async admit() {
        checkStop(true);
        if (interactive && historical && lastDispatch !== null) {
          const delay = Math.max(
            0,
            DISCOVERY_LIMITS.dispatchIntervalMs -
              (clock().getTime() - lastDispatch),
          );
          // Short owned waits keep cancellation responsive without detached work.
          for (
            let remaining = delay;
            remaining > 0;
            remaining -= Math.min(remaining, 100)
          ) {
            await wait!(Math.min(remaining, 100));
            checkStop();
          }
        }
        checkStop(true);
        lastDispatch = clock().getTime();
        operations += 1;
        batchOperations += 1;
      },
    };
    const rawClient = createReader(control);
    const refreshSources = {
      profile: !freshness || freshness.profileDay !== healthToday,
      ftp: !freshness || freshness.ftpDay !== healthToday,
    };
    const attempted = (source: "profileDay" | "ftpDay") => {
      if (!freshness) return;
      // Persist before dispatch: even failure/cancellation consumes today's
      // attempt, without pretending that it refreshed any normalized facts.
      freshness[source] = localDate(clock());
      store.saveCheckpoints([
        [FRESHNESS_CHECKPOINT, JSON.stringify(freshness)],
      ]);
    };
    // Common profile/FTP data is immutable for this explicit operation, not a
    // global cache. In particular a FIT supplement must not refetch them.
    let profile: ReturnType<typeof rawClient.profile> | undefined;
    let ftp: ReturnType<typeof rawClient.cyclingFtp> | undefined;
    const client =
      interactive || freshness
        ? {
            ...rawClient,
            profile: () =>
              (profile ??= (async () => {
                attempted("profileDay");
                return rawClient.profile();
              })()),
            cyclingFtp: () =>
              (ftp ??= (async () => {
                attempted("ftpDay");
                return rawClient.cyclingFtp();
              })()),
          }
        : rawClient;
    let closed = false;
    const close = () => {
      if (!closed) {
        closed = true;
        client.close();
      }
    };
    let activitiesImported = 0;
    let healthDaysImported = 0;
    let detailsProcessed = 0;
    let detailsAttempted = 0;
    let detailsFailed = 0;
    let detailsRemaining = store.listActivityIdsNeedingDetail().length;
    let stopReason: SyncStopReason | null = null;
    let effortDetailsProcessed = 0;
    let athleteBaseline = store.getGarminAthleteBaseline();
    let bodyMetrics = store.getGarminBodyMetrics();
    let outcome: typeof state.outcome = "settled";
    let failure: string | undefined;
    let operation = "Start Garmin Sync reader";
    const save = () => {
      state.operations = operations;
      state.updatedAt = clock().toISOString();
      const entries: [string, string][] = [];
      if (freshness)
        entries.push([FRESHNESS_CHECKPOINT, JSON.stringify(freshness)]);
      entries.push([
        SYNC_CHECKPOINT,
        JSON.stringify({
          version: 1,
          intent:
            options.intent === "discover"
              ? "history"
              : (options.intent ?? "legacy"),
          outcome: state.outcome,
          updatedAt: state.updatedAt,
          stopReason,
          detailsAttempted,
          detailsProcessed,
          detailsFailed,
          detailsRemaining,
          activitiesProcessed: activitiesImported,
          healthDaysRefreshed: healthDaysImported,
        } satisfies SyncOperation),
      ]);
      if (!historical)
        entries.push([
          LATEST_CHECKPOINT,
          JSON.stringify({
            version: 1,
            outcome: state.outcome,
            updatedAt: state.updatedAt,
            activitiesProcessed: activitiesImported,
            healthDaysRefreshed: healthDaysImported,
          }),
        ]);
      else {
        entries.push([HISTORY_CHECKPOINT, JSON.stringify(state)]);
        if (discovery?.operation) {
          discovery.operation.attempts = operations;
          discovery.operation.updatedAt = state.updatedAt;
          entries.push([DISCOVERY_CHECKPOINT, JSON.stringify(discovery)]);
        }
      }
      // One transaction: a history/discovery pair (including an explicit
      // scope transition) is never observable half-written.
      store.saveCheckpoints(entries);
    };
    const progress = (
      stage: Parameters<ProgressReporter>[0]["stage"],
      message: string,
      date?: string,
    ) =>
      onProgress({
        stage,
        message,
        date,
        activitiesImported,
        healthDaysImported,
        detailsAttempted,
        detailsProcessed,
        detailsFailed,
        detailsRemaining,
        stopReason,
      });
    const handledHealth = new Set<string>();
    async function health(date: string, historical = false) {
      if (handledHealth.has(date)) return;
      checkStop();
      handledHealth.add(date);
      progress(
        "health",
        `Checking daily health ${date}; remote history boundary remains unknown.`,
        date,
      );
      try {
        // A reader with coverage evidence selects coverage finality; otherwise the
        // MCP primary-upload path is unchanged.
        const read = freshness && client.dailyHealthEvidence;
        const evidence = read ? await read(date) : null;
        const day = evidence ? evidence.day : await client.dailyHealth(date);
        checkStop();
        healthDaysImported += store.upsertDailyHealth([day]);
        if (evidence?.extras) store.upsertDailyExtras?.([evidence.extras]);
        // Durable normalized data first; a crash before metadata safely replays.
        if (freshness)
          freshness.days[date] = evidence
            ? coveredHealth(
                date,
                dayCoverage(date, evidence.coverage, clock()),
                healthToday,
                clock(),
              )
            : downloadedHealth(date, upload, clock());
        if (historical) checked(state.health, date, healthHasMetrics(day));
        if (
          healthHasMetrics(day) &&
          (!state.health.oldestImported || date < state.health.oldestImported)
        )
          state.health.oldestImported = date;
        state.unresolvedHealth = state.unresolvedHealth.filter(
          (value) => value !== date,
        );
        save();
      } catch (error) {
        if (error instanceof SyncPause || error instanceof BatchEnd) {
          handledHealth.delete(date);
          throw error;
        }
        if (!state.unresolvedHealth.includes(date))
          state.unresolvedHealth.push(date);
        state.failureClass = historyFailureClass(error);
        const source =
          error instanceof UnrecognizedHealthReply ? `, ${error.source}` : "";
        failure = `${reportFailure("Read or store Garmin health", error)} (${state.failureClass}${source}); unresolved dates are retained for bounded retry.`;
        save();
        // Authentication/rate limiting is not a source-empty result or a reason
        // to amplify requests. Other failures remain explicit unresolved work.
        if (
          state.failureClass === "auth" ||
          state.failureClass === "rate-limit" ||
          interactive
        )
          throw error;
      }
    }
    running = true;
    cancelRequested = false;
    try {
      state.outcome = "running";
      delete state.failureClass;
      try {
        save();
        progress(
          "starting",
          "Starting one bounded, explicit read-only Garmin sync…",
        );
        await client.start();
        operation = historical
          ? "Import Garmin history"
          : "Refresh latest Garmin data";
        // First coverage-based run over MCP-era state: persist the transition
        // before any read, so an interruption replays the same idempotent result.
        if (freshness && client.dailyHealthEvidence) {
          const next = transitionToCoverage(freshness, healthToday, clock());
          if (next !== freshness) {
            freshness = next;
            store.saveCheckpoints([
              [FRESHNESS_CHECKPOINT, JSON.stringify(freshness)],
            ]);
          }
        }
        if (freshness && !client.dailyHealthEvidence) {
          upload = (await client.primaryUpload?.()) ?? upload;
          checkStop();
          if (upload.kind === "unknown")
            progress(
              "health",
              `Primary upload evidence unavailable (${upload.reason}); daily health remains mutable.`,
            );
          else if (upload.via === "last-used")
            progress(
              "health",
              "Primary upload evidence came from the matching last-used device record (whole-second UTC).",
            );
        }
        // Planning is a no-I/O hint so a range-backed reader can batch reads.
        if (freshness)
          client.planDailyHealth?.(
            latestHealthDates(
              freshness,
              store.listStoredDailyHealthDates(),
              healthToday,
              limit,
            ),
          );
        // Latest health has its own local calendar; activity/history UTC ranges
        // and their existing recent-first ordering remain unchanged.
        for (const date of historical
          ? [today, shiftDate(today, -1)].filter((date) => date >= recentStart)
          : [healthToday].filter((date) => !limit || date >= limit))
          await health(date);
        const recentActivities = await client.activityPage(
          recentStart,
          today,
          0,
        );
        checkStop();
        activitiesImported += store.upsertActivities(
          recentActivities.activities,
        );
        if (recentActivities.extras)
          store.upsertActivityListExtras?.(recentActivities.extras);
        progress(
          "body_metrics",
          "Refreshing recent Garmin body metrics from read-only tools…",
        );
        bodyMetrics = await baseline.fetchAndStoreBodyMetrics(
          client,
          recentStart,
          today,
          false,
          refreshSources.profile,
        );
        progress(
          "body_metrics",
          `Body metrics ${bodyMetrics.availability}; weigh-ins ${bodyMetrics.weighInAvailability ?? "not attempted"}.`,
        );
        const trailing = freshness
          ? latestHealthDates(
              freshness,
              store.listStoredDailyHealthDates(),
              healthToday,
              limit,
            )
          : store
              .listDailyHealthTrailingCandidateDates({
                startDate: recentStart,
                endDate: today,
              })
              .sort()
              .reverse()
              .slice(0, 14);
        for (const date of trailing) await health(date);
        // Selected limit, or the start automatic discovery found.
        const floor = () =>
          limit ?? (discovery ? automaticFloor(state, discovery) : null);
        // Runs before family batches so an empty year stops every family.
        async function hintBatch() {
          if (!discovery?.operation) return;
          discovery.operation.phase = "discovery";
          const end = discovery.nextHintEnd;
          if (
            client.weeklySteps &&
            !discovery.noDataBefore &&
            // Automatic scope probes one year per batch until it finds the
            // start; a selected limit keeps the queue-first behavior.
            (limit === null || !discovery.positiveDates.length) &&
            historyDateAllowed(end, limit) &&
            end >= "0002-01-01"
          ) {
            const hint = await client.weeklySteps(end, 52, limit);
            checkStop();
            const previous = discovery.hint;
            discovery.hint = {
              source: client.hintSource ?? "get_weekly_steps",
              startDate: hint.startDate,
              endDate: hint.endDate,
              weeksWithData: hint.weeksWithData,
              checkedAt: clock().toISOString(),
            };
            // Queued candidates are prioritization only; keep the current
            // queue and let the daily cursor cover later probed weeks.
            if (!discovery.positiveDates.length)
              discovery.positiveDates = hint.positiveDates.filter((date) =>
                historyDateAllowed(date, limit),
              );
            discovery.nextHintEnd = shiftDate(hint.startDate, -1);
            // A whole empty year under automatic scope ends discovery here
            // instead of crawling empty days one at a time.
            if (limit === null && hint.positiveDates.length)
              discovery.oldestPositive = [
                ...hint.positiveDates,
                ...(discovery.oldestPositive ? [discovery.oldestPositive] : []),
              ].sort()[0];
            if (limit === null && hint.weeksWithData === 0) {
              // Stop at the oldest week with data; otherwise at the newest
              // edge of the contiguous empty range (earlier empty hint).
              const emptyFrom =
                previous?.weeksWithData === 0 &&
                previous.startDate === shiftDate(hint.endDate, 1)
                  ? shiftDate(previous.endDate, 1)
                  : shiftDate(hint.endDate, 1);
              discovery.noDataBefore = discovery.oldestPositive ?? emptyFrom;
              discovery.noDataBefore =
                automaticFloor(state, discovery) ?? discovery.noDataBefore;
              discovery.nextHintEnd = null;
            }
            save();
          }
        }
        async function healthBatch() {
          if (discovery?.operation) {
            discovery.operation.phase = "discovery";
            discovery.operation.phase = "backfill";
            for (const date of discovery.positiveDates.slice(0, 2)) {
              if (
                !handledHealth.has(date) &&
                store
                  .listDailyHealthMissingGapDates({
                    startDate: date,
                    endDate: date,
                  })
                  .includes(date)
              )
                await health(date, true);
              discovery.positiveDates = discovery.positiveDates.filter(
                (value) => value !== date,
              );
              save();
            }
          }
          // A range-capable reader batches up to one 31-day sleep range per
          // family batch; the per-day reader keeps its established quantum of 6.
          const healthQuantum = client.planDailyHealth ? 31 : 6;
          if (client.planDailyHealth && state.health.nextDate) {
            const upcoming: string[] = [];
            for (let back = 0; back < healthQuantum; back += 1) {
              const candidate = shiftDate(state.health.nextDate, -back);
              if (historyDateAllowed(candidate, floor()))
                upcoming.push(candidate);
            }
            client.planDailyHealth(upcoming);
          }
          for (
            let index = 0;
            index < healthQuantum &&
            historyDateAllowed(state.health.nextDate, floor()) &&
            state.unresolvedHealth.length < 32;
            index += 1
          ) {
            const date = state.health.nextDate;
            const oneDay = { startDate: date, endDate: date };
            const needsRead =
              state.unresolvedHealth.includes(date) ||
              store.listDailyHealthMissingGapDates(oneDay).includes(date) ||
              store
                .listDailyHealthRepairCandidateDates(oneDay)
                .includes(date) ||
              store
                .listDailyHealthIntensityRepairCandidateDates(oneDay)
                .includes(date);
            // Reconcile existing normalized/evidenced dates without treating the old
            // forward cursor as a reverse cursor or a remote lower-bound proof.
            if (needsRead) await health(date, true);
            // This is an exploration position, NOT a successful coverage boundary.
            // A failed date is separately durable and remains unresolved.
            state.health.nextDate =
              date === "0001-01-01" ? null : shiftDate(date, -1);
            save();
          }
        }
        async function activityBatch() {
          if (historyDateAllowed(state.activities.nextDate, floor())) {
            const end = state.activities.windowEnd;
            // A frozen window keeps its original lower bound while paging.
            const start =
              state.activities.windowStart ?? historyWindowStart(end, floor());
            for (let count = 0; count < 2; count += 1) {
              checkStop();
              progress(
                "activities",
                `Checking a frozen activity history window, page ${state.activities.page}.`,
              );
              const refreshHead =
                count === 0 &&
                state.activities.page > 0 &&
                !refreshedWindows.has(end);
              refreshedWindows.add(end);
              const page = await client.activityPage(
                start,
                end,
                refreshHead ? 0 : state.activities.page,
              );
              checkStop();
              activitiesImported += store.upsertActivities(page.activities);
              if (page.extras) store.upsertActivityListExtras?.(page.extras);
              for (const activity of page.activities) {
                const date = isoDate(activity.startedAt);
                if (
                  !state.activities.oldestImported ||
                  date < state.activities.oldestImported
                )
                  state.activities.oldestImported = date;
                if (
                  !state.activities.windowOldestImported ||
                  date < state.activities.windowOldestImported
                )
                  state.activities.windowOldestImported = date;
              }
              if (refreshHead && page.hasMore) {
                save();
                continue;
              }
              if (page.hasMore) {
                const next = page.nextPage ?? state.activities.page + 1;
                if (
                  !Number.isSafeInteger(next) ||
                  next <= state.activities.page
                )
                  throw new Error(
                    "Garmin activity paging protocol failed; cursor preserved.",
                  );
                state.activities.page = next;
              } else {
                checked(
                  state.activities,
                  start,
                  Boolean(state.activities.windowOldestImported),
                  state.activities.windowOldestImported ?? start,
                );
                state.activities.windowOldestImported = null;
                state.activities.nextDate =
                  start === "0001-01-01" ? null : shiftDate(start, -1);
                state.activities.windowEnd = state.activities.nextDate ?? start;
                state.activities.page = 0;
                if (state.activities.windowStart !== undefined) {
                  delete state.activities.windowStart;
                  state.version = 1;
                }
              }
              save();
              await drainDetails();
              if (!page.hasMore) break;
            }
          }
        }
        async function bodyBatch() {
          if (historyDateAllowed(state.body.nextDate, floor())) {
            const end = state.body.nextDate;
            const start = historyWindowStart(end, floor());
            const olderBody = await baseline.fetchAndStoreBodyMetrics(
              client,
              start,
              end,
              true,
            );
            bodyMetrics = olderBody;
            checked(
              state.body,
              start,
              Boolean(olderBody.fetchedHistory?.count),
              olderBody.fetchedHistory?.oldest ?? start,
            );
            state.body.nextDate =
              start === "0001-01-01" ? null : shiftDate(start, -1);
            save();
          }
        }
        async function repairBatch() {
          const repairs = repairCandidates(
            state,
            today,
            options.intent ? recentStart : shiftDate(today, 1),
            handledHealth,
          ).slice(0, 2);
          client.planDailyHealth?.(repairs);
          for (const date of repairs) {
            await health(date, date < recentStart);
            state.repairAfter = date;
            save();
          }
        }
        async function historyBatch() {
          await hintBatch();
          const families = [healthBatch, activityBatch, bodyBatch, repairBatch];
          const offset = (discovery?.operation?.batches ?? 0) % families.length;
          for (let index = 0; index < families.length; index += 1)
            await families[(index + offset) % families.length]();
        }
        async function drainDetails() {
          // Successful terminal rows leave eligibility. Re-select without offsets
          // so bounded store pages and newly admitted rows cannot be skipped.
          const attempted = new Set<string>();
          for (;;) {
            const ids = store.listActivityIdsNeedingDetail();
            detailsRemaining = ids.length;
            if (!ids.length) break;
            for (const id of ids) {
              checkStop();
              if (attempted.has(id)) {
                stopReason = "no-progress";
                throw new NoHistoryProgress();
              }
              attempted.add(id);
              detailsAttempted += 1;
              progress("detail", "Fetching pending activity details…");
              const result = await details.fetchAndStoreActivityDetail(
                client,
                id,
                { force: false },
              );
              if (result.status === "completed") detailsProcessed += 1;
              else detailsFailed += 1;
              detailsRemaining = store.listActivityIdsNeedingDetail().length;
              save();
              progress("detail", "Activity detail progress saved.");
              // A resolved helper can still represent failed required work.
              checkStop();
              if (result.status === "failed") {
                stopReason = "detail-failure";
                throw new Error(
                  "Required activity detail failed; no automatic retry.",
                );
              }
            }
          }
          save();
        }
        async function supplements() {
          if (discovery?.operation) discovery.operation.phase = "supplements";
          progress(
            "athlete",
            "Refreshing Garmin athlete baselines once for this operation…",
          );
          athleteBaseline = await baseline.fetchAndStoreAthleteBaseline(
            client,
            undefined,
            refreshSources,
          );
          for (const id of store.listActivityIdsNeedingEffortBackfill(1)) {
            checkStop();
            if (await details.fetchAndStoreActivityEffort(client, id))
              effortDetailsProcessed += 1;
          }
          await drainDetails();
          checkStop();
          const newestIds = store
            .listRecentActivities(1)
            .map((activity) => activity.garminId);
          const newest = newestIds[0];
          if (!freshness || (newest && freshness.fitActivity !== newest)) {
            const fit = await client.fitBaseline(newestIds);
            checkStop();
            if (freshness) {
              if (fit && baseline.storeFitBaseline(fit, client.source)) {
                freshness.fitActivity = newest;
                save();
                athleteBaseline = store.getGarminAthleteBaseline();
              }
            } else if (fit)
              athleteBaseline = await baseline.fetchAndStoreAthleteBaseline(
                client,
                fit,
              );
          }
          checkStop();
        }
        const refreshedWindows = new Set<string>();
        if (interactive) await supplements();
        const work = () =>
          nextHistoricalWork(
            state,
            discovery ?? null,
            repairCandidates(state, today, recentStart),
          );
        const signature = () =>
          JSON.stringify([
            state.health.nextDate,
            state.activities.nextDate,
            state.activities.page,
            state.body.nextDate,
            discovery?.nextHintEnd,
            discovery?.positiveDates,
            state.unresolvedHealth,
            repairCandidates(
              { ...state, repairAfter: null },
              today,
              recentStart,
            ),
          ]);
        if (historical)
          do {
            const before = signature();
            try {
              await historyBatch();
            } catch (error) {
              if (!(error instanceof BatchEnd)) throw error;
            }
            if (!interactive) break;
            discovery!.operation!.batches += 1;
            save();
            if (failure)
              throw new Error(
                "Garmin history failed; automatic admission stopped.",
              );
            if (!work()) break;
            const after = signature();
            if (before === after) throw new NoHistoryProgress();
            progress(
              "health",
              `Historical batch ${discovery!.operation!.batches} committed; continuing within the same operation. Total history remains unknown.`,
            );
            batchOperations = 0;
            batchStarted = clock().getTime();
            checkStop();
          } while (interactive);
        if (!interactive) await supplements();
        await drainDetails();
        if (failure) outcome = "failed";
        if (!failure && historical && work()) {
          outcome = "budget-limited";
          stopReason = "required-work-remaining";
          failure =
            "Required historical work remains; continue explicitly within the saved scope.";
        }
      } catch (error) {
        const failureClass = historyFailureClass(error);
        stopReason ??=
          error instanceof SyncPause || error instanceof BatchEnd
            ? control.cancelled()
              ? "cancelled"
              : operations >= operationLimits.operations
                ? "attempt-limit"
                : overallRemaining() <= 0
                  ? "operation-deadline"
                  : "batch-limit"
            : error instanceof NoHistoryProgress
              ? "no-progress"
              : failureClass === "timeout"
                ? "request-timeout"
                : failureClass;
        outcome =
          error instanceof SyncPause
            ? error.reason
            : error instanceof BatchEnd
              ? "budget-limited"
              : "failed";
        if (!(error instanceof SyncPause) && !(error instanceof BatchEnd))
          state.failureClass = historyFailureClass(error);
        if (error instanceof NoHistoryProgress)
          state.recoveryReason = "no-progress";
        failure =
          error instanceof SyncPause || error instanceof BatchEnd
            ? control.cancelled()
              ? "Sync cancelled; committed data retained."
              : operations >= operationLimits.operations
                ? "Cumulative attempt limit reached; Resume explicitly to continue unknown history."
                : overallRemaining() <= 0
                  ? "Operation deadline reached; Resume explicitly to continue unknown history."
                  : "Internal batch deadline reached; committed progress retained. Refresh durable truth before Resume."
            : error instanceof NoHistoryProgress
              ? error.message
              : `${reportFailure(operation, error)} Committed data and unresolved history are retained.`;
      }
      detailsRemaining = store.listActivityIdsNeedingDetail().length;
      if (outcome === "settled" && detailsRemaining > 0) {
        outcome = "failed";
        stopReason = "required-work-remaining";
        failure =
          "Eligible activity details remain; refresh summary before explicit recovery.";
      }
      if (outcome === "failed" && !stopReason) {
        stopReason =
          state.failureClass === "timeout"
            ? "request-timeout"
            : (state.failureClass ?? "connector");
      }
      state.outcome = outcome;
      if (discovery?.operation) {
        discovery.operation.phase = "settled";
        discovery.operation.outcome = outcome;
        discovery.operation.stopReason =
          failure ??
          "Chosen exploration range checked; remote boundary unknown.";
      }
      save();
      store.finishSyncRun(
        syncRunId,
        outcome === "settled" ? "completed" : outcome,
        failure,
      );
      const totals = store.dataCounts();
      const summary = syncSummary(false);
      const remaining = summary.sync.historical.state === "available";
      const result: GarminSyncResult = {
        status: outcome === "settled" ? "completed" : outcome,
        intent: options.intent,
        sync: summary.sync,
        activitiesImported,
        healthDaysImported,
        activitiesProcessed: activitiesImported,
        healthDaysRefreshed: healthDaysImported,
        detailsProcessed,
        detailsAttempted,
        detailsFailed,
        detailsRemaining,
        stopReason,
        effortDetailsProcessed,
        storedActivities: totals.activities,
        storedHealthRows: totals.healthCoverage.totalRows,
        coverageStart: recentStart,
        coverageEnd: today,
        healthCoverage: totals.healthCoverage,
        detailCoverage: totals.detailCoverage,
        athleteBaseline,
        bodyMetrics,
        history: historical ? state : summary.history,
        ...(discovery ? { discovery } : {}),
        continuationAvailable: remaining,
        detail: `${failure ?? (historical ? "Historical invocation settled." : "Latest refresh settled; saved history preserved.")} ${freshness && !client.dailyHealthEvidence && upload.kind === "unknown" ? `Primary upload evidence unavailable (${upload.reason}); health dates remain non-final. ` : ""}${summary.sync.historical.reason} Remote earliest-health boundary is unknown. ${operations}/${operationLimits.operations} ${client.source === "garmin_official" ? "HTTP requests" : "remote-operation attempts (not HTTP requests)"}.`,
      };
      close();
      progress(outcome === "settled" ? "completed" : outcome, result.detail);
      return result;
    } finally {
      try {
        close();
      } finally {
        running = false;
      }
    }
  }
  async function runAutoSync(cancelled: () => boolean = () => false) {
    if (running || cancelled()) return null;
    // Validate even legacy latest bytes; passive summary deliberately tolerates
    // them for display, but automatic work must preserve/refuse unknown state.
    latestSyncState(store.getCheckpoint(LATEST_CHECKPOINT));
    const attempt = dueAutoSync({
      ...syncSummary(),
      attempt: autoSyncAttempt(store.getCheckpoint(AUTO_SYNC_CHECKPOINT)),
      now: clock().getTime(),
    });
    if (!attempt) return null;
    // Commit admission before constructing any reader. Even a preflight throw
    // cannot become a timer/reopen retry of the same successful basis.
    store.saveCheckpoints([[AUTO_SYNC_CHECKPOINT, JSON.stringify(attempt)]]);
    try {
      return await runGarminSync(undefined, {
        intent: "latest",
        interactive: true,
        cancelled,
      });
    } catch (error) {
      reportFailure("Settle automatic Garmin sync", error);
      // Reader construction/close can throw outside normal settlement. Preserve
      // committed progress and expose uncertainty through the existing owner.
      const current = syncOperation(store.getCheckpoint(SYNC_CHECKPOINT));
      if (
        !current ||
        current.outcome === "settled" ||
        current.outcome === "running"
      ) {
        const progress =
          current &&
          Date.parse(current.updatedAt) >= Date.parse(attempt.attemptedAt)
            ? current
            : {
                detailsAttempted: 0,
                detailsProcessed: 0,
                detailsFailed: 0,
                detailsRemaining: store.listActivityIdsNeedingDetail().length,
              };
        store.saveCheckpoints([
          [
            SYNC_CHECKPOINT,
            JSON.stringify({
              ...progress,
              version: 1,
              intent: "latest",
              outcome: "failed",
              updatedAt: clock().toISOString(),
              stopReason: "connector",
            } satisfies SyncOperation),
          ],
        ]);
      }
      throw error;
    }
  }
  return {
    runGarminSync,
    runAutoSync,
    syncSummary,
    isSyncRunning: () => running,
    /** Ask the active operation to stop at its next safe point. */
    requestCancel: () => {
      if (running) cancelRequested = true;
      return running;
    },
    backfillActivityDetail: details.backfillActivityDetail,
    backfillActivityEffortFields: details.backfillActivityEffortFields,
  };
}
