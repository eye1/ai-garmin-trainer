import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Keeps the closed ordinary observation keys of `src-tauri/debug/smoke.js` equal to the
 * exact-key lists that `src-tauri/src/dev_bridge.rs` `safe_result` admits, in both
 * directions. Static and build-free: a key added on one side only fails here, naming the
 * command and key. Any spread, computed key or unresolved list fails loudly, never passes.
 */

const smokeSource = readFileSync("src-tauri/debug/smoke.js", "utf8");
const bridgeSource = readFileSync("src-tauri/src/dev_bridge.rs", "utf8");

/** Bridge command arm name -> smoke.js function whose top-level return is the observation. */
const observations: Record<string, string> = {
  Conversation: "conversationObservation",
  Memory: "memoryObservation",
  Tables: "tablesAction",
  Composer: "composerObservation",
  WeeklyKpis: "weeklyKpiObservation",
  TitleMemory: "titleMemoryObservation",
  ActivityLabels: "labelsObservation",
  SnowRuns: "snowObservation",
  Terrain: "terrainObservation",
};

/** Nested object property of a top-level observation, checked against the bridge arm. */
const nestedProperties: Record<string, string> = {
  historyGeometry: "Conversation",
};

type Keys = Set<string>;
type Observed = { top: Keys; nested: Record<string, Keys> };

function quoted(text: string): string[] {
  return [...text.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

/** The text of one `Command::<name>` arm of `safe_result`, up to the next arm. */
function rustArm(name: string): string {
  const start = bridgeSource.search(
    new RegExp(`^ {8}Command::${name}\\b`, "m"),
  );
  if (start < 0)
    throw new Error(`dev_bridge.rs arm Command::${name} not found`);
  const rest = bridgeSource.slice(start + 1);
  const next = rest.search(/^ {8}Command::/m);
  return bridgeSource.slice(start, next < 0 ? undefined : start + 1 + next);
}

/** Exact keys one bridge arm admits: top-level keys and nested geometry keys by property. */
function bridgeKeys(name: string): Observed {
  const arm = rustArm(name);
  const lists = new Map<string, string[]>();
  for (const match of arm.matchAll(/let (\w+) = \[([^\]]*)\];/g))
    lists.set(match[1], quoted(match[2]));
  const base = arm.match(/let mut keys = vec!\[([^\]]*)\];/);
  if (!base) throw new Error(`dev_bridge.rs Command::${name} has no keys vec`);
  const top: Keys = new Set(quoted(base[1]));
  for (const match of arm.matchAll(/keys\.extend\((\w+)\)/g)) {
    const list = lists.get(match[1]);
    if (!list)
      throw new Error(
        `dev_bridge.rs Command::${name} unresolved list ${match[1]}`,
      );
    list.forEach((key) => top.add(key));
  }
  for (const match of arm.matchAll(/keys\.push\("([^"]+)"\)/g))
    top.add(match[1]);

  const nestedVars = new Map<string, string>();
  for (const match of arm.matchAll(/let (\w+) = &value\["(\w+)"\];/g))
    nestedVars.set(match[1], match[2]);
  const nested: Record<string, Keys> = {};
  for (const match of arm.matchAll(/exact_keys\((\w+), &\[([^\]]*)\]\)/g)) {
    if (match[1] === "value") continue;
    const property = nestedVars.get(match[1]);
    if (!property)
      throw new Error(
        `dev_bridge.rs Command::${name} unresolved nested ${match[1]}`,
      );
    nested[property] = new Set(quoted(match[2]));
  }
  return { top, nested };
}

function parseSmoke(): ts.SourceFile {
  return ts.createSourceFile(
    "smoke.js",
    smokeSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
}

function smokeFunction(
  file: ts.SourceFile,
  name: string,
): ts.FunctionLikeDeclaration {
  let found: ts.FunctionLikeDeclaration | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name)
      found = node;
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (!found) throw new Error(`smoke.js function ${name} not found`);
  return found;
}

/** Object literals returned at a function's own level; nested functions are skipped. */
function ownReturns(
  node: ts.FunctionLikeDeclaration,
): ts.ObjectLiteralExpression[] {
  const returns: ts.ObjectLiteralExpression[] = [];
  const walk = (child: ts.Node): void => {
    if (ts.isFunctionLike(child)) return;
    if (ts.isReturnStatement(child) && child.expression) {
      let expression: ts.Expression = child.expression;
      while (ts.isParenthesizedExpression(expression))
        expression = expression.expression;
      if (ts.isObjectLiteralExpression(expression)) returns.push(expression);
    }
    ts.forEachChild(child, walk);
  };
  if (node.body) ts.forEachChild(node.body, walk);
  return returns;
}

