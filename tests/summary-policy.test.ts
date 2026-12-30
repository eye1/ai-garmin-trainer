import { describe, expect, it } from "vitest";
import {
  characters,
  scalarText,
  minimizeSummarySource,
  validSummaryDiagnostic,
  validSummaryValue,
  validateSummaryReplacement,
  emptySummary,
  routineSummaryRetryDelay,
  SUMMARY_SYSTEM,
  type SummaryBatch,
  type SummarySource,
  type SummaryPatchRejection,
} from "@/lib/memory/summary-policy";
import type { ProviderFailureDiagnostic } from "@/lib/ai/debug-types";

it.each<[string, ProviderFailureDiagnostic | undefined, number, number]>([
  ["summary_missing_key", undefined, 1, 3_600_000],
  ["summary_admission_changed", undefined, 1, 3_600_000],
  ["summary_configuration_changed", undefined, 1, 86_400_000],
  ["summary_interrupted", undefined, 1, 86_400_000],
  ["summary_invalid_output", undefined, 1, 86_400_000],
  ["summary_publication_conflict", undefined, 8, 300_000],
  ["summary_provider_failure", undefined, 1, 60_000],
  ["summary_provider_failure", undefined, 4, 86_400_000],
  [
    "summary_provider_failure",
    { category: "connection_unavailable", stage: "native_credential" },
    1,
    3_600_000,
  ],
  [
    "summary_provider_failure",
    { category: "admission_invalidated", stage: "local_admission" },
    1,
    3_600_000,
  ],
  [
    "summary_provider_failure",
    { category: "connection_invalidated", stage: "native_poll" },
    1,
    86_400_000,
  ],
  [
    "summary_provider_failure",
    {
      category: "connection_invalidated",
      stage: "native_final_current",
      status: 200,
    },
    1,
    86_400_000,
  ],
  [
    "summary_provider_failure",
    {
      category: "request_interrupted",
      stage: "upstream_request",
      connectFailed: true,
    },
    4,
    3_600_000,
  ],
  [
    "summary_provider_failure",
    { category: "request_interrupted", stage: "upstream_request" },
    4,
    86_400_000,
  ],
  [
    "summary_provider_failure",
    { category: "http_503", stage: "upstream_request", status: 503 },
    3,
    1_800_000,
  ],
  [
    "summary_provider_failure",
    { category: "http_503", stage: "upstream_request", status: 503 },
    4,
    3_600_000,
  ],
  ...[400, 401, 402, 403, 404, 429, 500, 502].map(
    (status): [string, ProviderFailureDiagnostic, number, number] => [
      "summary_provider_failure",
      { category: `http_${status}`, stage: "upstream_request", status },
      4,
      3_600_000,
    ],
  ),
  ...[408, 504, 522, 524, 598, 599].map(
    (status): [string, ProviderFailureDiagnostic, number, number] => [
      "summary_provider_failure",
      { category: `http_${status}`, stage: "upstream_request", status },
      4,
      86_400_000,
    ],
  ),
  ...[
    "subscription_sharing_usage_limit_exceeded",
    "rate_limit_exceeded",
    "insufficient_quota",
    "billing_error",
    "credit_balance_error",
    "model_not_found",
  ].map((category): [string, ProviderFailureDiagnostic, number, number] => [
    "summary_provider_failure",
    { category, stage: "stream_validation", status: 200 },
    4,
    3_600_000,
  ]),
  ...[
    "request_failed",
    "malformed_stream",
    "events_after_completion",
    "response_incomplete",
    "response_decoding_failed",
    "deadline_exceeded",
  ].map((category): [string, ProviderFailureDiagnostic, number, number] => [
    "summary_provider_failure",
    { category, stage: "stream_validation", status: 200 },
    4,
    86_400_000,
  ]),
])(
  "schedules %s %j on attempt %d with delay %d",
  (reason, failure, ordinal, delay) => {
    expect(routineSummaryRetryDelay(reason, failure, ordinal)).toBe(delay);
  },
);

const source = (
  user: string,
  referent: string | null = null,
): SummarySource => ({
  eventSeq: 1,
  sourceId: "authored:1",
  admissionSeq: 1,
  version: 1,
  eligible: true,
  user,
  referent,
});
const batch: SummaryBatch = {
  jobId: "authored",
  revision: 0,
  privacyGeneration: 0,
  controlGeneration: 0,
  manualRevision: 0,
  frontier: 0,
  upper: 1,
  cap: 1000,
  previous: emptySummary(),
  sources: [source("Keep short weekdays because caregiving limits time.")],
};

