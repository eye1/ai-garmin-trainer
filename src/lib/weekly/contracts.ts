import type {
  KpiRecipe,
  KpiWeekMeasurements,
  WeeklyKpis,
} from "./kpi-contracts";

export type WeeklyDocument = {
  title: string;
  contentMarkdown: string;
  revision: string;
  savedAt: string;
};
export type WeeklyRecord = {
  weekStart: string;
  timeZone: string;
  revision: string;
  original: WeeklyDocument | null;
  latest: WeeklyDocument | null;
  review:
    (WeeklyDocument & { asOf: string; planRevision: string | null }) | null;
};
export type WeeklySummary = Omit<
  WeeklyRecord,
  "original" | "latest" | "review"
> & {
  hasPlan: boolean;
  hasReview: boolean;
  reviewAsOf: string | null;
};
export type WeeklyChange = {
  weekStart: string;
  kind: "plan" | "review";
  title: string;
  contentMarkdown: string;
  asOf?: string;
};
export type WeeklyProposal = {
  id: string;
  conversationId: string;
  turnId: string;
  assistantId: string | null;
  createdAt: string;
  timeZone: string;
  changes: WeeklyChange[];
  expected: Record<string, string | null>;
  applied: boolean;
};
export type WeeklyTurn = {
  conversationId: string;
  turnId: string;
  previousAssistantId: string | null;
  timeZone: string;
};
export type WeeklyRead = { weekStart: string; record: WeeklyRecord | null };
export type WeeklyStore = {
  transaction<T>(action: () => T): T;
  read(weekStart: string): WeeklyRecord | null;
  history(before: string, limit: number): WeeklySummary[];
  latestPlanWeek(): string | null;
  save(record: WeeklyRecord): void;
  readKpis(weekStart: string): WeeklyKpis | null;
  saveKpis(weekStart: string, state: WeeklyKpis): void;
  /** Refuses a changed kind or unit; a changed meaning keeps the identity. */
  registerTrack(concept: string, key: string, signature: string): void;
  /** Latest version per concept; older versions stay stored unchanged. */
  currentRecipes(): KpiRecipe[];
  /** Every immutable version, newest first within each concept. */
  recipeVersions(): KpiRecipe[];
  saveRecipe(recipe: KpiRecipe): void;
  readMeasurements(weekStart: string): KpiWeekMeasurements | null;
  saveMeasurements(state: KpiWeekMeasurements): void;
  proposal(id: string): WeeklyProposal | null;
  pending(conversationId: string): WeeklyProposal | null;
  saveProposal(proposal: WeeklyProposal): void;
  invalidate(conversationId: string): void;
  messageExists(id: string, conversationId: string): boolean;
  isCurrentTurn(turn: WeeklyTurn): boolean;
};
