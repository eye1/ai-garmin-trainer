import type { GarminReader } from "../src/lib/garmin/import-ports";
import type { OfficialReaderDeps } from "../src/lib/garmin/official-reader";
import { shiftDate } from "../src/lib/garmin/history-policy";
import { officialDailyHealth } from "../src/lib/garmin/official-normalize";
import type { DayCoverageEvidence } from "../src/lib/garmin/coverage-policy";
import type { GarminReadControl } from "../src/lib/garmin/history-policy";
import type { StepsHint } from "../src/lib/garmin/discovery-policy";
import type { NormalizedActivityHrZoneTime } from "../src/lib/garmin/activity-hr-zone-time";
import type { NormalizedActivityDetail } from "../src/lib/garmin/detail-types";
import type {
  ActivityListExtras,
  DailyExtras,
  FitActivityExtras,
} from "../src/lib/garmin/extra-types";
import type {
  GarminDataSource,
  NormalizedActivity,
  NormalizedDailyHealth,
} from "../src/lib/garmin/types";

export type FakeDailyHealth = {
  day: NormalizedDailyHealth;
  coverage: DayCoverageEvidence;
  extras?: DailyExtras;
};

export type FakeActivityPage = {
  activities: NormalizedActivity[];
  extras?: ActivityListExtras[];
  hasMore: boolean;
  nextPage?: number;
};

export type FakeActivityDetail = {
  recognized: boolean;
  fitFailure?: "invalid-original-file";
  detail: NormalizedActivityDetail;
  fitExtras?: FitActivityExtras;
};

export type FakeCall = { method: string; args: unknown[] };

export type FakeGarminRemote = {
  calls: FakeCall[];
  source?: GarminDataSource;
  hintSource?: "get_weekly_steps" | "official_daily_summaries";
  start?(): Promise<void> | void;
  profile?(): unknown | Promise<unknown>;
  cyclingFtp?(): unknown | Promise<unknown>;
  bodyComposition?(
    startDate: string,
    endDate: string,
  ): unknown | Promise<unknown>;
  weighIns?(startDate: string, endDate: string): unknown | Promise<unknown>;
  activityPage?(
    startDate: string,
    endDate: string,
    page: number,
  ): FakeActivityPage | Promise<FakeActivityPage>;
  activityEffort?(
    garminId: string,
  ): NormalizedActivity | null | Promise<NormalizedActivity | null>;
  fitBaseline?(garminIds: string[]): unknown | Promise<unknown>;
  weeklySteps?(
    endDate: string,
    weeks: number,
    floor?: string | null,
  ): StepsHint | Promise<StepsHint>;
  dailyHealthEvidence?(
    date: string,
  ): FakeDailyHealth | Promise<FakeDailyHealth>;
  dailyHealth?(
    date: string,
  ): NormalizedDailyHealth | Promise<NormalizedDailyHealth>;
  activityDetail?(
    garminId: string,
  ): FakeActivityDetail | Promise<FakeActivityDetail>;
  activityHrZoneTime?(
    garminId: string,
  ):
    | NormalizedActivityHrZoneTime
    | null
    | Promise<NormalizedActivityHrZoneTime | null>;
  planned?: string[];
  dailyAdmissions?: number;
  onRequest?(
    method: string,
    index: number,
    args: unknown[],
  ): void | Promise<void>;
};

export function normalizeDailyHealthRow(
  date: string,
  sources: {
    summary?: Record<string, unknown>;
    sleep?: Record<string, unknown>;
    hrv?: Record<string, unknown>;
    bodyBattery?: unknown;
  },
): NormalizedDailyHealth {
  return officialDailyHealth(date, {
    summaries: new Map(sources.summary ? [[date, sources.summary]] : []),
    sleep: new Map(sources.sleep ? [[date, sources.sleep]] : []),
    hrv: new Map(sources.hrv ? [[date, sources.hrv]] : []),
    bodyBattery: new Map(
      sources.bodyBattery === undefined
        ? []
        : [[date, sources.bodyBattery as Record<string, unknown>]],
    ),
  });
}

