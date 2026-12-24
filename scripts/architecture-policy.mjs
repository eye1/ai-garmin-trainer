export const serverOwner =
  /^(lib\/db(?:\/|$)|lib\/garmin\/(?:connection|importer)(?:\.|\/|$)|lib\/env(?:\.|$)|lib\/ai\/providers(?:\.|$))/;
export const aiOwner = /^(?:lib\/ai(?:\/|$)|@ai-sdk\/|ai$)/;
export const mathRoot = "lib/ai/math-analysis.ts";
export const ambientCapabilities = [
  "process",
  "fetch",
  "globalThis",
  "global",
  "window",
  "document",
  "XMLHttpRequest",
  "WebSocket",
  "require",
  "eval",
  "Function",
];

function propertyName(node) {
  const key = node.type === "MemberExpression" ? node.property : node.key;
  if (!node.computed && key.type === "Identifier") return key.name;
  if (key.type === "Literal") return key.value;
}

function globalFetch(identifier) {
  const { name, parent } = identifier;
  if (name === "fetch") return true;
  return (
    (name === "globalThis" || name === "global") &&
    parent.type === "MemberExpression" &&
    parent.object === identifier &&
    propertyName(parent) === "fetch"
  );
}

function processEnvironment(identifier) {
  if (identifier.name !== "process") return false;
  const { parent } = identifier;
  if (parent.type === "MemberExpression")
    return parent.object === identifier && propertyName(parent) === "env";
  const pattern =
    parent.type === "VariableDeclarator" && parent.init === identifier
      ? parent.id
      : parent.type === "AssignmentExpression" && parent.right === identifier
        ? parent.left
        : null;
  return (
    pattern?.type === "ObjectPattern" &&
    pattern.properties.some(
      (property) =>
        property.type === "Property" && propertyName(property) === "env",
    )
  );
}

