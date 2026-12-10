import { noteLocalFailure } from "../diagnostics/local-failure";
export function autoSyncLifetime(): { stopping: boolean } {
  const owner = process as typeof process & {
    __trainerAutoSyncLifetimeV1?: { stopping: boolean };
  };
  return (owner.__trainerAutoSyncLifetimeV1 ??= { stopping: false });
}

export function createAutoSyncSchedule(
  tick: (signal: AbortSignal) => Promise<void>,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  let stopped = false;
  const run = async () => {
    if (stopped || active) return;
    clearTimeout(timer);
    active = new AbortController();
    try {
      await tick(active.signal);
    } catch (error) {
      noteLocalFailure("Run automatic Garmin sync", error);
    } finally {
      active = undefined;
      if (!stopped)
        timer = setTimeout(() => {
          run().catch((error: unknown) =>
            noteLocalFailure("Schedule automatic Garmin sync", error),
          );
        }, 30_000);
    }
  };
  return {
    run,
    stop() {
      stopped = true;
      autoSyncLifetime().stopping = true;
      clearTimeout(timer);
      active?.abort();
    },
  };
}
