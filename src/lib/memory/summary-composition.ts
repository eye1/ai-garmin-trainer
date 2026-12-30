import { randomUUID } from "node:crypto";
import {
  summaryRebuildInventory,
  summaryRebuildStatus,
  summaryRebuildActive,
  startSummaryRebuild,
  cancelSummaryRebuild,
  reconcileSummaryRebuild,
} from "../db/summary-rebuild";
import { getOptionalEnv, liveConfigurationStatus } from "../env";
import {
  summaryStorage,
  summaryDensifyStorage,
  summaryDensifyAvailable,
} from "../db/summary-storage";
import { createSummaryDensify } from "./summary-densify";
import { createSummaryEngine } from "./summary-application";
import { createSummaryGeneration } from "./summary-provider";
import { recordProviderFailure } from "../diagnostics/failure-log";
import {
  summaryCap,
  SUMMARY_DEADLINE_MS,
  SUMMARY_CATCHUP_MS,
  SUMMARY_DEBOUNCE_MS,
} from "./summary-policy";
import { notifySummaryActivity, summaryLifetime } from "./summary-lifetime";
import { conversationSummaryStatus } from "../db/conversation-summary-pin";
import {
  assertSummaryRefreshIdle,
  refreshConversationSummary,
} from "../db/conversation-history";
import {
  summaryConfiguration,
  densifyModels,
  routineSummaryConnection,
  summaryConnectionCurrent,
  summaryEntryLabel,
} from "./summary-configuration";
import { parseSummaryOverride } from "../model-settings/summary-selection";
import type {
  SummaryCommand,
  SummaryRebuildSelection,
} from "./summary-controls";

export function readCrossChatSummary(content = false, conversationId?: string) {
  const status = summaryStorage.status(Date.now());
  const selectedChat = conversationId
    ? conversationSummaryStatus(conversationId)
    : null;
  const usedByChat = selectedChat?.usedByChat ?? false;
  return content
    ? {
        ...status,
        usedByChat,
        expected: summaryStorage.version(),
        stored: summaryStorage.inspect(),
        preferences: summaryStorage.preferences(),
        densify: {
          available: densifyAvailable(),
          sourceAvailable: densifySourceAvailable(),
          models: densifyModels(),
          review: summaryLifetime().densify?.inspect() ?? null,
        },
        rebuild: readRebuildInspection(),
        selectedChat,
      }
    : {
        ...status,
        expected: summaryStorage.version(),
      };
}
export function summaryRebuildPending(): boolean {
  const live = liveConfigurationStatus();
  return (
    summaryRebuildStatus(`${live.boot ?? ""}:${live.generation}`)?.state ===
    "active"
  );
}
function readRebuildInspection(selection?: SummaryRebuildSelection) {
  const env = getOptionalEnv();
  const live = liveConfigurationStatus();
  const inventory = summaryRebuildInventory(
    `${live.boot ?? ""}:${live.generation}`,
    selection,
  );
  const boot = live.boot;
  let configured;
  try {
    configured = Boolean(summaryConfiguration(env));
  } catch {
    configured = false;
  }
  const capability = configured && Boolean(boot);
  return {
    ...inventory.preflight,
    snapshot: inventory.snapshot,
    ready: inventory.preflight.ready && capability,
    capability: capability
      ? "configured-not-probed"
      : "native-key-or-lifetime-unavailable",
    operation: summaryRebuildStatus(`${boot ?? ""}:${live.generation}`),
  };
}
export async function catchUpCrossChatSummary(): Promise<void> {
  const lifetime = summaryLifetime();
  const identity = liveConfigurationStatus().boot;
  if (!identity || lifetime.stopping) return;
  const end = performance.now() + SUMMARY_CATCHUP_MS;
  const authority = summaryStorage.version();
  for (let jobs = 0; jobs < 4 && performance.now() < end; jobs++) {
    if (lifetime.stopping) return;
    const status = summaryStorage.status(Date.now());
    if (
      !status.enabled ||
      !status.pending ||
      (status.reason &&
        !["summary_correction_pending", "summary_invalidated"].includes(
          status.reason,
        ))
    )
      return;
    const current = summaryStorage.version();
    if (
      current.privacy !== authority.privacy ||
      current.control !== authority.control ||
      current.manual !== authority.manual
    )
      return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const completed = await Promise.race([
      (lifetime.inFlight ?? tickCrossChatSummary(identity)).then(
        () => true,
        () => false,
      ),
      new Promise<false>((resolve) => {
        timer = setTimeout(
          () => resolve(false),
          Math.max(0, end - performance.now()),
        );
      }),
    ]);
    clearTimeout(timer);
    if (!completed) return;
    const after = summaryStorage.status(Date.now());
    if (
      !after.enabled ||
      (after.reason &&
        !["summary_correction_pending", "summary_invalidated"].includes(
          after.reason,
        )) ||
      !after.pending
    )
      return;
    const remaining = end - performance.now();
    if (remaining < SUMMARY_DEBOUNCE_MS) return;
    await new Promise<void>((resolve) =>
      setTimeout(resolve, SUMMARY_DEBOUNCE_MS),
    );
  }
}

