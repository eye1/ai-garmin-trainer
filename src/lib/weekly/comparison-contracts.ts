import type { ProgressPeriod } from "./calendar";

export type ComparisonRequest = {
  from: string;
  through: string;
  period: ProgressPeriod;
  timeZone: string;
};

export type ComparisonGap = {
  label: string;
  track: string | null;
  reason:
    | "review_only"
    | "qualification"
    | "no_recipe"
    | "no_evidence"
    | "incomplete"
    | "execution_failed";
};

export type ComparisonWeek = {
  weekStart: string;
  timeZoneFallback: boolean;
  total: number | null;
  percentage: number | null;
  status: "complete" | "partial" | "unknown" | "not_computed";
  gaps: ComparisonGap[];
};

export type KpiComparison =
  | {
      status: "compared";
      baseline: {
        weekStart: string;
        setId: string;
        revision: string;
        savedAt: string;
      };
      available: number;
      weeks: ComparisonWeek[];
    }
  | { status: "no_plan" | "no_points" | "superseded" | "busy" | "cancelled" };