export function fullDayCoverage(date: string): DayCoverageEvidence {
  const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
  return {
    kind: "chronology",
    startGmt: `${date}T00:00:00.0`,
    endGmt: `${next}T00:00:00.0`,
    startLocal: `${date}T00:00:00.0`,
    endLocal: `${next}T00:00:00.0`,
    durationMs: 86_400_000,
  };
}

export function emptyDailyHealth(date: string): NormalizedDailyHealth {
  return {
    date,
    sleepMinutes: null,
    sleepScore: null,
    sleepDeepMinutes: null,
    sleepLightMinutes: null,
    sleepRemMinutes: null,
    sleepAwakeMinutes: null,
    sleepNapMinutes: null,
    restingHeartRate: null,
    hrvStatus: null,
    hrvMs: null,
    stressAvg: null,
    steps: null,
    calories: null,
    activeCalories: null,
    restingCalories: null,
    totalCalories: null,
    intensityMinutes: null,
    bodyBatteryAvg: null,
    bodyBatteryMorning: null,
    bodyBatteryEvening: null,
    availability: "missing",
  };
}

export function fakeOfficialReaderModule(
  remote: (deps: OfficialReaderDeps) => FakeGarminRemote,
  control?: GarminReadControl,
) {
  return {
    OFFICIAL_RANGE_LIMITS: {},
    createOfficialReader: (deps: OfficialReaderDeps) =>
      createFakeGarminReader(remote(deps), deps.control ?? control),
  };
}

export function createFakeGarminReader(
  remote: FakeGarminRemote,
  control?: GarminReadControl,
): GarminReader {
  const record = (method: string, args: unknown[]) =>
    remote.calls.push({ method, args });
  const dailyAdmissions = () => remote.dailyAdmissions ?? 3;
  async function admitted<T>(
    method: string,
    args: unknown[],
    action: () => T | Promise<T>,
    admissions = 1,
  ): Promise<T> {
    record(method, args);
    if (!control) return action();
    const { SyncPause } = await import("../src/lib/garmin/history-policy");
    const observeInFlightCancel = async <R>(work: Promise<R>): Promise<R> => {
      let watcher: ReturnType<typeof setInterval> | undefined;
      try {
        const stopped = new Promise<never>((_resolve, reject) => {
          watcher = setInterval(() => {
            if (control.cancelled()) reject(new SyncPause("cancelled"));
          }, 50);
        });
        return await Promise.race([work, stopped]);
      } finally {
        clearInterval(watcher);
      }
    };
    try {
      for (let count = 0; count < admissions; count += 1) {
        await control.admit();
        if (control.cancelled()) throw new SyncPause("cancelled");
        if (control.remainingMs() <= 0) throw new SyncPause("budget-limited");
        const pending = remote.onRequest?.(method, count, args);
        if (pending) await observeInFlightCancel(pending);
      }
      const result = action();
      return result instanceof Promise
        ? await observeInFlightCancel(result)
        : result;
    } catch (error) {
      control.failed?.(error);
      throw error;
    }
  }
  const unset = (method: string): never => {
    throw new Error(`Fake Garmin reader has no ${method} handler.`);
  };
  const reader: GarminReader = {
    source: remote.source ?? "garmin_official",
    hintSource: remote.hintSource ?? "official_daily_summaries",
    planDailyHealth(dates) {
      record("planDailyHealth", [dates]);
      remote.planned = [...new Set(dates)].sort();
    },
    async dailyHealthEvidence(date) {
      return admitted(
        "dailyHealthEvidence",
        [date],
        () =>
          remote.dailyHealthEvidence
            ? remote.dailyHealthEvidence(date)
            : {
                day: emptyDailyHealth(date),
                coverage: { kind: "none", reason: "not-returned" },
              },
        dailyAdmissions(),
      );
    },
    async dailyHealth(date) {
      return admitted(
        "dailyHealth",
        [date],
        () =>
          remote.dailyHealth
            ? remote.dailyHealth(date)
            : emptyDailyHealth(date),
        dailyAdmissions(),
      );
    },
    start: async () => {
      record("start", []);
      await remote.start?.();
    },
    close() {
      record("close", []);
    },
    profile: () =>
      admitted("profile", [], () => (remote.profile ? remote.profile() : {})),
    cyclingFtp: () =>
      admitted("cyclingFtp", [], () =>
        remote.cyclingFtp ? remote.cyclingFtp() : {},
      ),
    bodyComposition: (startDate, endDate) =>
      admitted("bodyComposition", [startDate, endDate], () =>
        remote.bodyComposition
          ? remote.bodyComposition(startDate, endDate)
          : {},
      ),
    weighIns: (startDate, endDate) =>
      admitted("weighIns", [startDate, endDate], () =>
        remote.weighIns ? remote.weighIns(startDate, endDate) : {},
      ),
    activityPage: (startDate, endDate, page) =>
      admitted("activityPage", [startDate, endDate, page], () =>
        remote.activityPage
          ? remote.activityPage(startDate, endDate, page)
          : { activities: [], hasMore: false },
      ),
    activityEffort: (garminId) =>
      admitted("activityEffort", [garminId], () =>
        remote.activityEffort ? remote.activityEffort(garminId) : null,
      ),
    fitBaseline: (garminIds) =>
      admitted("fitBaseline", [garminIds], () =>
        remote.fitBaseline ? remote.fitBaseline(garminIds) : undefined,
      ),
    weeklySteps: (endDate, weeks, floor) =>
      admitted("weeklySteps", [endDate, weeks, floor], () =>
        remote.weeklySteps
          ? remote.weeklySteps(endDate, weeks, floor)
          : {
              startDate: shiftDate(endDate, -(weeks * 7 - 1)),
              endDate,
              positiveDates: [],
              weeksWithData: 0,
            },
      ),
    activityDetail: (garminId) =>
      admitted("activityDetail", [garminId], () =>
        remote.activityDetail
          ? remote.activityDetail(garminId)
          : unset("activityDetail"),
      ),
    activityHrZoneTime: (garminId) =>
      admitted("activityHrZoneTime", [garminId], () =>
        remote.activityHrZoneTime ? remote.activityHrZoneTime(garminId) : null,
      ),
  };
  return reader;
}

