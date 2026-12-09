import type { GarminReader, DetailStore } from "./import-ports";
import type {
  DetailedBackfillResult,
  DetailRefreshOptions,
} from "./import-contracts";
import { normalizeUnsupportedActivityDetail } from "./detail-normalize";
import { classifyDetailError, describeGarminFailure } from "./import-policy";

export function createDetailImports(
  store: DetailStore,
  createReader: () => GarminReader,
  report = describeGarminFailure,
) {
  const {
    upsertActivities,
    upsertActivityHrZoneTime,
    getDetailAvailability,
    recordActivityDetailAttempt,
    upsertActivityDetail,
  } = store;
  function storeFitExtras(
    garminId: string,
    extras: Parameters<NonNullable<DetailStore["upsertFitActivityExtras"]>>[1],
  ) {
    try {
      store.upsertFitActivityExtras(garminId, extras);
    } catch (error) {
      report("Store activity FIT extras", error);
      store.recordExtraCoverage([
        {
          group: "lap_hr_zones",
          subjectType: "activity",
          subjectId: garminId,
          status: "failed",
          reason: "store-failed",
        },
        {
          group: "snow_run_lift_splits",
          subjectType: "activity",
          subjectId: garminId,
          status: "failed",
          reason: "store-failed",
        },
      ]);
    }
  }
  async function fetchAndStoreActivityEffort(
    client: GarminReader,
    garminId: string,
  ): Promise<boolean> {
    try {
      const activity = await client.activityEffort(garminId);
      if (!activity) return false;
      upsertActivities([activity]);
      return true;
    } catch (error) {
      report("Read or store activity effort", error);
      return false;
    }
  }

  async function fetchAndStoreActivityHrZoneTime(
    client: GarminReader,
    garminId: string,
  ): Promise<boolean> {
    try {
      const normalized = await client.activityHrZoneTime(garminId);
      if (!normalized) return false;
      upsertActivityHrZoneTime(normalized);
      return true;
    } catch (error) {
      report("Read or store activity heart-rate zones", error);
      return false;
    }
  }

  async function fetchAndStoreActivityDetail(
    client: GarminReader,
    garminId: string,
    options: DetailRefreshOptions = {},
    readSummary = false,
  ): Promise<DetailedBackfillResult> {
    const previous = getDetailAvailability(garminId);
    recordActivityDetailAttempt({
      garminId,
      force: options.force,
      status: "running",
      retryable: false,
    });
    try {
      const fetched = readSummary
        ? await client.activityDetail(garminId, { readSummary })
        : await client.activityDetail(garminId);
      if (fetched.recognized) {
        const detail = fetched.detail;
        let storedHrZoneTime: boolean;
        if (fetched.trimmedZones !== undefined) {
          if (!fetched.fitExtras)
            throw new Error("Trimmed FIT extras missing.");
          store.replaceTrimmedActivityDetail(
            detail,
            fetched.fitExtras,
            fetched.trimmedZones,
          );
          storedHrZoneTime = fetched.trimmedZones !== null;
        } else {
          upsertActivityDetail(detail);
          if (fetched.fitExtras) storeFitExtras(garminId, fetched.fitExtras);
          storedHrZoneTime = await fetchAndStoreActivityHrZoneTime(
            client,
            garminId,
          );
        }
        const detailStatus =
          detail.status === "not_requested" ? "unsupported" : detail.status;
        recordActivityDetailAttempt({
          garminId,
          force: options.force,
          status: detailStatus === "unsupported" ? "unsupported" : "succeeded",
          detailStatus,
          retryable: false,
          preservedPrevious: false,
        });
        return {
          status: "completed",
          garminId,
          detailStatus,
          recordCount: detail.recordCount,
          lapCount: detail.lapCount,
          preservedPrevious: false,
          retryable: false,
          detail: `Detailed Garmin activity ${garminId} normalized locally from FIT parser. Records: ${detail.recordCount}; laps: ${detail.lapCount}; Garmin activity HR-zone totals ${storedHrZoneTime ? "stored" : "unavailable or preserved"}. Redacted raw connector payload was retained locally for generated analysis.`,
        };
      }
      const unsupported = fetched.detail;
      upsertActivityDetail(unsupported);
      store.recordExtraCoverage([
        {
          group: "lap_hr_zones",
          subjectType: "activity",
          subjectId: garminId,
          status: "unavailable",
          reason: "no-original-file",
        },
        {
          group: "snow_run_lift_splits",
          subjectType: "activity",
          subjectId: garminId,
          status: fetched.fitFailure ? "failed" : "unavailable",
          reason: fetched.fitFailure ?? "no-original-file",
        },
      ]);
      recordActivityDetailAttempt({
        garminId,
        force: options.force,
        status: "unsupported",
        detailStatus: "unsupported",
        retryable: false,
        preservedPrevious: false,
      });
      return {
        status: "completed",
        garminId,
        detailStatus: "unsupported",
        recordCount: 0,
        lapCount: 0,
        preservedPrevious: false,
        retryable: false,
        detail: unsupported.unavailableReason ?? "Activity detail unsupported.",
      };
    } catch (error) {
      const classified = classifyDetailError(error, report);
      const preservedPrevious = Boolean(
        previous && ["available", "partial"].includes(previous.status),
      );
      if (!preservedPrevious)
        store.recordExtraCoverage([
          {
            group: "snow_run_lift_splits",
            subjectType: "activity",
            subjectId: garminId,
            status: "failed",
            reason: "read-failed",
          },
        ]);
      if (!classified.retryable && !preservedPrevious) {
        upsertActivityDetail(
          normalizeUnsupportedActivityDetail(garminId, classified.message),
        );
      }
      recordActivityDetailAttempt({
        garminId,
        force: options.force,
        status: "failed",
        detailStatus: "failed",
        retryable: classified.retryable,
        errorClass: classified.errorClass,
        errorMessage: classified.message,
        preservedPrevious,
      });
      return {
        status: "failed",
        garminId,
        detailStatus: "failed",
        recordCount: previous?.recordCount ?? 0,
        lapCount: previous?.lapCount ?? 0,
        preservedPrevious,
        retryable: classified.retryable,
        detail: preservedPrevious
          ? `${classified.message}. Previous usable normalized detail was preserved.`
          : classified.message,
      };
    }
  }

  async function backfillActivityDetail(
    garminId: string,
    options: DetailRefreshOptions = {},
  ): Promise<DetailedBackfillResult> {
    const client = createReader();
    try {
      await client.start();
      return await fetchAndStoreActivityDetail(client, garminId, options, true);
    } finally {
      client.close();
    }
  }
  return {
    fetchAndStoreActivityEffort,
    fetchAndStoreActivityDetail,
    backfillActivityDetail,
  };
}
