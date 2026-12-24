import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import { backendRoles } from "../scripts/backend-roles.mjs";

const routes = {
  "activities/route": "local-data/composition",
  "activities/[garminId]/dashboard/route": "local-data/composition",
  "activities/[garminId]/terrain/route": "local-data/composition",
  "terrain-tuning/route": "local-data/composition",
  "activity-detail/route": "garmin/composition",
  "chat/route": "chat/composition",
  "conversations/route": "chat/conversation-composition",
  "conversations/selection/route": "chat/conversation-composition",
  "conversations/[conversationId]/route": "chat/conversation-composition",
  "conversations/[conversationId]/title/route": "chat/composition",
  "data-upgrade/route": "local-data/composition",
  "delete/route": "local-data/composition",
  "health-dashboard/route": "local-data/composition",
  "cross-chat-summary/route": "memory/summary-composition",
  "model-settings/route": "model-settings/composition",
  "route-map/mapbox-token/route": "map-access/composition",
  "profile/route": "profile/composition",
  "summary/route": "local-data/composition",
  "sync/route": "garmin/composition",
  "sync/auto/route": "garmin/composition",
  "training-plan/route": "training-plan/composition",
  "weekly/route": "weekly/composition",
  "weekly/comparison/route": "weekly/composition",
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("maps every HTTP family to its delivered feature composition", () => {
  expect(
    Object.keys(backendRoles)
      .filter(
        (name) => name.startsWith("app/api/") && name.endsWith("/route.ts"),
      )
      .sort(),
  ).toEqual(
    Object.keys(routes)
      .map((name) => `app/api/${name}.ts`)
      .sort(),
  );
  for (const [route, composition] of Object.entries(routes)) {
    const file = `src/app/api/${route}.ts`;
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const imports = source.statements
      .filter(ts.isImportDeclaration)
      .filter((node) => !node.importClause?.isTypeOnly)
      .map((node) => node.moduleSpecifier.text);
    expect(imports, route).toContain(`@/lib/${composition}`);
  }
});

it("constructs every production route/factory without opening DB, reading env, selecting providers or contacting Garmin", async () => {
  vi.resetModules();
  const env = await import("../src/lib/env");
  const storage = await import("../src/lib/db/connection");
  const providers = await import("../src/lib/ai/providers");
  const connection = await import("../src/lib/garmin/connection");
  const forbidden = () => {
    throw new Error("import-time resource access");
  };
  const probes = [
    vi.spyOn(env, "getOptionalEnv").mockImplementation(forbidden),
    vi.spyOn(env, "requireRuntimeEnv").mockImplementation(forbidden),
    vi.spyOn(env, "isLlmDebugTraceEnabled").mockImplementation(forbidden),
    vi.spyOn(storage, "getDatabase").mockImplementation(forbidden),
    vi.spyOn(storage, "openReadOnlyDatabase").mockImplementation(forbidden),
    vi.spyOn(providers, "selectedModel").mockImplementation(forbidden),
    vi.spyOn(connection, "garminApiKey").mockImplementation(forbidden),
    vi.spyOn(connection, "garminTransport").mockImplementation(forbidden),
  ];
  await Promise.all([
    import("../src/app/api/activities/route"),
    import("../src/app/api/activities/[garminId]/dashboard/route"),
    import("../src/app/api/activities/[garminId]/terrain/route"),
    import("../src/app/api/terrain-tuning/route"),
    import("../src/app/api/activity-detail/route"),
    import("../src/app/api/chat/route"),
    import("../src/app/api/conversations/route"),
    import("../src/app/api/conversations/selection/route"),
    import("../src/app/api/conversations/[conversationId]/route"),
    import("../src/app/api/delete/route"),
    import("../src/app/api/health-dashboard/route"),
    import("../src/app/api/cross-chat-summary/route"),
    import("../src/app/api/model-settings/route"),
    import("../src/app/api/profile/route"),
    import("../src/app/api/summary/route"),
    import("../src/app/api/sync/route"),
    import("../src/app/api/sync/auto/route"),
    import("../src/app/api/training-plan/route"),
    import("../src/app/api/weekly/route"),
    import("../src/app/api/weekly/comparison/route"),
    import("../src/lib/ai/sql-analysis"),
  ]);
  for (const probe of probes) expect(probe).not.toHaveBeenCalled();
});

it("keeps HTTP debug configuration request-time through the conversation application port", async () => {
  const env = await import("../src/lib/env");
  const debug = vi.spyOn(env, "isLlmDebugTraceEnabled").mockReturnValue(false);
  const { conversations } =
    await import("../src/lib/chat/conversation-composition");
  expect(debug).not.toHaveBeenCalled();
  expect(conversations.isDebugTraceEnabled()).toBe(false);
  debug.mockReturnValue(true);
  expect(conversations.isDebugTraceEnabled()).toBe(true);
  expect(debug).toHaveBeenCalledTimes(2);
});
