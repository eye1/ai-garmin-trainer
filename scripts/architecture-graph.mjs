import fs from "node:fs";
import path from "node:path";
import { Linter } from "eslint";
import ts from "typescript";
import tseslint from "typescript-eslint";
import {
  aiOwner,
  serverOwner,
  mathRoot,
  ambientCapabilities,
  capabilityOwners,
  moduleVisitors,
} from "./architecture-policy.mjs";

import {
  backendRoles,
  allowedLayers,
  allowedExternalDependency,
  presentationModules,
  isBackendFile,
} from "./backend-roles.mjs";

const codeExtension = /\.(?:[cm]?[jt]sx?)$/;
const linter = new Linter();
const ownerTablePath = "scripts/architecture-policy.mjs";
const ownerGuide = "docs/project-guardrails.md#capability-owners";

function collectGlobalUses(scope, policies) {
  const references = [
    ...scope.through,
    ...scope.variables.flatMap(({ defs, references }) =>
      defs.length ? [] : references,
    ),
  ];
  const uses = [];
  for (const { identifier, isValueReference } of references) {
    if (!isValueReference || identifier.parent.type === "TSTypeQuery") continue;
    for (const [capability, { globalReference }] of policies) {
      if (globalReference(identifier))
        uses.push({ capability, line: identifier.loc.start.line });
    }
  }
  return uses;
}

function collect(text, filename, globalPolicies) {
  const result = {
    client: false,
    imports: [],
    capabilities: [],
    globalUses: [],
    errors: [],
  };
  const messages = linter.verify(
    text,
    [
      {
        files: ["**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}"],
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: {
          graph: {
            rules: {
              collect: {
                meta: { schema: [] },
                create(context) {
                  return {
                    Program(node) {
                      result.client = node.body.some(
                        (item) => item.directive === "use client",
                      );
                    },
                    "Program:exit"(node) {
                      result.globalUses = collectGlobalUses(
                        context.sourceCode.getScope(node),
                        globalPolicies,
                      );
                    },
                    ...moduleVisitors(
                      context,
                      (node, source, runtime) => {
                        result.imports.push({
                          specifier:
                            typeof source?.value === "string"
                              ? source.value
                              : null,
                          line: node.loc.start.line,
                          runtime,
                        });
                      },
                      { includeTypes: true },
                    ),
                  };
                },
              },
            },
          },
        },
        rules: {
          "graph/collect": "error",
          "no-restricted-globals": ["error", ...ambientCapabilities],
        },
      },
    ],
    { filename: path.basename(filename) },
  );
  for (const message of messages) {
    (message.ruleId === "no-restricted-globals"
      ? result.capabilities
      : result.errors
    ).push({ line: message.line ?? 1, message: message.message });
  }
  return result;
}

function reportCapabilityOwners(graph, label, policies, report) {
  for (const [
    capability,
    { packagePattern, backendOnly, owners },
  ] of policies) {
    const ownerFiles = Object.keys(owners);
    const unused = new Set(ownerFiles);
    for (const [file, node] of graph) {
      const name = label(file);
      if (backendOnly && !isBackendFile(name)) continue;
      const uses = packagePattern
        ? node.edges.filter(
            ({ kind, specifier }) =>
              kind === "external" && packagePattern.test(specifier),
          )
        : node.globalUses.filter((use) => use.capability === capability);
      for (const { line, specifier } of uses) {
        if (Object.hasOwn(owners, name)) {
          unused.delete(name);
          continue;
        }
        const use = packagePattern
          ? `runtime import of ${specifier}`
          : `global ${capability} use`;
        const ownership = ownerFiles.length
          ? `is owned by ${ownerFiles.join(", ")}; call the owner's port instead, or`
          : "has no owners;";
        report(
          "capability-owner",
          [`${name}:${line}`],
          `${use} ${ownership} add this file to capabilityOwners in ${ownerTablePath} with a reviewed reason (${ownerGuide})`,
        );
      }
    }
    for (const name of unused)
      report(
        "capability-owner",
        [name],
        `stale owner for ${capability}: file is missing or no longer uses this capability; remove its entry from capabilityOwners in ${ownerTablePath} (${ownerGuide})`,
      );
  }
}

