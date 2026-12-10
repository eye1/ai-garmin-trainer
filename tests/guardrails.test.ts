import { ESLint } from "eslint";
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { integrationTimeoutMs } from "./test-timeouts";

const clientFile = "src/app/eslint-guardrail-probe.tsx";
const backendProbe = "src/lib/db/eslint-guardrail-probe.ts";
const componentProbe = "src/components/eslint-guardrail-probe.tsx";
const libraryProbe = "src/lib/eslint-guardrail-probe.ts";
const testProbe = "tests/eslint-guardrail-probe.ts";
const scriptProbe = "scripts/eslint-guardrail-probe.ts";
const probeFiles = [
  clientFile,
  backendProbe,
  componentProbe,
  libraryProbe,
  testProbe,
  scriptProbe,
];
for (const file of probeFiles) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "export {};\n", { flag: "wx" });
}
afterAll(() => {
  for (const file of probeFiles) unlinkSync(file);
  vi.unstubAllEnvs();
});

const eslint = new ESLint({
  overrideConfig: {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      parserOptions: { disallowAutomaticSingleRunInference: true },
    },
  },
});
async function messages(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  expect(result.fatalErrorCount).toBe(0);
  return result.messages;
}
async function rules(code: string, filePath: string) {
  return (await messages(code, filePath)).map((message) => message.ruleId);
}

const storageFile = "src/lib/db/connection.ts";
const mathFile = "src/lib/ai/math-analysis.ts";
const boundary = "architecture/boundaries";

beforeAll(async () => {
  vi.stubEnv("CI", "true");
  expect(await rules("export {};", clientFile)).toEqual([]);
}, integrationTimeoutMs);

describe("direct architecture boundaries", () => {
  it.each([
    'import { value } from "@/lib/db/activity-repository"; void value;',
    'import { value } from "../lib/db/activity-repository"; void value;',
    'import { value } from "@/lib/garmin/connection"; void value;',
    'export { value } from "@/lib/garmin/importer";',
    'export * from "@/lib/env";',
    'void import("@/lib/ai/providers");',
    'void require("../lib/db/activity-repository");',
    'import database = require("@/lib/db/activity-repository"); void database;',
    'const target = "@/lib/db/activity-repository"; void import(target);',
  ])("rejects client server dependency: %s", async (code) => {
    expect(await rules(`"use client"; ${code}`, clientFile)).toContain(
      boundary,
    );
  });

  it.each([
    'import type { Value } from "@/lib/db/activity-repository"; export type Result = Value;',
    'import { type Value } from "@/lib/db/activity-repository"; export type Result = Value;',
    'export type { Value } from "@/lib/db/activity-repository";',
    'import { progress } from "@/lib/ai/trainer-progress"; void progress;',
    'import { normalize } from "@/lib/garmin/normalize"; void normalize;',
    'function example(require: (name: string) => void) { require("@/lib/db/activity-repository"); } void example;',
  ])(
    "allows client shared/type-only and shadowed loader cases: %s",
    async (code) => {
      expect(await rules(`"use client"; ${code}`, clientFile)).not.toContain(
        boundary,
      );
    },
  );

  it("allows server route orchestration and applies client directives outside app", async () => {
    const code =
      'import { getDb } from "@/lib/db/activity-repository"; void getDb;';
    expect(await rules(code, "src/app/api/summary/route.ts")).toContain(
      boundary,
    );
    expect(
      await rules(
        'import { importSummary } from "@/lib/local-data/composition"; void importSummary;',
        "src/app/api/summary/route.ts",
      ),
    ).not.toContain(boundary);
    expect(await rules(`"use client"; ${code}`, componentProbe)).toContain(
      boundary,
    );
  });

  it.each([
    'import { context } from "../ai/context"; void context;',
    'export * from "@/lib/ai/providers";',
    'void import("@ai-sdk/openai");',
    'void require("ai");',
  ])("rejects storage AI execution: %s", async (code) => {
    expect(await rules(code, storageFile)).toContain(boundary);
  });

  it.each([
    'import type { TrainerProfile } from "../ai/context"; export type Profile = TrainerProfile;',
    'import { normalize } from "../garmin/normalize"; void normalize;',
    'import Database from "better-sqlite3"; void Database;',
  ])("allows storage contracts and owned persistence: %s", async (code) => {
    expect(await rules(code, storageFile)).not.toContain(boundary);
  });

  it("leaves local math imports to the transitive graph gate", async () => {
    expect(
      await rules(
        'import { score } from "./pure-helper"; void score;',
        mathFile,
      ),
    ).not.toContain(boundary);
  });

  it.each([
    "process.env",
    "globalThis.fetch",
    "fetch",
    "Function",
    "eval",
    "window",
    "WebSocket",
  ])("rejects ambient math capability %s", async (code) => {
    expect(await rules(`void ${code};`, mathFile)).toContain(
      "no-restricted-globals",
    );
  });

  it("allows pure math, erased SQL row types and local shadowing", async () => {
    expect(
      await rules(
        'import type { AnalysisRow } from "./analytics/contracts"; export function score(row: AnalysisRow, fetch: number) { return Math.abs(fetch) + Number(row.value); }',
        mathFile,
      ),
    ).toEqual([]);
  });
});

