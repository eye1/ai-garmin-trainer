import { acceptFailure } from "../diagnostics/accepted-failure";
import { SUMMARY_DEBOUNCE_MS } from "./summary-policy";
import { noteLocalFailure } from "../diagnostics/local-failure";
import type { createSummaryDensify } from "./summary-densify";

type SummaryLifetime = {
  stopping: boolean;
  densify?: ReturnType<typeof createSummaryDensify>;
  active?: AbortController;
  running: boolean;
  inFlight?: Promise<void>;
  connection?: { generation: number; chatgpt: string | undefined };
  connectionChanged?: boolean;
  wake?: () => void;
};
export function summaryLifetime(): SummaryLifetime {
  const owner = process as typeof process & {
    __trainerSummaryLifetimeV1?: SummaryLifetime;
  };
  return (owner.__trainerSummaryLifetimeV1 ??= {
    stopping: false,
    running: false,
  });
}
function installSummaryWake(wake: () => void): void {
  const lifetime = summaryLifetime();
  if (!lifetime.stopping) lifetime.wake = wake;
}
export function notifySummaryActivity(): void {
  const lifetime = summaryLifetime();
  if (!lifetime.stopping) lifetime.wake?.();
}
export function createSummarySchedule(tick: () => Promise<boolean>) {
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Infinity;
  let running = false;
  let pendingWake = false;
  const schedule = (delay: number) => {
    const next = performance.now() + delay;
    if (stopping || next >= due) return;
    clearTimeout(timer);
    due = next;
    timer = setTimeout(() => {
      run().catch((error: unknown) =>
        noteLocalFailure("Run scheduled memory catch-up", error),
      );
    }, delay);
  };
  const run = async () => {
    if (stopping) return;
    if (running) {
      pendingWake = true;
      return;
    }
    clearTimeout(timer);
    due = Infinity;
    running = true;
    pendingWake = false;
    let backlog = false;
    try {
      backlog = await tick();
    } catch (error) {
      acceptFailure("timer-no-replay", error);
    } finally {
      running = false;
      schedule(backlog || pendingWake ? SUMMARY_DEBOUNCE_MS : 30000);
    }
  };
  installSummaryWake(() => {
    if (running) pendingWake = true;
    else schedule(SUMMARY_DEBOUNCE_MS);
  });
  return {
    run,
    stop() {
      stopping = true;
      clearTimeout(timer);
    },
  };
}

export function stopSummaryLifetime(): void {
  const lifetime = summaryLifetime();
  lifetime.stopping = true;
  lifetime.wake = undefined;
  lifetime.active?.abort();
}