export function checkArchitecture(
  root,
  roles = backendRoles,
  ownerPolicy = capabilityOwners,
) {
  root = fs.realpathSync(root);
  const src = path.join(root, "src");
  const configPath = path.join(root, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error)
    throw new Error(
      ts.flattenDiagnosticMessageText(config.error.messageText, "\n"),
    );
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const configErrors = parsed.errors.filter((error) => error.code !== 18003);
  if (configErrors.length)
    throw new Error(
      configErrors
        .map((error) =>
          ts.flattenDiagnosticMessageText(error.messageText, "\n"),
        )
        .join("\n"),
    );
  const label = (file) => path.relative(src, file).split(path.sep).join("/");
  const files = ts.sys
    .readDirectory(src, [
      ".ts",
      ".tsx",
      ".js",
      ".jsx",
      ".mts",
      ".cts",
      ".mjs",
      ".cjs",
    ])
    .filter((file) => !/\.d\.[cm]?ts$/.test(file))
    .map((file) => fs.realpathSync(file))
    .sort();
  const graph = new Map();
  const policies = Object.entries(ownerPolicy);
  const globalPolicies = policies.filter(
    ([, policy]) => policy.globalReference,
  );
  const diagnostics = new Set();
  const report = (category, witness, detail) =>
    diagnostics.add(`${category}: ${witness.join(" -> ")}: ${detail}`);
  for (const file of files) {
    const node = collect(fs.readFileSync(file, "utf8"), file, globalPolicies);
    graph.set(file, node);
    for (const error of node.errors)
      report("analysis", [`${label(file)}:${error.line}`], error.message);
    node.ownershipEdges = node.imports.map((edge) => {
      if (edge.specifier === null) return { ...edge, kind: "opaque" };
      const resolved = ts.resolveModuleName(
        edge.specifier,
        file,
        parsed.options,
        ts.sys,
      ).resolvedModule;
      if (resolved && !resolved.isExternalLibraryImport) {
        const target = fs.realpathSync(resolved.resolvedFileName);
        if (
          !target.startsWith(`${src}${path.sep}`) ||
          /\.d\.[cm]?ts$/.test(target)
        )
          return { ...edge, kind: "unverified", target };
        return {
          ...edge,
          kind: codeExtension.test(target) ? "local" : "asset",
          target,
        };
      }
      if (
        edge.specifier.startsWith(".") ||
        edge.specifier.startsWith("@/") ||
        path.isAbsolute(edge.specifier)
      ) {
        const asset = path.resolve(path.dirname(file), edge.specifier);
        if (/\.(css|svg|png|jpg|webp)$/.test(asset) && fs.existsSync(asset))
          return { ...edge, kind: "asset", target: asset };
        report(
          "unresolved",
          [`${label(file)}:${edge.line}`, edge.specifier],
          "cannot resolve local dependency",
        );
        return { ...edge, kind: "unresolved" };
      }
      return { ...edge, kind: "external" };
    });
    node.edges = node.ownershipEdges.filter((edge) => edge.runtime);
  }
  reportCapabilityOwners(graph, label, policies, report);

  for (const [file] of graph) {
    const name = label(file);
    const role = roles[name];
    if (!role && !presentationModules.has(name))
      report(
        "layer-coverage",
        [name],
        "unclassified backend module; declare feature/layer in backend-roles.mjs",
      );
    if (!role) continue;
    if (!role.feature || !allowedLayers[role.layer]) {
      report("layer-coverage", [name], "invalid feature/layer classification");
      continue;
    }
    const inner = ["domain", "application"].includes(role.layer);
    const visited = new Set();
    function ownership(current, witness) {
      if (visited.has(current)) return;
      visited.add(current);
      const node = graph.get(current);
      if (inner)
        for (const capability of node?.capabilities ?? [])
          report(
            "layer-capability",
            [...witness, `${label(current)}:${capability.line}`],
            capability.message,
          );
      for (const edge of node?.ownershipEdges ?? []) {
        const targetName = edge.target
          ? label(edge.target)
          : (edge.specifier ?? "<nonliteral loader>");
        const next = [
          ...witness.slice(0, -1),
          `${label(current)}:${edge.line}`,
          targetName,
        ];
        const targetRole = roles[targetName];
        if (
          edge.kind === "local" &&
          targetRole &&
          allowedLayers[role.layer].includes(targetRole.layer)
        ) {
          if (inner) ownership(edge.target, next);
          continue;
        }
        if (
          edge.kind === "external" &&
          allowedExternalDependency(
            label(current),
            role.layer,
            edge.specifier,
            edge.runtime,
          )
        )
          continue;
        report(
          "layer-dependency",
          next,
          `${role.feature}/${role.layer} cannot depend on ${targetRole ? `${targetRole.feature}/${targetRole.layer}` : `${edge.kind} unclassified owner`}${edge.runtime ? "" : " (type-only)"}; depend on an inward feature contract/port`,
        );
      }
    }
    ownership(file, [name]);
  }

  for (const [rootFile, rootNode] of graph) {
    const name = label(rootFile);
    const math = name === mathRoot;
    const storage = name.startsWith("lib/db/");
    if (!(rootNode.client || storage || math)) continue;
    const visited = new Set();
    function walk(file, witness) {
      if (visited.has(file)) return;
      visited.add(file);
      const node = graph.get(file);
      if (!node) {
        report(
          "analysis",
          witness,
          "runtime module is outside the analyzed graph",
        );
        return;
      }
      if (math)
        for (const capability of node.capabilities)
          report(
            "math-capability",
            [...witness, `${label(file)}:${capability.line}`],
            capability.message,
          );
      for (const edge of node.edges) {
        const targetName = edge.target
          ? label(edge.target)
          : (edge.specifier ?? "<nonliteral loader>");
        const next = [
          ...witness.slice(0, -1),
          `${label(file)}:${edge.line}`,
          targetName,
        ];
        if (["opaque", "unverified", "unresolved"].includes(edge.kind)) {
          report(
            "opaque-dependency",
            next,
            "constrained closure requires statically resolved src runtime modules",
          );
          continue;
        }
        if (rootNode.client && serverOwner.test(targetName))
          report("client-server", next, "client reaches server owner");
        if (storage && aiOwner.test(targetName))
          report("storage-ai", next, "storage reaches AI owner");
        if (math && (edge.kind !== "local" || serverOwner.test(targetName)))
          report(
            "math-capability",
            next,
            "bounded math requires pure local helpers, not capability owners or opaque packages/assets",
          );
        if (edge.kind === "local") walk(edge.target, next);
      }
    }
    walk(rootFile, [name]);
  }

  const done = new Set();
  const active = new Set();
  function cycles(file, stack) {
    if (active.has(file)) {
      const start = stack.indexOf(file);
      report(
        "runtime-cycle",
        [...stack.slice(start), file].map(label),
        "runtime imports must be acyclic",
      );
      return;
    }
    if (done.has(file)) return;
    active.add(file);
    for (const edge of graph.get(file)?.edges ?? [])
      if (edge.kind === "local") cycles(edge.target, [...stack, file]);
    active.delete(file);
    done.add(file);
  }
  for (const file of graph.keys()) cycles(file, []);
  return { files: graph.size, diagnostics: [...diagnostics].sort() };
}