describe("feature ownership editor feedback", () => {
  it.each([
    'import type { Database } from "better-sqlite3"; export type Store = Database;',
    'export type { AppEnv } from "../env";',
    'export { trainerProfile } from "./composition";',
    'export type Store = import("../db/connection");',
    "export const load = () => import(name);",
  ])("rejects inward dependency %s", async (code) => {
    expect(await rules(code, "src/lib/profile/application.ts")).toContain(
      boundary,
    );
  });
  it("requires a role for new backend helpers", async () => {
    expect(await rules("export {};", backendProbe)).toContain(boundary);
  });
});

describe("typed async enforcement", () => {
  it("checks successive overlays with imported types under CI", async () => {
    expect(process.env.CI).toBe("true");
    const importedPromise =
      'import { readFile } from "node:fs/promises"; readFile("not-executed.txt");';
    const handledPromise =
      'import { readFile } from "node:fs/promises"; export async function read() { return await readFile("not-executed.txt"); }';
    for (const code of [importedPromise, handledPromise, importedPromise]) {
      const found = await rules(code, scriptProbe);
      if (code === handledPromise) expect(found).toEqual([]);
      else expect(found).toContain("@typescript-eslint/no-floating-promises");
    }
  });

  it.each([clientFile, testProbe, scriptProbe])(
    "uses real types in %s",
    async (file) => {
      for (const code of ["Promise.resolve(1);", "void Promise.resolve(1);"]) {
        expect(await rules(code, file)).toContain(
          "@typescript-eslint/no-floating-promises",
        );
      }
      expect(
        await rules(
          "[1].forEach(async () => { await Promise.resolve(); });",
          file,
        ),
      ).toContain("@typescript-eslint/no-misused-promises");
      expect(
        await rules("if (Promise.resolve(true)) console.log('bad');", file),
      ).toContain("@typescript-eslint/no-misused-promises");
      expect(
        await rules("export async function value() { await 1; }", file),
      ).toContain("@typescript-eslint/await-thenable");
      expect(
        await rules(
          "export async function value() { await Promise.resolve(1); return Promise.resolve(2); } Promise.resolve().catch((error: unknown) => console.error(error));",
          file,
        ),
      ).toEqual([]);
    },
  );

  it("recognizes fetch promises and genuine thenables", async () => {
    expect(await rules('fetch("/api/profile");', clientFile)).toContain(
      "@typescript-eslint/no-floating-promises",
    );
    expect(
      await rules(
        "declare const work: PromiseLike<number>; export async function value() { return await work; }",
        scriptProbe,
      ),
    ).toEqual([]);
  });

  it("checks JSX callbacks and allows synchronous handled adapters", async () => {
    expect(
      await rules(
        "export const view = <button onClick={async () => { await Promise.resolve(); }} />;",
        clientFile,
      ),
    ).toContain("@typescript-eslint/no-misused-promises");
    expect(
      await rules(
        "export const view = <button onClick={() => { Promise.resolve().catch((error: unknown) => console.error(error)); }} />;",
        clientFile,
      ),
    ).toEqual([]);
  });

  it("closes concise-arrow void promise erasure without banning synchronous void", async () => {
    expect(
      await rules(
        "export const callback = () => void Promise.resolve();",
        clientFile,
      ),
    ).toContain("async/no-void-promise");
    expect(
      await rules(
        "export const callback = () => void ({ then: 1 });",
        clientFile,
      ),
    ).toEqual([]);
  });

  it("keeps JavaScript untyped", async () => {
    expect(
      await rules("Promise.resolve();", "scripts/probe.mjs"),
    ).not.toContain("@typescript-eslint/no-floating-promises");
  });
});

