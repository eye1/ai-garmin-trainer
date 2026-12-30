import type { SummaryPin } from "@/lib/chat/summary-pin";
import { safeFailureDiagnostic } from "@/lib/diagnostics/provider-failure";
import { SUMMARY_RETRY_CAUSES } from "@/lib/memory/summary-retry-cause";
import type {
  DensifyModels,
  SummaryRebuildInspection,
} from "@/lib/memory/summary-controls";
import { parseRebuildSelection } from "@/lib/memory/summary-controls";
import type {
  ManualPreference,
  SummaryStatus,
  SummaryValue,
  SummaryVersion,
} from "@/lib/memory/summary-policy";
import type { DensifyReview } from "@/lib/memory/summary-densify";

export type SummaryInspection = Omit<SummaryStatus, "usedByChat"> & {
  usedByChat: boolean;
  expected: SummaryVersion;
  stored: SummaryValue;
  preferences: ManualPreference[];
  rebuild?: SummaryRebuildInspection;
  densify?: {
    available: boolean;
    sourceAvailable?: boolean;
    models?: DensifyModels;
    review: DensifyReview | null;
  };
  selectedChat: {
    conversationId: string;
    segmentRevision: number;
    pin: SummaryPin | null;
    reason: string | null;
  } | null;
};

export function validRebuildInspection(
  r: SummaryRebuildInspection | undefined,
): boolean {
  return (
    !!r &&
    r.version === 1 &&
    typeof r.ready === "boolean" &&
    /^[a-f0-9]{64}$/.test(r.snapshot) &&
    !!parseRebuildSelection(r.selection) &&
    Array.isArray(r.conversations) &&
    r.conversations.every(
      (chat) => typeof chat.id === "string" && typeof chat.title === "string",
    ) &&
    !!r.counts &&
    Object.values(r.counts).every((n) => Number.isSafeInteger(n) && n >= 0) &&
    Number.isFinite(r.estimatedUsd?.low) &&
    r.estimatedUsd.low >= 0 &&
    (r.estimatedUsd.conservativeMaximum === null ||
      (Number.isFinite(r.estimatedUsd.conservativeMaximum) &&
        r.estimatedUsd.conservativeMaximum >= r.estimatedUsd.low)) &&
    typeof r.capability === "string" &&
    !!r.reasons &&
    Object.values(r.reasons).every((n) => Number.isSafeInteger(n) && n >= 0)
  );
}

export function decodeMemoryInspection(body: unknown): SummaryInspection {
  if (body === null || typeof body !== "object")
    throw new TypeError("Unsupported memory inspection");
  const inspection = body as SummaryInspection;
  const result = {
    ...inspection,
    providerFailure: safeFailureDiagnostic(inspection.providerFailure),
  };
  const processing = result.processing;
  if (
    processing &&
    (!["inactive", "running", "parked", "delayed", "eligible"].includes(
      processing.state,
    ) ||
      Object.keys(processing).some(
        (key) =>
          !["state", "retryAt", "retryCadence", "retryCause"].includes(key),
      ) ||
      (processing.retryCause !== undefined &&
        (!processing.retryCadence ||
          !SUMMARY_RETRY_CAUSES.includes(processing.retryCause))) ||
      (processing.retryCadence !== undefined &&
        (!["hourly", "daily"].includes(processing.retryCadence) ||
          !["delayed", "running"].includes(processing.state))) ||
      (processing.state === "delayed"
        ? !Number.isSafeInteger(processing.retryAt) ||
          processing.retryAt! < 0 ||
          processing.retryAt === Number.MAX_SAFE_INTEGER
        : processing.retryAt !== undefined))
  )
    result.processing = undefined;
  if (
    result.version !== 1 ||
    ![
      "disabled",
      "unselected",
      "unavailable",
      "never-produced",
      "fresh",
      "stale",
    ].includes(result.state) ||
    typeof result.enabled !== "boolean" ||
    typeof result.coverageLost !== "boolean" ||
    (result.reason !== null && typeof result.reason !== "string") ||
    !result.expected ||
    !result.stored ||
    result.stored.version !== 2 ||
    typeof result.stored.text !== "string" ||
    !Array.isArray(result.preferences) ||
    result.preferences.some(
      (preference) =>
        typeof preference.id !== "string" ||
        typeof preference.text !== "string",
    ) ||
    (result.rebuild !== undefined && !validRebuildInspection(result.rebuild))
  )
    throw new Error("Unsupported memory inspection");
  return result;
}
