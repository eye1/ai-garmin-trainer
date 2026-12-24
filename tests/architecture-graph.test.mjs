import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkArchitecture } from "../scripts/architecture-graph.mjs";
import { capabilityOwners } from "../scripts/architecture-policy.mjs";
import { backendRoles } from "../scripts/backend-roles.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function project(files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "architecture-"));
  roots.push(root);
  writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        moduleResolution: "bundler",
        module: "esnext",
        paths: { "@/*": ["./src/*"] },
        allowJs: true,
      },
    }),
  );
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, "src", name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}
function diagnostics(files) {
  return checkArchitecture(project(files), backendRoles, {})
    .diagnostics.filter((message) => !message.startsWith("layer-"))
    .join("\n");
}

const client = '"use client"; import "@/shared";';
const math = 'export { score } from "../pure";';

describe("runtime architecture graph", () => {
  it.each([
    "db/activity-repository",
    "garmin/connection",
    "garmin/importer",
    "env",
    "ai/providers",
  ])("rejects client transitive owner %s with witness", (owner) => {
    const output = diagnostics({
      "app/client.ts": client,
      "shared/index.ts": `export * from "../lib/${owner}.js";`,
      [`lib/${owner}.ts`]: "export const value = 1;",
    });
    expect(output).toContain(
      "client-server: app/client.ts:1 -> shared/index.ts:1 -> lib/",
    );
  });
  it.each([
    [
      "components/client.tsx",
      '"use client"; import "@/lib/db/activity-repository";',
      "lib/db/activity-repository.ts",
      "client-server",
      "client reaches server owner",
    ],
    [
      "lib/db/connection.ts",
      'import "../ai/providers";',
      "lib/ai/providers.ts",
      "storage-ai",
      "storage reaches AI owner",
    ],
  ])(
    "rejects a direct runtime boundary from %s",
    (file, code, target, rule, detail) => {
      expect(diagnostics({ [file]: code, [target]: "export {};" })).toContain(
        `${rule}: ${file}:1 -> ${target}: ${detail}`,
      );
    },
  );
  it.each([
    'import "ai";',
    'export * from "@ai-sdk/openai";',
    'import "./ai/providers";',
  ])("rejects transitive storage AI: %s", (code) => {
    expect(
      diagnostics({
        "lib/db/store.ts": 'import "../helper";',
        "lib/helper.ts": code,
        "lib/ai/providers.ts": "export {};",
      }),
    ).toContain("storage-ai");
  });
  it("allows route orchestration, pure diamonds, erased types and shadowed require", () => {
    expect(
      diagnostics({
        "app/client.tsx": client,
        "shared/index.ts":
          'export * from "../left"; export * from "../right"; import type { Row } from "../lib/db/store"; export type { Row };',
        "left.ts": 'export { value } from "./leaf";',
        "right.ts": 'export { value } from "./leaf";',
        "leaf.ts":
          'export const value = 1; export function local(require: (x: string) => void) { require("./missing"); }',
        "lib/db/store.ts":
          'export type Row = number; import { type Value } from "../../shared/types";',
        "shared/types.ts":
          'export type Value = number; export type { Row } from "../lib/db/store";',
        "app/api/route.ts":
          'import "../../lib/db/store"; import "../../lib/ai/providers";',
        "lib/ai/providers.ts": "export {};",
      }),
    ).toBe("");
  });
  it.each([
    'export * from "./b";',
    'import "./b";',
    'import("./b");',
    'require("./b");',
    'import b = require("./b");',
    'import { type Shape, value } from "./b"; void value;',
  ])("follows runtime syntax %s and reports cycles", (code) => {
    expect(
      diagnostics({ "a.ts": code, "b.ts": 'export * from "./a";' }),
    ).toContain("runtime-cycle: a.ts -> b.ts -> a.ts");
  });
  it("reports self cycles deterministically and sees changed files on rerun", () => {
    const root = project({ "a.ts": 'import "./a";' });
    expect(
      checkArchitecture(root, backendRoles, {}).diagnostics.find((line) =>
        line.startsWith("runtime-cycle:"),
      ),
    ).toContain("a.ts -> a.ts");
    writeFileSync(path.join(root, "src/a.ts"), "export {};");
    expect(
      checkArchitecture(root, backendRoles, {}).diagnostics.filter(
        (line) => !line.startsWith("layer-"),
      ),
    ).toEqual([]);
  });
  it("reports three-module cycles", () => {
    expect(
      diagnostics({
        "a.ts": 'import "./b";',
        "b.ts": 'import "./c";',
        "c.ts": 'import "./a";',
      }),
    ).toContain("runtime-cycle: a.ts -> b.ts -> c.ts -> a.ts");
  });

  it("rejects unresolved imports even outside constrained roots", () => {
    expect(
      diagnostics({ "app/api/route.ts": 'import "./missing";' }),
    ).toContain("unresolved");
  });
  it.each(["import(target);", "require(target);"])(
    "fails closed for indirect opaque loaders %s",
    (code) => {
      expect(
        diagnostics({
          "app/client.ts": client,
          "shared.ts": `const target = './x'; ${code}`,
        }),
      ).toContain("opaque-dependency");
    },
  );
  it("fails on syntax errors rather than dropping edges", () => {
    expect(diagnostics({ "bad.ts": "export const = ;" })).toContain("analysis");
  });
});