async function prepareSummaryAdoption(
  command: SummaryCommand,
): Promise<SummaryCommand> {
  if (command.action !== "refresh") return command;
  assertSummaryRefreshIdle(command.conversationId);
  if (
    JSON.stringify(summaryStorage.version()) !==
    JSON.stringify(command.expected)
  )
    throw new Error("summary_stale_action");
  await catchUpCrossChatSummary();
  const expected = summaryStorage.version();
  if (
    expected.privacy !== command.expected.privacy ||
    expected.control !== command.expected.control ||
    expected.manual !== command.expected.manual
  )
    throw new Error("summary_stale_action");
  return { ...command, expected };
}

function densifySourceAvailable(): boolean {
  return (
    !summaryLifetime().stopping &&
    !summaryLifetime().running &&
    Boolean(liveConfigurationStatus().boot) &&
    summaryDensifyAvailable()
  );
}
function densifyAvailable(): boolean {
  if (!densifySourceAvailable()) return false;
  try {
    return Boolean(summaryConfiguration(getOptionalEnv()));
  } catch {
    return false;
  }
}
function densifyOwner() {
  const lifetime = summaryLifetime();
  return (lifetime.densify ??= createSummaryDensify({
    storage: summaryDensifyStorage,
    now: Date.now,
    begin(model) {
      if (
        !densifySourceAvailable() ||
        (model !== undefined && !parseSummaryOverride(model))
      )
        throw new Error("summary_densify_unavailable");
      const env = { ...getOptionalEnv() };
      const captured = { ...env, SUMMARY_MODEL: model ?? env.SUMMARY_MODEL };
      const selected = summaryConfiguration(captured);
      if (!selected) throw new Error("summary_densify_unavailable");
      const live = liveConfigurationStatus();
      summaryStorage.configure(
        env.SUMMARY_ENABLED === "true",
        env.SUMMARY_MODEL === "unselected" ? "" : env.SUMMARY_MODEL,
        summaryCap(Number(env.SUMMARY_CHAR_LIMIT)),
      );
      const abort = new AbortController();
      const current = () =>
        !lifetime.stopping &&
        !abort.signal.aborted &&
        liveConfigurationStatus().boot === live.boot &&
        liveConfigurationStatus().generation === live.generation &&
        summaryConnectionCurrent(captured);
      const generation = createSummaryGeneration(
        captured,
        fetch,
        current,
        "densify",
        Number(env.SUMMARY_CHAR_LIMIT),
      );
      lifetime.running = true;
      lifetime.active = abort;
      return {
        generation,
        recordFailure: (failure) =>
          recordProviderFailure({
            purpose: "summary",
            failure,
            provider: selected.entry.provider,
            modelId: selected.entry.modelId,
            attempt: 1,
            outcome: "parked",
          }),
        model: captured.SUMMARY_MODEL,
        modelLabel: summaryEntryLabel(selected.entry, captured),
        current,
        signal: abort.signal,
        finish() {
          if (lifetime.active === abort) lifetime.active = undefined;
          lifetime.running = false;
        },
      };
    },
  }));
}
export async function executeSummaryCommand(command: SummaryCommand) {
  if (command.action === "densify-request") {
    return {
      densify: await densifyOwner().request(
        command.id,
        command.expected,
        command.model,
      ),
    };
  }
  if (
    command.action === "densify-accept" ||
    command.action === "densify-discard" ||
    command.action === "densify-cancel"
  ) {
    return { densify: densifyOwner().act(command.action, command.id) };
  }
  return applySummaryCommand(await prepareSummaryAdoption(command));
}
function applySummaryCommand(command: SummaryCommand) {
  if (
    JSON.stringify(summaryStorage.version()) !==
    JSON.stringify(command.expected)
  )
    throw new Error("summary_stale_action");
  if (command.action === "rebuild-review") {
    return readRebuildInspection(command.selection);
  } else if (command.action === "refresh") {
    refreshConversationSummary(
      command.conversationId,
      command.expected,
      command.segmentRevision,
    );
  } else if (command.action === "edit-summary") {
    summaryStorage.editSummary(command.expected, command.text, Date.now());
  } else if (command.action === "edit") {
    summaryStorage.edit(command.expected, command.id, command.text, Date.now());
  } else if (command.action === "forget") {
    summaryStorage.forget(command.expected, command.id, Date.now());
  } else if (command.action === "rebuild-start") {
    const inspection = readRebuildInspection(command.selection);
    if (!inspection.ready) throw new Error("summary_rebuild_not_ready");
    startSummaryRebuild(
      command.id,
      command.snapshot,
      `${liveConfigurationStatus().boot!}:${liveConfigurationStatus().generation}`,
      Date.now(),
      command.selection,
    );
    notifySummaryActivity();
  } else if (command.action === "rebuild-cancel") {
    if (cancelSummaryRebuild(command.id)) summaryLifetime().active?.abort();
  } else if (
    command.action === "clear" ||
    command.action === "disable" ||
    command.action === "enable" ||
    command.action === "retry"
  )
    changeCrossChatSummary(command.action);
  else throw new Error("summary_unsupported_control");
}
function changeCrossChatSummary(
  action: "clear" | "disable" | "enable" | "retry",
) {
  if (action !== "retry") summaryLifetime().active?.abort();
  summaryStorage.control(action, Date.now());
  if (action === "enable" || action === "retry") notifySummaryActivity();
  return readCrossChatSummary();
}
export async function tickCrossChatSummary(identity: string): Promise<void> {
  const live = liveConfigurationStatus();
  if (live.boot !== identity) throw new Error("summary_tick_denied");
  const lifetime = summaryLifetime();
  if (lifetime.stopping) return;
  if (lifetime.running) return;
  const env = getOptionalEnv();
  const connection = routineSummaryConnection(env);
  if (lifetime.connection && lifetime.connection.identity !== connection)
    lifetime.connectionChanged = true;
  lifetime.connection = { identity: connection };
  summaryStorage.configure(
    env.SUMMARY_ENABLED === "true",
    env.SUMMARY_MODEL === "unselected" ? "" : env.SUMMARY_MODEL,
    summaryCap(Number(env.SUMMARY_CHAR_LIMIT)),
  );
  reconcileSummaryRebuild(`${identity}:${live.generation}`, Date.now());
  const rebuilding = summaryRebuildActive();
  const authority = summaryStorage.version();
  lifetime.running = true;
  const abort = new AbortController();
  lifetime.active = abort;
  const deadline = setTimeout(() => abort.abort(), SUMMARY_DEADLINE_MS);
  const current = () =>
    !lifetime.stopping &&
    !abort.signal.aborted &&
    (rebuilding
      ? liveConfigurationStatus().generation === live.generation &&
        summaryConnectionCurrent(env)
      : routineSummaryConnection(getOptionalEnv()) === connection);
  const generationCurrent = () => {
    if (!current()) return false;
    const latest = summaryStorage.version();
    return (
      latest.privacy === authority.privacy &&
      latest.control === authority.control &&
      latest.manual === authority.manual
    );
  };
  let generation = null;
  let route: { provider: string; modelId: string } | undefined;
  try {
    const selected = summaryConfiguration(env);
    if (selected) route = selected.entry;
    if (selected)
      generation = createSummaryGeneration(
        env,
        fetch,
        generationCurrent,
        rebuilding ? "rebuild" : "summary",
        Number(env.SUMMARY_CHAR_LIMIT),
      );
  } catch {
    generation = null;
  }
  const engine = createSummaryEngine({
    storage: summaryStorage,
    generation,
    identity: randomUUID,
    now: Date.now,
    current: generationCurrent,
    jitter: () => Math.floor(Math.random() * 15001),
    connectionChanged: lifetime.connectionChanged,
    recordFailure: ({ failure, attempt, outcome }) =>
      recordProviderFailure({
        purpose: "summary",
        failure,
        provider: route?.provider ?? "unknown",
        modelId: route?.modelId ?? "",
        attempt,
        outcome,
      }),
    holdLease(job) {
      lifetime.connectionChanged = false;
      const heartbeat = setInterval(() => {
        if (
          !current() ||
          !summaryConnectionCurrent(env) ||
          !summaryStorage.heartbeat(job, Date.now())
        )
          abort.abort();
      }, 5000);
      return () => clearInterval(heartbeat);
    },
  });
  try {
    lifetime.inFlight = engine.tick(abort.signal);
    await lifetime.inFlight;
  } finally {
    clearTimeout(deadline);
    lifetime.active = undefined;
    lifetime.inFlight = undefined;
    lifetime.running = false;
  }
}