const SLOT = "__trainerGarminConnectionV1";
export async function installSyntheticKey(): Promise<void> {
  const slot = (process as unknown as Record<string, { installed?: unknown }>)[
    SLOT
  ];
  if (slot) delete slot.installed;
  const { installGarminConnection } =
    await import("../src/lib/garmin/connection");
  installGarminConnection({ key: "synthetic-policy-key" });
}

export function safeFailure(raw: string): Error {
  if (/429|rate.?limit|too many requests/i.test(raw))
    return new Error(
      "Garmin service rate-limited the request; retry later, not reauthentication.",
    );
  if (/timeout|timed out|connection|network|\b50[0234]\b/i.test(raw))
    return new Error(
      "Garmin connection or service is unavailable; authentication validity is inconclusive.",
    );
  if (/401|403|unauthori|forbidden|auth|token/i.test(raw))
    return new Error(
      "Garmin authentication could not be verified; check the configured store and perform a separate live verification before requesting reauthentication.",
    );
  return new Error(
    "Garmin connector request failed; upstream details are withheld to protect credentials and local paths.",
  );
}

export function archiveDailyHealth(
  archive: OfficialReaderDeps["archive"],
  date: string,
  payloads: { summary?: unknown; sleep?: unknown; bodyBattery?: unknown },
): void {
  for (const [sourceTool, kind, payload] of [
    ["official_daily_summary", "stats", payloads.summary],
    ["official_sleep", "sleep", payloads.sleep],
    ["official_body_battery", "body_battery", payloads.bodyBattery],
  ] as const)
    archive({
      sourceTool,
      subjectType: "daily_health",
      subjectId: `${date}:${kind}`,
      payload: payload ?? null,
    });
}