describe("type-inclusive backend ownership", () => {
  function layers(files, roles = backendRoles) {
    return checkArchitecture(project(files), roles, {}).diagnostics.join("\n");
  }
  it("accepts feature contracts, cross-feature applications, adapters and composition", () => {
    expect(
      layers({
        "app/api/activities/route.ts": 'import "@/lib/local-data/composition";',
        "lib/local-data/composition.ts": 'import "./application";',
        "lib/profile/composition.ts":
          'import "./application"; import "../db/profile-repository";',
        "lib/profile/application.ts":
          'import type { Profile } from "./contracts"; import "../local-data/application";',
        "lib/profile/contracts.ts": "export type Profile = string;",
        "lib/local-data/application.ts": "export {};",
        "lib/db/profile-repository.ts":
          'import type { Profile } from "../profile/contracts";',
      }),
    ).toBe("");
  });
  it.each([
    'import "../db/connection";',
    'import type { Row } from "../db/connection";',
    'import { type Row } from "../db/connection";',
    'import { type Row, value } from "../db/connection";',
    'export type { Row } from "../db/connection";',
    'export type * from "../db/connection";',
    'export * from "../db/connection";',
    'type Row = import("../db/connection").Row;',
    'import db = require("../db/connection");',
    'import type db = require("../db/connection");',
    'import("../db/connection");',
    'require("../db/connection");',
  ])("rejects runtime/erased ownership syntax %s", (source) => {
    const output = layers({
      "lib/profile/application.ts": source,
      "lib/db/connection.ts":
        "export type Row = number; export const value = 1;",
    });
    expect(output).toContain(
      "layer-dependency: lib/profile/application.ts:1 -> lib/db/connection.ts:",
    );
    expect(output).toContain(
      "profile/application cannot depend on storage/adapter",
    );
  });
  it("follows aliases and erased barrels with a deterministic full witness", () => {
    const files = {
      "lib/profile/application.ts":
        'import type { Row } from "@/lib/profile/contracts";',
      "lib/profile/contracts.ts":
        'export type { Row } from "../db/connection";',
      "lib/db/connection.ts": "export type Row = number;",
    };
    const output = layers(files);
    expect(output).toContain(
      "lib/profile/application.ts:1 -> lib/profile/contracts.ts:1 -> lib/db/connection.ts",
    );
    expect(output).toContain("(type-only)");
    expect(layers(files)).toBe(output);
  });
  it.each([
    ["lib/profile/contracts.ts", 'import "./application";'],
    ["lib/profile/application.ts", 'import "./composition";'],
    ["lib/db/profile-repository.ts", 'import "../profile/composition";'],
    ["lib/profile/composition.ts", 'import "../../app/api/profile/route";'],
    ["app/api/activities/route.ts", 'import "@/lib/db/activity-repository";'],
    ["lib/ai/math-analysis.ts", 'import type { Row } from "./sql-analysis";'],
  ])("rejects reverse ownership from %s", (source, code) => {
    expect(
      layers({
        "lib/profile/contracts.ts": "export {};",
        "lib/profile/application.ts": "export {};",
        "lib/profile/composition.ts": "export {};",
        "lib/db/profile-repository.ts": "export {};",
        "lib/db/activity-repository.ts": "export {};",
        "app/api/profile/route.ts": "export {};",
        "lib/ai/sql-analysis.ts": "export type Row = number;",
        [source]: code,
      }),
    ).toContain(`layer-dependency: ${source}:1 ->`);
  });
  it.each([
    'import "ai";',
    'import type { LanguageModel } from "ai";',
    'import type { Model } from "@ai-sdk/openai";',
    'import type { Database } from "better-sqlite3";',
    'import "node:fs";',
    'import("node:fs");',
    'require("node:fs");',
    'import fs = require("node:fs");',
    'import "next/server";',
    'import type { NextRequest } from "next/server";',
    'import "zod";',
    "import(name);",
    "require(name);",
    'import "./missing";',
  ])("fails closed for opaque/unapproved dependencies %s", (source) => {
    const output = layers({ "lib/profile/application.ts": source });
    expect(output).toContain(
      "layer-dependency: lib/profile/application.ts:1 ->",
    );
    expect(output).toContain("depend on an inward feature contract/port");
  });
  it.each([
    'import "better-sqlite3";',
    'import "@ai-sdk/openai";',
    'import "ai";',
    'import type { LanguageModel } from "ai";',
    'import type { Database } from "better-sqlite3";',
  ])("rejects HTTP bypassing feature composition with %s", (source) => {
    expect(layers({ "app/api/profile/route.ts": source })).toContain(
      "layer-dependency:",
    );
  });
  it("accepts framework transport in delivery", () => {
    expect(
      layers({
        "app/api/chat/route.ts": 'import "next/server";',
      }),
    ).toBe("");
  });
  it("accepts only the existing neutral schema owners, not arbitrary Zod wrappers", () => {
    expect(
      layers({
        "lib/ai/tool-contracts.ts":
          'import { z } from "zod"; export const schema = z.string();',
      }),
    ).toBe("");
  });
  it.each([
    "process.env",
    "fetch('/')",
    "globalThis.fetch",
    "XMLHttpRequest",
    "require",
    "eval('1')",
    "Function('')",
  ])("rejects inner ambient capabilities %s", (expression) => {
    expect(
      layers({
        "lib/profile/contracts.ts": `export const value = ${expression};`,
      }),
    ).toContain("layer-capability:");
  });
  it("permits lexical shadows and type-only inward cycles without creating runtime cycles", () => {
    expect(
      layers({
        "lib/profile/contracts.ts":
          'export type { A } from "../chat/contracts"; export type B = number; export function f(fetch: number) { return fetch; }',
        "lib/chat/contracts.ts":
          'export type { B } from "../profile/contracts"; export type A = number;',
      }),
    ).toBe("");
  });
  it.each([
    "lib/profile/new-helper.ts",
    "server.ts",
    "app/new-backend-helper.ts",
    "lib/new-feature/application.ts",
    "app/api/new/route.ts",
  ])("requires classification of %s even when unreachable", (name) => {
    expect(layers({ [name]: "export {};" })).toContain(
      `layer-coverage: ${name}: unclassified backend module; declare feature/layer in backend-roles.mjs`,
    );
  });
  it("cannot launder a dependency through an unclassified helper outside backend folders", () => {
    expect(
      layers({
        "lib/profile/application.ts": 'import "../../shared";',
        "shared.ts": 'import "./lib/db/connection";',
        "lib/db/connection.ts": "export {};",
      }),
    ).toContain("layer-dependency: lib/profile/application.ts:1 -> shared.ts");
  });
  it("checks classified transitive helper capabilities, including erased imports", () => {
    expect(
      layers(
        {
          "lib/profile/application.ts":
            'import type { T } from "../../helper";',
          "helper.ts": 'export type T = string; fetch("/");',
        },
        {
          ...backendRoles,
          "helper.ts": { feature: "profile", layer: "domain" },
        },
      ),
    ).toContain("layer-capability: lib/profile/application.ts:1 -> helper.ts");
  });
});