export const capabilityOwners = {
  "better-sqlite3": {
    packagePattern: /^better-sqlite3$/,
    owners: {
      "lib/db/connection.ts": "Opens the shared application database.",
      "lib/db/desktop-preflight.ts":
        "Checks a prospective desktop database before adoption.",
      "lib/db/schema-upgrade.ts":
        "Upgrades an older database in place and verifies its backup.",
      "lib/db/writer-ownership.ts":
        "Holds the OS-released database writer lock.",
      "lib/diagnostics/doctor.ts": "Probes database health during maintenance.",
      "lib/ai/analytics/sqlite-execution.ts":
        "Opens the bounded analytics reader.",
      "lib/ai/analytics/recipe-execution.ts":
        "Prepares SQLite for isolated recipe execution.",
    },
  },
  "drizzle-orm": {
    packagePattern: /^drizzle-orm(?:\/|$)/,
    owners: { "lib/db/schema.ts": "Declares the SQLite tables and columns." },
  },
  "@ai-sdk/*": {
    packagePattern: /^@ai-sdk\//,
    owners: {
      "lib/ai/providers.ts": "Creates the selected model provider.",
      "lib/ai/chatgpt-transport.ts":
        "Binds the ChatGPT subscription transport to the SDK.",
    },
  },
  ai: {
    packagePattern: /^ai$/,
    owners: {
      "lib/ai/chatgpt-generation.ts": "Runs subscription streaming generation.",
      "lib/ai/chatgpt-transport.ts":
        "Handles SDK errors at the subscription transport boundary.",
      "lib/ai/provider-generation.ts":
        "Runs trainer generation through the SDK.",
      "lib/ai/provider-tool-definitions.ts":
        "Maps trainer tool contracts to SDK definitions.",
      "lib/memory/summary-provider.ts": "Runs typed memory summary generation.",
    },
  },
  "fit-file-parser": {
    packagePattern: /^fit-file-parser$/,
    owners: {
      "lib/garmin/official-fit.ts": "Decodes official Garmin FIT bytes.",
    },
  },
  "@resvg/resvg-wasm": {
    packagePattern: /^@resvg\/resvg-wasm$/,
    owners: {
      "lib/local-data/activity-image-renderer.ts":
        "Rasterizes activity images.",
    },
  },
  child_process: {
    packagePattern: /^(?:node:)?child_process$/,
    owners: {
      "lib/db/writer-ownership.ts": "Checks for competing database writers.",
      "lib/diagnostics/doctor.ts": "Runs local maintenance probes.",
      "lib/ai/analytics/recipe-execution.ts":
        "Launches the isolated analytics recipe process.",
    },
  },
  "node:fs": {
    packagePattern: /^(?:node:)?fs(?:\/promises)?$/,
    owners: {
      "lib/db/connection.ts":
        "Creates the database directory before opening it.",
      "lib/db/desktop-preflight.ts":
        "Checks the candidate database file before desktop adoption.",
      "lib/db/local-path.ts": "Resolves canonical local database paths.",
      "lib/db/schema-upgrade.ts":
        "Writes, verifies and publishes the backup before a schema upgrade.",
      "lib/db/writer-ownership.ts":
        "Opens and checks files for exclusive database writer ownership.",
      "lib/diagnostics/doctor.ts":
        "Checks whether the configured database exists.",
      "lib/diagnostics/failure-log.ts":
        "Opens and rotates the optional private failure log.",
      "lib/local-data/activity-image-renderer.ts":
        "Reads the rasterizer asset and installed fonts.",
    },
  },
  "raw network": {
    packagePattern: /^(?:(?:node:)?(?:http|https|http2|net|tls|dgram)|undici)$/,
    owners: {
      "lib/ai/chatgpt-connection.ts":
        "Handles the loopback subscription authorization callback.",
    },
  },
  fetch: {
    globalReference: globalFetch,
    backendOnly: true,
    owners: {
      "lib/ai/providers.ts": "Binds the default provider transport.",
      "lib/ai/chatgpt-transport.ts":
        "Sends requests to the ChatGPT subscription service.",
      "lib/ai/conversation-transport.ts":
        "Supplies the default transport behind conversation request guards.",
      "lib/chat/title-adapter.ts": "Binds transport for title generation.",
      "lib/garmin/connection.ts": "Binds the official Garmin transport.",
      "lib/memory/summary-composition.ts":
        "Binds transport for the composed summary feature.",
      "lib/memory/summary-provider.ts":
        "Provides the default memory summary transport.",
    },
  },
  "process.env": {
    globalReference: processEnvironment,
    owners: {
      "lib/env.ts": "Loads and validates runtime configuration.",
      "lib/db/connection.ts": "Honors desktop database startup mode.",
      "lib/diagnostics/doctor.ts":
        "Inspects the maintenance command environment.",
      "lib/diagnostics/failure-log.ts":
        "Resolves the optional diagnostics directory.",
      "lib/garmin/composition.ts": "Selects desktop Garmin startup behavior.",
      "lib/local-data/activity-image-renderer.ts":
        "Locates Windows system fonts.",
    },
  },
};

function runtimeImport(node) {
  if (node.importKind === "type" || node.exportKind === "type") return false;
  return !(
    node.specifiers?.length &&
    node.specifiers.every(
      (item) => item.importKind === "type" || item.exportKind === "type",
    )
  );
}

export function moduleVisitors(context, check, { includeTypes = false } = {}) {
  const dependency = (node, source) => {
    const runtime = runtimeImport(node);
    if (runtime || includeTypes) check(node, source, runtime);
  };
  return {
    ImportDeclaration(node) {
      dependency(node, node.source);
    },
    ExportNamedDeclaration(node) {
      if (node.source) dependency(node, node.source);
    },
    ExportAllDeclaration(node) {
      dependency(node, node.source);
    },
    ImportExpression(node) {
      dependency(node, node.source);
    },
    CallExpression(node) {
      if (node.callee.type !== "Identifier" || node.callee.name !== "require")
        return;
      let scope = context.sourceCode.getScope(node);
      while (scope) {
        if (scope.set.get("require")?.defs.length) return;
        scope = scope.upper;
      }
      dependency(node, node.arguments[0]);
    },
    ...(includeTypes
      ? {
          TSImportType(node) {
            check(
              node,
              node.argument.type === "TSLiteralType"
                ? node.argument.literal
                : node.argument,
              false,
            );
          },
        }
      : {}),
    TSImportEqualsDeclaration(node) {
      if (node.moduleReference.type === "TSExternalModuleReference") {
        dependency(node, node.moduleReference.expression);
      }
    },
  };
}
