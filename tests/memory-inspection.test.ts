import { expect, it } from "vitest";
import { decodeMemoryInspection } from "@/app/dashboard/memory-inspection";

const inspection = {
  version: 1,
  state: "fresh",
  enabled: true,
  coverageLost: false,
  reason: null,
  expected: { revision: 1, privacy: 0, control: 0, manual: 0 },
  stored: { version: 2, text: "Saved summary" },
  preferences: [{ id: "A", text: "Authored" }],
};
const rebuild = {
  version: 1,
  ready: false,
  snapshot: "a".repeat(64),
  selection: { version: 1, conversationIds: null, includeLegacy: false },
  conversations: [{ id: "A", title: "Authored" }],
  counts: { chats: 1 },
  estimatedUsd: { low: 0.1, conservativeMaximum: null },
  capability: "authored",
  reasons: { pending: 1 },
};

it.each([
  { version: 2 },
  { state: "unknown" },
  { enabled: 1 },
  { coverageLost: null },
  { reason: false },
  { expected: null },
  { stored: null },
  { stored: { version: 1, text: "old" } },
  { stored: { version: 2, text: 10 } },
  { preferences: {} },
  { preferences: [{ id: 1, text: "Authored" }] },
  { preferences: [{ id: "A", text: 1 }] },
  { rebuild: null },
])("refuses an unsupported inspection with %j", (patch) => {
  expect(() => decodeMemoryInspection({ ...inspection, ...patch })).toThrow(
    "Unsupported memory inspection",
  );
});

it.each([
  { version: 2 },
  { ready: 1 },
  { snapshot: "z".repeat(64) },
  { selection: { ...rebuild.selection, conversationIds: ["A", "A"] } },
  { conversations: {} },
  { conversations: [{ id: 1, title: "Authored" }] },
  { conversations: [{ id: "A", title: 1 }] },
  { counts: undefined },
  { counts: { chats: 0.5 } },
  { estimatedUsd: undefined },
  { estimatedUsd: { low: -1, conservativeMaximum: null } },
  { estimatedUsd: { low: 1, conservativeMaximum: 0 } },
  { estimatedUsd: { low: 1, conservativeMaximum: Infinity } },
  { capability: null },
  { reasons: undefined },
  { reasons: { pending: -1 } },
])("refuses malformed rebuild metadata with %j", (patch) => {
  expect(() =>
    decodeMemoryInspection({
      ...inspection,
      rebuild: { ...rebuild, ...patch },
    }),
  ).toThrow("Unsupported memory inspection");
});

it.each([null, false, 1, "text", { ...inspection, preferences: [null] }])(
  "keeps the interrupted-response error class for %j",
  (body) => expect(() => decodeMemoryInspection(body)).toThrow(TypeError),
);

it.each([
  { state: "unknown" },
  { state: "running", extra: true },
  { state: "running", retryAt: 1 },
  { state: "delayed" },
  { state: "delayed", retryAt: -1 },
  { state: "delayed", retryAt: Number.MAX_SAFE_INTEGER },
  { state: "delayed", retryAt: 123, retryCadence: "weekly" },
  { state: "eligible", retryCadence: "daily" },
  { state: "running", retryCause: "no_connection" },
  { state: "running", retryCadence: "hourly", retryCause: "private" },
])("drops %j processing but keeps the inspection", (processing) => {
  const body = { ...inspection, processing };
  const result = decodeMemoryInspection(body);
  expect(result.processing).toBeUndefined();
  expect(result.stored).toEqual(inspection.stored);
  expect(body.processing).toBe(processing);
});

it.each([
  { state: "inactive" },
  { state: "running" },
  { state: "parked" },
  { state: "eligible" },
  { state: "delayed", retryAt: 0 },
  { state: "delayed", retryAt: 123, retryCadence: "daily" },
  { state: "running", retryCadence: "hourly", retryCause: "no_connection" },
])(
  "keeps valid processing %j and unchanged polls compare equal",
  (processing) => {
    const body = { ...inspection, rebuild, processing };
    const result = decodeMemoryInspection(body);
    expect(result.processing).toEqual(processing);
    expect(result.rebuild).toEqual(rebuild);
    expect(JSON.stringify(result)).toBe(JSON.stringify(body));
    expect(JSON.stringify(decodeMemoryInspection(structuredClone(body)))).toBe(
      JSON.stringify(result),
    );
  },
);

it("sanitises unsafe diagnostics without losing an inspection", () => {
  const body = {
    ...inspection,
    providerFailure: {
      stage: "sdk_decode",
      category: "private_marker",
      requestId: "req_safe",
      responseCorrelation: { source: "response.created", id: "private_marker" },
      dropped: [{ kind: "private_marker", count: 1 }],
      receipt: { receipt: "absent", detail: "private_marker" },
      rawError: "private_marker",
    },
  };
  expect(decodeMemoryInspection(body)).toEqual({
    ...inspection,
    providerFailure: {
      stage: "sdk_decode",
      category: "request_failed",
      requestId: "req_safe",
    },
  });
  expect(
    decodeMemoryInspection({ ...body, providerFailure: { stage: "unknown" } })
      .providerFailure,
  ).toBeUndefined();
});