describe("capability owners", () => {
  const outsider = "lib/example.ts";
  const roles = {
    ...backendRoles,
    [outsider]: { feature: "example", layer: "adapter" },
    "lib/locals.ts": { feature: "example", layer: "adapter" },
  };

  function check(files, policy) {
    return checkArchitecture(project(files), roles, policy).diagnostics;
  }

  it.each([
    [
      "better-sqlite3",
      "lib/db/connection.ts",
      'import "better-sqlite3";',
      "runtime import of better-sqlite3",
    ],
    [
      "drizzle-orm",
      "lib/db/schema.ts",
      'import "drizzle-orm/sqlite-core";',
      "runtime import of drizzle-orm/sqlite-core",
    ],
    [
      "@ai-sdk/*",
      "lib/ai/providers.ts",
      'import("@ai-sdk/openai");',
      "runtime import of @ai-sdk/openai",
    ],
    [
      "ai",
      "lib/ai/provider-generation.ts",
      'export * from "ai";',
      "runtime import of ai",
    ],
    [
      "fit-file-parser",
      "lib/garmin/official-fit.ts",
      'import decoder = require("fit-file-parser");',
      "runtime import of fit-file-parser",
    ],
    [
      "@resvg/resvg-wasm",
      "lib/local-data/activity-image-renderer.ts",
      'require("@resvg/resvg-wasm");',
      "runtime import of @resvg/resvg-wasm",
    ],
    [
      "child_process",
      "lib/db/writer-ownership.ts",
      'import "node:child_process";',
      "runtime import of node:child_process",
    ],
    [
      "node:fs",
      "lib/db/local-path.ts",
      'import "node:fs";',
      "runtime import of node:fs",
    ],
    [
      "node:fs",
      "lib/local-data/activity-image-renderer.ts",
      'import "fs/promises";',
      "runtime import of fs/promises",
    ],
    [
      "raw network",
      "lib/ai/chatgpt-connection.ts",
      'import "node:http";',
      "runtime import of node:http",
    ],
    [
      "fetch",
      "lib/ai/providers.ts",
      "const transport = fetch;",
      "global fetch use",
    ],
    [
      "process.env",
      "lib/env.ts",
      "const env = process.env;",
      "global process.env use",
    ],
  ])(
    "rejects %s outside a reviewed owner, but accepts it in that owner",
    (name, owner, source, use) => {
      const rule = capabilityOwners[name];
      const reason = rule.owners[owner];
      expect(reason).toEqual(expect.any(String));
      const policy = { [name]: { ...rule, owners: { [owner]: reason } } };
      expect(check({ [owner]: source }, policy)).toEqual([]);
      expect(
        check({ [owner]: source, [outsider]: `\n${source}` }, policy),
      ).toEqual([
        `capability-owner: ${outsider}:2: ${use} is owned by ${owner}; call the owner's port instead, or add this file to capabilityOwners in scripts/architecture-policy.mjs with a reviewed reason (docs/project-guardrails.md#capability-owners)`,
      ]);
    },
  );

  const noOwners = Object.fromEntries(
    Object.entries(capabilityOwners).map(([name, rule]) => [
      name,
      { ...rule, owners: {} },
    ]),
  );

  it.each([
    "drizzle-orm",
    "child_process",
    "undici",
    "fs",
    "node:fs/promises",
    ...["http", "https", "http2", "net", "tls", "dgram"].flatMap((name) => [
      name,
      `node:${name}`,
    ]),
  ])("recognizes additional package spelling %s", (specifier) => {
    expect(check({ [outsider]: `import "${specifier}";` }, noOwners)).toEqual([
      expect.stringContaining(
        `capability-owner: ${outsider}:1: runtime import of ${specifier}`,
      ),
    ]);
  });

  it.each([
    ["globalThis.fetch('/');", "fetch"],
    ["global.fetch('/');", "fetch"],
    ['globalThis["fetch"]("/");', "fetch"],
    ["typeof fetch;", "fetch"],
    ["const options = { fetch };", "fetch"],
    ["process?.env;", "process.env"],
    ['process["env"];', "process.env"],
    ["const { env } = process;", "process.env"],
    ['let config; ({ ["env"]: config } = process);', "process.env"],
  ])("recognizes direct value usage %s", (source, capability) => {
    expect(check({ [outsider]: source }, noOwners)).toEqual([
      expect.stringContaining(
        `capability-owner: ${outsider}:1: global ${capability} use`,
      ),
    ]);
  });

  it("checks fetch in HTTP routes and process.env and packages outside backend files", () => {
    const clientFile = "app/dashboard/page.tsx";
    expect(
      check(
        {
          "app/api/chat/route.ts": "fetch('/');",
          [clientFile]:
            '"use client"; fetch("/");\nprocess.env;\nimport "fit-file-parser";',
        },
        noOwners,
      ).filter((line) => line.startsWith("capability-owner:")),
    ).toEqual([
      expect.stringContaining("app/api/chat/route.ts:1: global fetch use"),
      expect.stringContaining(`${clientFile}:2: global process.env use`),
      expect.stringContaining(
        `${clientFile}:3: runtime import of fit-file-parser`,
      ),
    ]);
  });

  it.each([
    'import type Database from "better-sqlite3";',
    'import { type Model } from "@ai-sdk/openai";',
    'export type * from "drizzle-orm";',
    'export { type UIMessage } from "ai";',
    'type Image = import("@resvg/resvg-wasm").Resvg;',
    'import type sqlite = require("better-sqlite3");',
    "type F = typeof fetch; type G = typeof globalThis.fetch; type P = typeof process.env;",
    "const deps = { fetch: () => 1 }; deps.fetch();",
    "process.pid; process.platform; const { cwd } = process; process[dynamicKey];",
    'function local(fetch, process, global, globalThis, require) { fetch(); process.env; const { env } = process; global.fetch(); globalThis.fetch(); require("ai"); }',
    "const fetch = () => 1; const process = { env: {} }; fetch(); process.env;",
    'import { fetch, process } from "./locals"; fetch(); process.env;',
    'import "ai-tools"; import "drizzle-orm-extra"; import "fs-extra";',
    'import type { Stats } from "node:fs";',
  ])(
    "does not claim erased, shadowed or unrelated capability syntax: %s",
    (source) => {
      expect(
        check(
          {
            [outsider]: source,
            "lib/locals.ts":
              "export const fetch = () => 1; export const process = { env: {} };",
          },
          noOwners,
        ),
      ).toEqual([]);
    },
  );

  it("reports removed owners and owners with only erased usage as stale", () => {
    const policy = {
      ai: {
        ...capabilityOwners.ai,
        owners: {
          [outsider]: "Was an SDK caller.",
          "lib/missing.ts": "Was also an SDK caller.",
        },
      },
    };
    expect(
      check({ [outsider]: 'import type { UIMessage } from "ai";' }, policy),
    ).toEqual([
      expect.stringContaining(
        `capability-owner: ${outsider}: stale owner for ai`,
      ),
      expect.stringContaining(
        "capability-owner: lib/missing.ts: stale owner for ai",
      ),
    ]);
  });

  it("keeps independent layer restrictions even in a listed owner", () => {
    const file = "lib/profile/contracts.ts";
    const policy = {
      fetch: {
        ...capabilityOwners.fetch,
        owners: { [file]: "Fixture owner." },
      },
    };
    expect(check({ [file]: "fetch('/');" }, policy)).toEqual([
      expect.stringContaining(`layer-capability: ${file} -> ${file}:1:`),
    ]);
  });
});