/** Keys of a literal object; spreads, methods and computed keys fail loudly. */
function literalKeys(object: ts.ObjectLiteralExpression, label: string): Keys {
  const keys: Keys = new Set();
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property) || ts.isMethodDeclaration(property))
      throw new Error(
        `smoke.js ${label} has a spread or method; keys are not static`,
      );
    if (!property.name || ts.isComputedPropertyName(property.name))
      throw new Error(
        `smoke.js ${label} has a computed key; keys are not static`,
      );
    keys.add(property.name.getText());
  }
  return keys;
}

/** Keys of an immediately-invoked nested object property, such as historyGeometry. */
function nestedObservationKeys(
  object: ts.ObjectLiteralExpression,
  property: string,
): Keys {
  const found = object.properties.find(
    (candidate): candidate is ts.PropertyAssignment =>
      ts.isPropertyAssignment(candidate) &&
      candidate.name.getText() === property,
  );
  if (!found)
    throw new Error(`smoke.js observation lacks nested property ${property}`);
  let initializer: ts.Expression = found.initializer;
  if (ts.isCallExpression(initializer)) initializer = initializer.expression;
  while (ts.isParenthesizedExpression(initializer))
    initializer = initializer.expression;
  if (!ts.isFunctionLike(initializer))
    throw new Error(
      `smoke.js ${property} is not an immediately-invoked function`,
    );
  const returns = ownReturns(initializer);
  if (returns.length !== 1)
    throw new Error(`smoke.js ${property} has no single object return`);
  return literalKeys(returns[0], property);
}

function observedKeys(file: ts.SourceFile, functionName: string): Observed {
  const returns = ownReturns(smokeFunction(file, functionName));
  if (returns.length !== 1)
    throw new Error(
      `smoke.js ${functionName} needs exactly one top-level object return`,
    );
  const top = literalKeys(returns[0], functionName);
  const nested: Record<string, Keys> = {};
  for (const property of Object.keys(nestedProperties)) {
    if (top.has(property))
      nested[property] = nestedObservationKeys(returns[0], property);
  }
  return { top, nested };
}

function difference(left: Keys, right: Keys): string[] {
  return [...left].filter((key) => !right.has(key)).sort();
}

function compare(
  rust: Keys,
  js: Keys,
): { rustOnly: string[]; smokeOnly: string[] } {
  return { rustOnly: difference(rust, js), smokeOnly: difference(js, rust) };
}

describe("dev bridge observation key parity", () => {
  it("covers every closed ordinary observation arm", () => {
    expect(Object.keys(observations).sort()).toEqual(
      [
        "ActivityLabels",
        "Composer",
        "Conversation",
        "Memory",
        "SnowRuns",
        "Tables",
        "Terrain",
        "TitleMemory",
        "WeeklyKpis",
      ].sort(),
    );
  });

  it("matches smoke.js result keys and dev_bridge.rs exact keys for each command", () => {
    const file = parseSmoke();
    const mismatches: Record<string, Record<string, unknown>> = {};
    for (const [command, functionName] of Object.entries(observations)) {
      const rust = bridgeKeys(command);
      const js = observedKeys(file, functionName);
      const report: Record<string, unknown> = {};
      const top = compare(rust.top, js.top);
      if (top.rustOnly.length || top.smokeOnly.length) report.keys = top;
      for (const [property, owner] of Object.entries(nestedProperties)) {
        if (owner !== command) continue;
        if (!rust.nested[property])
          throw new Error(`dev_bridge.rs ${command} lacks ${property} keys`);
        const nested = compare(
          rust.nested[property],
          js.nested[property] ?? new Set(),
        );
        if (nested.rustOnly.length || nested.smokeOnly.length)
          report[property] = nested;
      }
      if (Object.keys(report).length) mismatches[command] = report;
    }
    expect(mismatches).toEqual({});
  });

  it("extracts a non-trivial envelope for every command on both sides", () => {
    const file = parseSmoke();
    for (const [command, functionName] of Object.entries(observations)) {
      const rust = bridgeKeys(command).top;
      const js = observedKeys(file, functionName).top;
      for (const key of ["ok", "action", "trustedInput"]) {
        if (command === "Tables") continue;
        expect(rust.has(key), `${command} rust ${key}`).toBe(true);
        expect(js.has(key), `${command} smoke ${key}`).toBe(true);
      }
      expect(js.size, `${command} smoke keys`).toBeGreaterThan(3);
      expect(rust.size, `${command} rust keys`).toBe(js.size);
    }
  });

  it("fails loudly rather than passing on an unresolved bridge arm", () => {
    expect(() => bridgeKeys("NoSuchCommand")).toThrow(/not found/);
  });
});