describe("handled rejections", () => {
  const rule = "async/no-discarded-rejection";
  const reason = "The caller receives this failure and later work still runs";
  it.each([
    "Promise.resolve().catch(() => undefined);",
    "Promise.resolve().catch(() => void 0);",
    "Promise.resolve().catch(() => {});",
    "Promise.resolve()['catch'](function () { return undefined; });",
    "Promise.resolve().catch(() => { /* no handling */ });",
    "Promise.resolve().then(undefined, () => { /* no handling */ });",
    "try { throw new Error(); } catch { /* no handling */ }",
    "try { throw new Error(); } catch { return; }",
    "const ignore = () => undefined; Promise.resolve().catch(ignore);",
    "const ignore = () => { return; }; Promise.resolve().then(undefined, ignore);",
    "function ignore() {} Promise.resolve().catch(ignore);",
    "export async function f() { await Promise.resolve().catch(() => null); }",
    "export async function f() { try { await Promise.resolve(); } catch { ignore(); } function ignore() {} }",
  ])("rejects %s with a fix and documentation link", async (code) => {
    expect(await messages(code, testProbe)).toContainEqual(
      expect.objectContaining({
        ruleId: rule,
        message: expect.stringMatching(
          /acceptFailure.*#typed-asynchronous-work/,
        ),
      }),
    );
  });

  it("rejects an exported or imported handler that only discards", async () => {
    mkdirSync("src/lib", { recursive: true });
    const helper = "src/lib/eslint-guardrail-noop.ts";
    writeFileSync(helper, "export function ignore() {}\n", { flag: "wx" });
    try {
      expect(
        await rules(
          'import { ignore } from "@/lib/eslint-guardrail-noop"; Promise.resolve().catch(ignore);',
          libraryProbe,
        ),
      ).toContain(rule);
    } finally {
      unlinkSync(helper);
    }
  });

  it.each([
    `export const run = () => Promise.resolve().catch((error: unknown) => acceptFailure("${reason}", error));`,
    `export function run() { try { return 1; } catch (error) { acceptFailure("${reason}", error); } }`,
  ])("allows a reasoned accepted failure: %s", async (code) => {
    expect(
      await rules(
        `import { acceptFailure } from "@/lib/diagnostics/accepted-failure"; ${code}`,
        libraryProbe,
      ),
    ).not.toContain(rule);
  });

  it.each([
    'acceptFailure("ignored", error)',
    'acceptFailure("short reason", error)',
    `acceptFailure("${reason}", new Error("other"))`,
    `acceptFailure("${reason}")`,
    "acceptFailure(reasonText, error)",
  ])("rejects a weak or detached accepted failure: %s", async (call) => {
    const code = `import { acceptFailure } from "@/lib/diagnostics/accepted-failure"; declare const reasonText: string; export function run() { try { return 1; } catch (error) { ${call}; } }`;
    expect(await rules(code, libraryProbe)).toContain(rule);
  });

  it("rejects a handler named acceptFailure that is itself a no-op and a bare reference", async () => {
    expect(
      await rules(
        `function acceptFailure(reason: string, error: unknown) {} export function run() { try { return 1; } catch (error) { acceptFailure("${reason}", error); } }`,
        libraryProbe,
      ),
    ).toContain(rule);
    expect(
      await rules(
        'import { acceptFailure } from "@/lib/diagnostics/accepted-failure"; Promise.resolve().catch(acceptFailure);',
        libraryProbe,
      ),
    ).toContain(rule);
  });

  it.each([
    "export const value = () => Promise.resolve(1).catch(() => null);",
    "Promise.resolve().catch((error: unknown) => console.error(error));",
    "Promise.resolve().then(() => {}, (error: unknown) => console.error(error));",
    "export function read() { try { return JSON.parse('{}'); } catch { return null; } }",
  ])("allows handling or an explicit fallback: %s", async (code) => {
    expect(await rules(code, testProbe)).not.toContain(rule);
  });

  it("also checks untyped JavaScript, including a local named no-op", async () => {
    for (const code of [
      "Promise.resolve().catch(() => {});",
      "const ignore = () => undefined; Promise.resolve().catch(ignore);",
    ])
      expect(await rules(code, "scripts/probe.mjs")).toContain(rule);
  });
});

describe("blocking lint routing", () => {
  it("activates SonarJS, Next, React hooks and TypeScript rules", async () => {
    expect(
      await rules(
        "export function sign(value: number) { if (value > 0) return 1; else if (value > 0) return 2; return 0; }",
        libraryProbe,
      ),
    ).toContain("sonarjs/no-identical-conditions");
    expect(await rules("export const value: any = 1;", testProbe)).toContain(
      "@typescript-eslint/no-explicit-any",
    );
    expect(await rules("export const module = {};", scriptProbe)).toContain(
      "@next/next/no-assign-module-variable",
    );
    expect(
      await rules(
        'import { useState } from "react"; export function Probe({ enabled }: { enabled: boolean }) { if (enabled) useState(0); return null; }',
        clientFile,
      ),
    ).toContain("react-hooks/rules-of-hooks");
  });

  it.each([
    ".next/probe.ts",
    "data/probe.ts",
    ".garmin-token/probe.ts",
    ".garmin-mcp/probe.ts",
    "next-env.d.ts",
  ])("does not inspect generated/local material: %s", async (file) => {
    expect(await eslint.isPathIgnored(file)).toBe(true);
  });
});