describe("bounded math pure local closure", () => {
  it("follows literal lazy helpers but erases type-only lazy references", () => {
    expect(
      diagnostics({
        "lib/ai/math-analysis.ts":
          'export const score = () => import("../pure"); export type Row = import("../db/store").Row;',
        "lib/pure.ts": "export const value = 1;",
        "lib/db/store.ts": "export type Row = number;",
      }),
    ).toBe("");
  });

  it("accepts multiple pure helpers, local shadowing and erased imports", () => {
    expect(
      diagnostics({
        "lib/ai/math-analysis.ts": math,
        "lib/pure.ts":
          'export { score } from "./leaf"; import type { Row } from "./db/store";',
        "lib/leaf.ts":
          "export function score(fetch: number, process: number) { return Math.abs(fetch) + process; }",
        "lib/db/store.ts": "export type Row = number;",
      }),
    ).toBe("");
  });
  it.each([
    "node:fs",
    "node:child_process",
    "node:http",
    "better-sqlite3",
    "some-pure-package",
  ])("rejects opaque package %s", (specifier) => {
    expect(
      diagnostics({
        "lib/ai/math-analysis.ts": math,
        "lib/pure.ts": `export * from "${specifier}";`,
      }),
    ).toContain("math-capability");
  });
  it.each([
    "process.env",
    "fetch('/')",
    "globalThis.fetch",
    "global",
    "window",
    "document",
    "XMLHttpRequest",
    "WebSocket",
    "eval('1')",
    "Function('return 1')",
  ])("rejects ambient capability %s in reachable helpers", (expression) => {
    expect(
      diagnostics({
        "lib/ai/math-analysis.ts": math,
        "lib/pure.ts": `export const score = ${expression};`,
      }),
    ).toContain("math-capability");
  });
  it.each([
    'import "./db/store";',
    'import("./garmin/connection");',
    'require("node:fs");',
    "import(target);",
  ])("rejects indirect math capability %s", (code) => {
    expect(
      diagnostics({
        "lib/ai/math-analysis.ts": math,
        "lib/pure.ts": code,
        "lib/db/store.ts": "export {};",
        "lib/garmin/connection.ts": "export {};",
      }),
    ).toMatch(/math-capability|opaque-dependency/);
  });
  it("does not apply math ambient restrictions to unrelated modules", () => {
    expect(
      diagnostics({
        "lib/ai/math-analysis.ts": "export const value = 1;",
        "lib/other.ts": "fetch('/');",
      }),
    ).toBe("");
  });
});
