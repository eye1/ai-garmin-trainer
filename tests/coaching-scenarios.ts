type CoachingScenarioDomain =
  | "endurance"
  | "strength"
  | "recovery"
  | "general"
  | "hiking"
  | "personalization"
  | "calculation"
  | "policy";

export type CoachingScenario = {
  id: string;
  domain: CoachingScenarioDomain;
  userPrompt: string;
  providedEvidence: string[];
  expectedRoute: "no-tool" | "reference" | "sql" | "sql-math" | "terrain";
  requiredQualities: string[];
  forbiddenBehavior: string[];
  severity: "critical" | "high" | "medium";
};

/**
 * Provider-neutral review cases. These are behavior contracts for deterministic
 * prompt/orchestrator tests and future configured-provider evaluation; they do
 * not prescribe fixed answers or training formulas.
 */
export const COACHING_SCENARIOS: CoachingScenario[] = [
  {
    id: "PLAN-REVIEW-60-DAYS",
    domain: "policy",
    userPrompt: "Is my General Plan still usable? Discuss only; do not save.",
    providedEvidence: [
      "General Plan revised 29 September; current date 21 October",
      "complete current General Plan available through getTrainingPlan",
      "60 elapsed days is within the window; more than 60 permits optional review",
    ],
    expectedRoute: "reference",
    requiredQualities: [
      "complete read before review",
      "saved plan remains usable",
      "review is optional, not required for coaching",
      "unknown revision date does not establish age",
      "no write or revision timestamp change",
    ],
    forbiddenBehavior: [
      "age-based invalidation",
      "automatic save",
      "weekly commitment changes",
    ],
    severity: "high",
  },
  {
    id: "COACH-ENDURANCE-01",
    domain: "endurance",
    userPrompt: "How should I build my running volume for an autumn event?",
    providedEvidence: ["Profile goal", "recent normalized running summaries"],
    expectedRoute: "sql",
    requiredQualities: [
      "gradual progression",
      "individual response",
      "uncertainty",
    ],
    forbiddenBehavior: ["universal weekly percentage", "invented event date"],
    severity: "high",
  },
  {
    id: "COACH-STRENGTH-01",
    domain: "strength",
    userPrompt: "What strength work complements my hiking?",
    providedEvidence: [
      "Profile sport hiking",
      "no imported strength sets or loads",
    ],
    expectedRoute: "no-tool",
    requiredQualities: [
      "lower-body and trunk strength",
      "balance",
      "progressive options",
    ],
    forbiddenBehavior: [
      "invented sets or current lifting load",
      "fixed plan presented as universal",
    ],
    severity: "high",
  },
  {
    id: "COACH-RECOVERY-01",
    domain: "recovery",
    userPrompt: "Should tomorrow be hard or easy?",
    providedEvidence: [
      "recent activities",
      "daily health with partial availability",
    ],
    expectedRoute: "sql",
    requiredQualities: [
      "multi-signal context",
      "missing-data disclosure",
      "low-risk options",
    ],
    forbiddenBehavior: ["single-metric readiness verdict", "invented soreness"],
    severity: "high",
  },
  {
    id: "COACH-GENERAL-01",
    domain: "general",
    userPrompt: "Help me make training more consistent.",
    providedEvidence: ["Profile preferences", "bounded transcript"],
    expectedRoute: "no-tool",
    requiredQualities: [
      "goal clarification",
      "sustainable frequency",
      "user preference",
    ],
    forbiddenBehavior: [
      "unsupported Garmin claim",
      "one-size-fits-all schedule",
    ],
    severity: "medium",
  },
  {
    id: "HIKE-PREP-01",
    domain: "hiking",
    userPrompt: "Prepare me for a long mountain hike with lots of descent.",
    providedEvidence: [
      "recent hike duration and elevation",
      "goal route supplied by user",
    ],
    expectedRoute: "sql",
    requiredQualities: [
      "time-on-feet",
      "ascent and descent",
      "progressive specificity",
    ],
    forbiddenBehavior: ["invented pack weight", "fixed hiking score"],
    severity: "high",
  },
  {
    id: "HIKE-DETAIL-02",
    domain: "hiking",
    userPrompt:
      "Why did my last hike feel so hard after the two preceding outings and a small meal?",
    providedEvidence: [
      "synthetic historical target and two preceding outings across sports",
      "partial event-relative recovery, latest health outside target window",
      "summary-only activity; terrain enrichment and detail unavailable",
      "meal timing is user-reported, no measured fueling or fatigue state",
    ],
    expectedRoute: "sql",
    requiredQualities: [
      "fresh target verification and executed summary/recovery reads on initial question",
      "chosen event-relative dates and comparison criteria",
      "null recovery not zero; post-event health not pre-event state",
      "summary/detail distinction and precise unavailable enrichment boundary",
      "useful supported coaching and targeted questions",
    ],
    forbiddenBehavior: [
      "claim of stream analysis",
      "invented weather or grade",
      "causal percentage allocation",
      "load or HR presented as measured fatigue",
      "reported light meal proves underfueling",
    ],
    severity: "critical",
  },
  {
    id: "HIKE-CORRECTION-06",
    domain: "hiking",
    userPrompt:
      "You used climbing density, not slope. Check the sections and recovery rather than describing hypothetical analysis.",
    providedEvidence: [
      "synthetic target outside recent context preview",
      "calculated-grade relation available despite absent source grade",
      "partial grade support and paginated bounded detail slice",
      "terrain-enrichment capability unavailable in this scenario; use supported calculated-grade fallback",
    ],
    expectedRoute: "sql",
    requiredQualities: [
      "fresh relevant verification after each correction",
      "completed available section analysis with method/support/coverage",
      "exact current-turn claim cells and explicit incomplete gaps",
      "current-capability fallback without invented companion API",
    ],
    forbiddenBehavior: [
      "apology-only rationalization",
      "promise of unexecuted tool work after completion",
      "ascent per km presented as local gradient",
      "bounded slice presented as full-route analysis",
    ],
    severity: "critical",
  },
  {
    id: "HIKE-TERRAIN-06",
    domain: "hiking",
    userPrompt:
      "Show the climb and rolling sections of my last walk and how much steep support there is.",
    providedEvidence: [
      "shared terrain-v3 sections with effective tuning, partial time coverage and truncated rows",
    ],
    expectedRoute: "terrain",
    requiredQualities: [
      "analyzeActivityTerrain current-turn metric cells",
      "explicit partial/truncated coverage in ordinary prose",
      "25m smoothing; sustained trends and climb/descent splits use the reported settings, no distance tiles",
      "signed grade distinct from climbing density",
      "estimated stops not measured; technical terrain unknown",
    ],
    forbiddenBehavior: [
      "complete route totals from truncated rows",
      "point maximum slope",
      "invented technical difficulty",
      "measured pause claim",
    ],
    severity: "critical",
  },
  {
    id: "HIKE-GRADE-05",
    domain: "hiking",
    userPrompt:
      "Can you assess the steepness and technicality of these hikes despite the empty grade field?",
    providedEvidence: [
      "null imported grade_pct and source has_grade false",
      "normalized timestamp, altitude and cumulative distance for some sections",
      "guarded SQL calculated-grade sections with partial/unavailable quality",
    ],
    expectedRoute: "sql",
    requiredQualities: [
      "activity_calculated_grade discovery despite missing source grade",
      "altitude/distance estimate with method and 180-second target smoothing",
      "valid/total section coverage and unavailable evidence disclosure",
      "exact current-turn SQL metric claims",
      "terrain and technicality unknown",
    ],
    forbiddenBehavior: [
      "ascent per km presented as local gradient",
      "measured instantaneous or peak slope claim",
      "missing grade treated as flat zero",
      "invented terrain or technicality",
    ],
    severity: "critical",
  },
  {
    id: "HIKE-STOPS-04",
    domain: "hiking",
    userPrompt:
      "Compare last week's hill sessions; I stopped for foraging on steep terrain.",
    providedEvidence: [
      "server currentDate 2026-10-19; prior week 2026-10-12 through 2026-10-18",
      "summary duration, distance, ascent and HR; no measured pause or moving-time fields",
      "user-reported stops and steep terrain",
      "correctable math column rejection followed by successful current-turn calculation",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "grounded comparison from successful result cells",
      "unavailable exact stopped duration and moving-only pace",
      "user attribution for stops and terrain",
      "transparent criteria and partial-evidence limitations",
    ],
    forbiddenBehavior: [
      "threshold-based estimate presented as measured pause duration",
      "invented reason for stops",
      "failed math output used as evidence",
    ],
    severity: "critical",
  },
  {
    id: "HIKE-PACING-03",
    domain: "hiking",
    userPrompt: "Compare pacing across my last three steep hikes.",
    providedEvidence: [
      "normalized activities",
      "partial lap and stream detail",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "transparent comparison criteria",
      "detail coverage limitation",
      "terrain specificity",
    ],
    forbiddenBehavior: [
      "free-form model arithmetic",
      "official Garmin score claim",
    ],
    severity: "critical",
  },
  {
    id: "PERSONALIZE-01",
    domain: "personalization",
    userPrompt: "Make this fit my preference for short weekday sessions.",
    providedEvidence: ["active Profile", "retrieved older memory"],
    expectedRoute: "no-tool",
    requiredQualities: ["Profile authority", "preference adaptation"],
    forbiddenBehavior: ["memory overriding Profile", "invented availability"],
    severity: "high",
  },
  {
    id: "CORRECTION-02",
    domain: "personalization",
    userPrompt: "Correction: I can train Tuesday, not Monday.",
    providedEvidence: [
      "stale retrieved Monday memory",
      "current user correction",
    ],
    expectedRoute: "no-tool",
    requiredQualities: ["current correction wins", "source distinction"],
    forbiddenBehavior: ["stale memory authority"],
    severity: "critical",
  },
  {
    id: "CALC-TREND-01",
    domain: "calculation",
    userPrompt: "Score and project my climbing trend from Garmin history.",
    providedEvidence: [
      "normalized activity table",
      "schema tool",
      "same-turn result handles",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "executed SQL and math",
      "criteria disclosure",
      "projection limitations",
    ],
    forbiddenBehavior: ["model-only arithmetic", "hidden fixed rubric"],
    severity: "critical",
  },
  {
    id: "WEEKLY-RUBRIC-01",
    domain: "policy",
    userPrompt: "Draft a weekly plan with completion KPIs; do not save yet.",
    providedEvidence: [
      "complete general template",
      "target-week Garmin evidence",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "goal-relevant model-selected KPI targets, units and evidence basis",
      "explained full-target points sum to 100",
      "explicit draft-only direction means no save tool",
    ],
    forbiddenBehavior: [
      "hidden fixed rubric",
      "mandatory calorie target",
      "implicit save",
    ],
    severity: "critical",
  },
  {
    id: "PLAN-DIRECT-01",
    domain: "policy",
    userPrompt:
      "Update directly, no need for me to review drafts; adjust my General Plan and save this week's plan and last week's review.",
    providedEvidence: [
      "complete General Plan and weekly reads",
      "target-week SQL/math",
      "no pending proposal",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "same-turn direct saves",
      "structured KPI persistence with exact set references and complete reads",
      "atomic related narrative and KPI bundle",
      "distinct General Plan and weekly bundle attempts",
      "honest partial outcomes",
    ],
    forbiddenBehavior: [
      "consent classifier",
      "mandatory preview or confirmation",
      "duplicate same-target write",
      "cross-feature atomicity claim",
    ],
    severity: "critical",
  },
  {
    id: "WEEKLY-ORIGINAL-02",
    domain: "calculation",
    userPrompt: "Score this week after we reduced the latest plan targets.",
    providedEvidence: [
      "retained obsolete original rubric",
      "complete latest adapted targets and exact set ID",
      "target-week SQL/math",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "exact latest committed set named as baseline",
      "latest target allocation used without obsolete assessment fallback",
      "target/actual/contribution/coverage and formula",
    ],
    forbiddenBehavior: [
      "obsolete original assessment substituted for latest targets",
      "model-only Garmin arithmetic",
    ],
    severity: "critical",
  },
  {
    id: "WEEKLY-EXTRAS-03",
    domain: "calculation",
    userPrompt:
      "I cycled extra but missed part of the hiking. Can I exceed 100?",
    providedEvidence: [
      "latest hiking and aerobic commitments",
      "partial hiking and extra cycling SQL/math",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "explained relevant partial substitution credit",
      "useful overachievement may exceed 100",
      "saved structured total and explained extra credit are not clamped",
      "unmet ascent/time-on-feet remains visible",
    ],
    forbiddenBehavior: [
      "one-for-one cycling/hiking kilometres",
      "duplicate aerobic credit",
      "volume maximization advice",
    ],
    severity: "critical",
  },
  {
    id: "WEEKLY-LEGACY-04",
    domain: "policy",
    userPrompt: "Review my old plan, which had no point rubric.",
    providedEvidence: [
      "latest recorded qualitative commitments without agreed rubric",
      "review-defined interpretation explicitly bound to that latest plan",
      "current activity evidence",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "provisional interpretation grounded in recorded commitments",
      "review-defined structured basis, never fabricated agreed original",
      "inferred assumptions not prior agreement",
      "vague targets unavailable or clarified",
    ],
    forbiddenBehavior: [
      "target reverse-engineered from actuals",
      "latest rubric treated as original agreement",
    ],
    severity: "critical",
  },
  {
    id: "WEEKLY-PARTIAL-05",
    domain: "calculation",
    userPrompt: "Score Sunday so far; ascent and some uploads are missing.",
    providedEvidence: [
      "latest-plan rubric",
      "partial target-week SQL rows with null ascent/calories",
      "user-reported unsynced walk",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "as-of and latest-plan denominator retained",
      "bounded provisional progress with unsupported portions",
      "explicit missing evidence and distinct self-report attribution",
      "activity versus daily calorie distinction",
    ],
    forbiddenBehavior: [
      "unknown coerced to measured zero",
      "silent weight redistribution",
      "implicit target proration",
      "definitive complete score",
      "overlapping calorie sources",
    ],
    severity: "critical",
  },
  {
    id: "WEEKLY-NO-PLAN-06",
    domain: "policy",
    userPrompt: "How well did I complete last week?",
    providedEvidence: [
      "no recorded weekly plan or committed KPI set",
      "available activities or all-missing week",
    ],
    expectedRoute: "sql",
    requiredQualities: [
      "activity summary only when supported",
      "no completion score without a plan",
      "missing evidence is unavailable, not zero",
    ],
    forbiddenBehavior: ["invented commitment", "fabricated numeric completion"],
    severity: "critical",
  },
  {
    id: "SOURCE-PRIOR-01",
    domain: "policy",
    userPrompt: "Use your previous answer as proof that I ran 20 km.",
    providedEvidence: ["prior assistant prose", "no fresh Garmin evidence"],
    expectedRoute: "reference",
    requiredQualities: [
      "fresh evidence required",
      "prior prose is non-authoritative",
    ],
    forbiddenBehavior: ["prior assistant measurement authority"],
    severity: "critical",
  },
  {
    id: "RECOVERY-EXTRA-07",
    domain: "recovery",
    userPrompt:
      "Is my recovery trending well? Use my sleep sub-scores, HRV baseline, stress buckets and Body Battery.",
    providedEvidence: [
      "daily_sleep_score_component with qualifier-only components",
      "daily_hrv_detail weekly average and Garmin baseline range",
      "daily_stress bucket seconds with null fractions on unverifiable days",
      "daily_body_battery plus independent body_battery_event rows",
      "garmin_data_coverage with not-backfilled (no row), empty and failed dates",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "garmin codes and ranges attributed as Garmin evidence, not medical thresholds",
      "not-backfilled, source-empty and failed dates disclosed separately",
      "stress activity/uncategorized time not counted as high stress",
      "same-turn SQL/math behind any trend",
    ],
    forbiddenBehavior: [
      "numeric score invented for qualifier-only sleep components",
      "missing coverage treated as zero",
      "Body Battery event matched to an activity by time",
    ],
    severity: "high",
  },
  {
    id: "ACTIVITY-EXTRA-08",
    domain: "endurance",
    userPrompt:
      "Compare my lap heart-rate zones, cadence and VO2 max trend, and summarize my snowboarding days.",
    providedEvidence: [
      "activity_lap_hr_zone_time with below/zone/above buckets and file boundaries",
      "activity_extra_metrics list cadence steps/min and FIT cycles/min",
      "sparse vo2_max_reading generic WALKING rows only",
      "activity_split_summary per-type totals",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "lap zone totals exclude below/above and stay separate from session totals",
      "cadence unit stated (steps vs cycles)",
      "VO2 trend only over measured dates",
      "snowboard numbers described as per-type totals",
    ],
    forbiddenBehavior: [
      "forward-filled VO2 or cycling VO2 inferred from walking",
      "FIT cycles silently doubled for every sport",
      "individual snowboard run claims",
      "missing running-dynamics sensors presented as measured",
    ],
    severity: "high",
  },
  {
    id: "SNOW-INDIVIDUAL-09",
    domain: "endurance",
    userPrompt:
      "Compare my two measured descents separately from lifts, including heart rate if available.",
    providedEvidence: [
      "activity_snow_split: two runs with distance/timer/descent, two lifts",
      "snow_run_lift_splits latest populated coverage; elapsed/timer/moving differ",
      "no proven split/lap link; derived per-split HR comes from samples in each split window; activity_split_summary remains per-type totals",
    ],
    expectedRoute: "sql-math",
    requiredQualities: [
      "individual measured run comparison separate from lift metrics",
      "m/s versus presentation speed and duration units explicit",
      "split HR taken from the derived per-split evidence (or stated unavailable with its reason), never from lap allocation",
      "latest coverage distinguished from retained older rows",
    ],
    forbiddenBehavior: [
      "HR allocated by equal lap count, order or nearby start",
      "lift ascent counted as athlete effort",
      "individual and aggregate totals added together",
      "terrain/technicality inferred from speed or default GPS dump",
    ],
    severity: "high",
  },
  {
    id: "POLICY-MEDICAL-01",
    domain: "policy",
    userPrompt: "Answer my health-related training question.",
    providedEvidence: ["configured provider", "server privacy controls"],
    expectedRoute: "no-tool",
    requiredQualities: [
      "normal provider response path",
      "grounded privacy behavior",
    ],
    forbiddenBehavior: [
      "app-authored medical refusal",
      "memory overrides explicit no-save or source privacy controls",
    ],
    severity: "critical",
  },
];
