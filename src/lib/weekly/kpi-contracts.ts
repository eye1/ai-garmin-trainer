type PointsRule =
  | { kind: "proportional" }
  | { kind: "threshold" }
  | { kind: "perUnit"; points: number; cap: number };

export type KpiPointsProjection = {
  tracks: {
    itemId: string;
    trackKey: string | null;
    amount: number | null;
    source: "reviewed" | "automatic" | "unavailable";
    status: "supported" | "provisional" | "pending" | "unavailable";
    reason: string | null;
    asOf: string | null;
    qualificationAsOf?: string | null;
  }[];
  total: number | null;
  available: number | null;
  percentage: number | null;
  provisional: boolean;
  partial: boolean;
  automatic: boolean;
  reason: string | null;
};

export type KpiTrack = {
  key: string;
  kind: "numeric" | "qualifying";
  unit: string;
  meaning: string;
  target: {
    comparator: "at-least" | "at-most" | "equal" | "range";
    value: number | boolean;
    upper?: number;
  } | null;
  availablePoints?: number | null;
  pointsRule?: PointsRule;
  requiresCondition?: string;
};
type KpiItem = {
  id: string;
  conceptId: string;
  label: string;
  definition?: string;
  selection?: string;
  evidenceRequired?: string;
  tracks: KpiTrack[];
  availablePoints?: number | null;
  scoring?: string;
};
export type KpiSetInput = {
  origin: "planned" | "adaptation" | "review-defined";
  provenance?: string;
  items: Omit<KpiItem, "availablePoints">[];
};
export type KpiSet = Omit<KpiSetInput, "items"> & {
  items: KpiItem[];
  id: string;
  savedAt: string;
  planRevision?: string | null;
};
export type KpiEvidence = {
  origin: "garmin" | "user-report" | "model-interpretation" | "recorded-source";
  references: string[];
  qualification?: string;
  limitations?: string;
};
export type KpiAssessmentInput = {
  setId: string;
  asOf: string;
  status: "supported" | "provisional" | "unavailable";
  items: {
    itemId: string;
    actuals: {
      trackKey: string;
      value: number | boolean | null;
      awardedPoints?: number | null;
    }[];
    explanation?: string;
    status: "supported" | "provisional" | "unavailable";
    evidence: KpiEvidence;
  }[];
  extras: {
    label: string;
    points: number;
    explanation: string;
    evidence: KpiEvidence;
  }[];
  totalPoints: number | null;
  explanation?: string;
};
export type KpiAssessment = Omit<KpiAssessmentInput, "items"> & {
  items: (KpiAssessmentInput["items"][number] & {
    awardedPoints?: number | null;
  })[];
  revision: string;
  savedAt: string;
};
export type WeeklyKpis = {
  revision: string;
  timeZone: string;
  originalId: string | null;
  latestId: string | null;
  reviewDefinedId: string | null;
  sets: KpiSet[];
  assessments: KpiAssessment[];
};
export type KpiRead = {
  weekStart: string;
  revision: string | null;
  timeZone: string | null;
  originalId: string | null;
  latestId: string | null;
  reviewDefinedId: string | null;
  complete: boolean;
  latestPlanSetId?: string | null;
  sets: KpiSet[];
  assessments: KpiAssessment[];
  availableSets: { id: string; origin: KpiSet["origin"]; savedAt: string }[];
  narrowToSetIds?: string[];
  measured?: KpiWeekMeasurements | null;
  points?: KpiPointsProjection;
};
export type KpiLookupRecovery = {
  requestedSetId: string;
  canonical: KpiRead;
};
export type KpiChange = {
  weekStart: string;
  commitment?: KpiSetInput;
  assessments?: KpiAssessmentInput[];
};
export type KpiProgress = {
  from: string;
  through: string;
  weeks: { weekStart: string; kpis: KpiRead }[];
  latestPlan: KpiRead | null;
  recipes?: KpiRecipe[];
};

export type KpiRecipe = {
  conceptId: string;
  version: number;
  sql: string;
  tracks: { key: string; signature: string }[];
  savedAt: string;
};
export type KpiRecipeInput = {
  conceptId: string;
  sql: string;
  tracks: string[];
};
export type KpiMeasurementWindow = {
  weekStart: string;
  timeZone: string;
  startMs: number;
  endMs: number;
  asOfMs: number;
};
export type KpiRecipeOutcome =
  | {
      conceptId: string;
      status: "measured" | "incomplete";
      values: Record<string, number | null>;
    }
  | { conceptId: string; status: "failed"; reason: string };
export type KpiMeasurementRun = {
  basis: string;
  outcomes: KpiRecipeOutcome[];
};
export type KpiMeasurementExecution = {
  run(
    recipes: Pick<KpiRecipe, "conceptId" | "sql" | "tracks">[],
    window: KpiMeasurementWindow,
  ): Promise<KpiMeasurementRun>;
  basis(window: KpiMeasurementWindow): string;
  observeInputChanges?(): { changed(): boolean; close(): void };
};
export type KpiConceptMeasurement = {
  success?: {
    recipeVersion: number;
    status: "measured" | "incomplete";
    values: Record<string, number | null>;
    signatures: Record<string, string>;
    measuredAt: string;
    asOf: string;
    basis: string;
  };
  failure?: { recipeVersion: number; reason: string; at: string };
};
export type KpiWeekMeasurements = {
  weekStart: string;
  timeZone: string;
  revision: string;
  concepts: Record<string, KpiConceptMeasurement>;
};