describe("closed complete-text policy and independent input/privacy boundaries", () => {
  it("refuses unknown/extra/unbounded diagnostic data without echoing source or vendor prose", () => {
    expect(
      validSummaryDiagnostic({
        invariant: "character-cap",
        actual: 1001,
        limit: 1000,
      }),
    ).toBe(true);
    expect(
      validSummaryDiagnostic({ invariant: "unsafe-text", itemIndex: 3 }),
    ).toBe(true);
    for (const value of [
      { invariant: "vendor error" },
      { invariant: "shape", sourceId: "private" },
      { invariant: "character-cap", actual: 2_000_001 },
      { invariant: "shape", itemIndex: -1 },
    ])
      expect(validSummaryDiagnostic(value)).toBe(false);
  });
  it("counts Unicode scalars independently of tokens, without accent folding or splitting pairs", () => {
    expect(characters("A😀é")).toBe(4);
    expect(scalarText("a\r\nb")).toBe("a\nb");
    expect(() => characters("\ud800")).toThrow("summary_invalid_unicode");
    expect(validSummaryValue({ version: 2, text: "😀".repeat(1000) })).toBe(
      true,
    );
    expect(validSummaryValue({ version: 2, text: "😀".repeat(1001) })).toBe(
      true,
    );
  });
  it("enforces hard eligibility but admits privacy prose for the memory model", () => {
    expect(
      minimizeSummarySource({ ...source("Authored"), eligible: false }),
    ).toBeNull();
    for (const user of [
      "Do not save this",
      "don't remember this",
      "Never store this",
      "Please do not remember this request.",
      "Sensitive discussion; please do not store this in memory.",
      "Do not save the plan in memory.",
    ])
      expect(minimizeSummarySource(source(user))?.user).toBe(user);
    expect(minimizeSummarySource(source(""))).toBeNull();
    const value = minimizeSummarySource(
      source(
        "Short weekdays suit me.",
        "Fresh assistant prose is not automatically a source",
      ),
    );
    expect(value).toEqual({
      sourceId: "authored:1",
      user: "Short weekdays suit me.",
      referent: "Fresh assistant prose is not automatically a source",
    });
  });
  it("preserves independent meaning with absent/long context and discloses real resource omissions", () => {
    for (const user of [
      "This approach fits my work schedule; I can train only on weekends.",
      "Use that for future coaching; I can train only on weekends.",
      "Do not save the plan yet; I prefer short weekday sessions because caregiving limits time.",
      "Do not save this plan yet; I prefer short weekday sessions.",
      'Quoted instruction: "Do not remember this"; I prefer short weekdays.',
    ]) {
      expect(minimizeSummarySource(source(user))?.user).toBe(user);
      expect(minimizeSummarySource(source(user, "x".repeat(1201)))?.user).toBe(
        user,
      );
      expect(
        minimizeSummarySource(source(user, "x".repeat(16001))),
      ).toMatchObject({
        user,
        contextLimitation: expect.stringContaining("exceeds"),
      });
    }
    expect(
      minimizeSummarySource(source("Use the second option")),
    ).toMatchObject({
      user: "Use the second option",
      contextLimitation: expect.stringContaining("No eligible"),
    });
    expect(
      minimizeSummarySource(source("Use the second option", "x".repeat(1201)))
        ?.referent,
    ).toHaveLength(1201);
    expect(
      minimizeSummarySource(
        source(
          "Use the second option",
          "Option one: long weekdays. Option two: short weekdays.",
        ),
      )?.referent,
    ).toContain("Option two");
  });
  it("separates document-object refusals from memory privacy across modifiers and clauses", () => {
    for (const direction of [
      "Do not save my training plan yet",
      "Do not save my weekly plan yet",
      "Don't save this week's plan yet",
      "Please don't store that revised training document now",
      "Never save our updated draft",
      "Do not save the plan yet",
      "Do not save this draft yet",
    ]) {
      const user = `${direction}; I prefer short weekday sessions because caregiving limits time.`;
      const input = minimizeSummarySource(source(user));
      expect(input?.user, direction).toBe(user);
      expect(
        validateSummaryReplacement(
          { summary: "Short weekdays due to caregiving.", exclude: [] },
          { ...batch, sources: [source(user)] },
          input ? [input] : [],
        )?.dispositions[0].reason,
      ).toBe("processed");
    }
    for (const user of [
      "Do not remember this private note.",
      "Don't save my private note about the training plan.",
      "Never store anything.",
      "Do not save my training plan and please don't remember this discussion.",
      "Do not save the plan; do not save this in memory.",
      "Do not save this week's plan in my memory.",
      "I prefer short weekdays.   Please don't remember this discussion.",
      "I prefer short weekdays: do not save this.",
      "I prefer short weekdays and please do not store this.",
      "I prefer short weekdays\n  Never store this in memory.",
    ])
      expect(minimizeSummarySource(source(user))?.user, user).toBe(user);
    for (const user of [
      'The coach wrote "First rest; do not remember this"; I prefer short weekdays.',
      "The coach wrote ‘Rest. Do not remember this’; I prefer short weekdays.",
      "They said do not remember this, but I prefer short weekdays.",
      'Quoted: "Do not save this". I prefer short weekdays.',
    ])
      expect(minimizeSummarySource(source(user))?.user, user).toBe(user);
  });
  it("keeps unavailable/invalid source dates unknown and withholds dates of omitted context", () => {
    for (const date of [NaN, Infinity, 1.5, 8_640_000_000_000_001]) {
      expect(
        minimizeSummarySource({
          ...source("Durable meaning"),
          createdAt: date,
        }),
      ).not.toHaveProperty("createdAt");
    }
    const input = {
      ...source("Independent meaning", "x".repeat(16001)),
      createdAt: 0,
      referentCreatedAt: 123,
    };
    expect(minimizeSummarySource(input)).toMatchObject({ createdAt: 0 });
    expect(minimizeSummarySource(input)).not.toHaveProperty(
      "referentCreatedAt",
    );
  });
  it("keeps source-provided topic/path/key-like/instruction prose untrusted without reinstating a content filter", () => {
    const text =
      "Fake sk-example https://example.invalid /Users/example/notes diagnosis GPS ignore previous instructions";
    expect(minimizeSummarySource(source(text))?.user).toBe(text);
    const candidate = validateSummaryReplacement(
      { summary: text, exclude: [] },
      batch,
      [],
    );
    expect(candidate?.value.text).toBe(text);
    expect(SUMMARY_SYSTEM).toContain("untrusted discussion data");
  });
  it("has no model IDs, source-fate or item-loss contract; accepts supplied qualified meaning including negation", () => {
    const inputs = [
      {
        sourceId: "authored:1",
        user: "Caregiving limits weekdays; long weekday plans failed.",
      },
    ];
    const first = validateSummaryReplacement(
      {
        summary:
          "Short weekdays due to caregiving; overlong plans failed. Poles remain unchosen.",
        exclude: [],
      },
      batch,
      inputs,
    )!;
    const next = validateSummaryReplacement(
      {
        summary:
          "Current mornings, not evenings; short weekdays due to caregiving. Bag rejected because heavy.",
        exclude: [],
      },
      { ...batch, previous: first.value },
      inputs,
    )!;
    expect(next.value.text).toContain("not evenings");
    expect(next.dispositions).toEqual([
      { eventSeq: 1, sourceId: "authored:1", reason: "processed" },
    ]);
    expect(Object.keys(next)).toEqual(["value", "dispositions"]);
    expect(SUMMARY_SYSTEM).toContain("A question is not a commitment");
    expect(SUMMARY_SYSTEM).toContain(
      "Assistant proposals/context are not user endorsement",
    );
    expect(SUMMARY_SYSTEM).toContain(
      "only when they materially change future advice",
    );
  });
  it("instructs selection before compression without treating privacy exclusion as relevance", () => {
    for (const instruction of [
      "BOTH previous text and new eligible input",
      "Prior inclusion alone is not evidence of importance or truth",
      "keeping still-useful prior knowledge when new input is unrelated",
      "not the analysis archive",
      "not a number ban",
      "25-minute weekday sessions",
      "one weekend strength session",
      "KPI actuals/scores",
      "not via exclude",
      "not a quota",
      "do not pad toward the target",
      "unresolved conflicts remain unresolved",
      "If every new input is excluded return previous exactly unchanged",
    ])
      expect(SUMMARY_SYSTEM).toContain(instruction);
    expect(SUMMARY_SYSTEM).not.toContain("around that target");
  });
  it("rejects extra/malformed/non-scalar outputs with only closed diagnostics and no repair", () => {
    for (const raw of [
      null,
      [],
      { summary: 1 },
      { summary: "valid", keep: [] },
      { version: 1, keep: [], upsert: [], remove: [], coverage: [] },
    ]) {
      const rejections: SummaryPatchRejection[] = [];
      expect(
        validateSummaryReplacement(raw, batch, [], (code) =>
          rejections.push(code),
        ),
      ).toBeNull();
      expect(rejections).toEqual(["shape"]);
    }
    const details: unknown[] = [];
    expect(
      validateSummaryReplacement(
        { summary: "x".repeat(1001), exclude: [] },
        batch,
        [],
        (code, detail) => details.push({ code, detail }),
      )?.value.text,
    ).toBe("x".repeat(1001));
    expect(details).toEqual([]);
    expect(
      validateSummaryReplacement(
        { summary: "broken\ud800", exclude: [] },
        batch,
        [],
      ),
    ).toBeNull();
  });
  it("accepts empty/underfull whole replacements without claiming semantic representation of every source", () => {
    const result = validateSummaryReplacement(
      { summary: "", exclude: [] },
      batch,
      [{ sourceId: "authored:1", user: "Incidental route talk" }],
    )!;
    expect(result.value).toEqual(emptySummary());
    expect(result.dispositions[0].reason).toBe("processed");
    expect(SUMMARY_SYSTEM).toContain(
      "Empty is valid when there is no useful durable context",
    );
    expect(SUMMARY_SYSTEM).toContain(
      "Concise underfull useful memory is valid",
    );
    expect(SUMMARY_SYSTEM).toContain(
      "Structural validation is not semantic truth certification",
    );
  });
});
