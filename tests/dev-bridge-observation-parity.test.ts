import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const smokeSource = readFileSync("src-tauri/debug/smoke.js", "utf8");
const bridgeSource = readFileSync("src-tauri/src/dev_bridge.rs", "utf8");

const observations: Record<string, { module: string; renderer: string }> = {
  Conversation: { module: "conversation", renderer: "conversationObservation" },
  Memory: { module: "memory", renderer: "memoryObservation" },
  Tables: { module: "tables", renderer: "tablesAction" },
  Composer: { module: "composer", renderer: "composerObservation" },
  WeeklyKpis: { module: "weekly_kpis", renderer: "weeklyKpiObservation" },
  TitleMemory: { module: "title_memory", renderer: "titleMemoryObservation" },
  ActivityLabels: { module: "activity_labels", renderer: "labelsObservation" },
  SnowRuns: { module: "snow_runs", renderer: "snowObservation" },
  Terrain: { module: "terrain", renderer: "terrainObservation" },
};

const nestedProperties: Record<string, string> = {
  historyGeometry: "Conversation",
};

type Keys = Set<string>;
type Observed = { top: Keys; nested: Record<string, Keys> };

function quoted(text: string): string[] {
  return [...text.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

function rustArm(name: string): string {
  const owner = observations[name];
  if (!owner) throw new Error(`owner for Command::${name} not found`);
  const arm = new RegExp(
    `^ {8}Command::${name} \\{ [^}]+ \\} =>\\s*(?:\\{\\s*)?${owner.module}::safe_result\\(`,
    "m",
  );
  if (!arm.test(bridgeSource))
    throw new Error(
      `dev_bridge.rs result delegation for Command::${name} not found`,
    );
  const path = `src-tauri/src/dev_bridge/${owner.module}.rs`;
  const result = readFileSync(path, "utf8").match(
    /^pub\(super\) fn safe_result\([\s\S]*?^}/m,
  );
  if (!result)
    throw new Error(`${path} safe_result for Command::${name} not found`);
  return result[0];
}

function bridgeKeys(name: string): Observed {
  const arm = rustArm(name);
  const lists = new Map<string, string[]>();
  for (const match of arm.matchAll(/let (\w+) = \[([^\]]*)\];/g))
    lists.set(match[1], quoted(match[2]));
  const base = arm.match(/let mut keys = vec!\[([^\]]*)\];/);
  if (!base)
    throw new Error(`Command::${name} has no keys vec in its family module`);
  const top: Keys = new Set(quoted(base[1]));
  for (const match of arm.matchAll(/keys\.extend\((\w+)\)/g)) {
    const list = lists.get(match[1]);
    if (!list) throw new Error(`Command::${name} unresolved list ${match[1]}`);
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
      throw new Error(`Command::${name} unresolved nested ${match[1]}`);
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

  it("matches smoke.js result keys and native family exact keys for each command", () => {
    const file = parseSmoke();
    const mismatches: Record<string, Record<string, unknown>> = {};
    for (const [command, { renderer }] of Object.entries(observations)) {
      const rust = bridgeKeys(command);
      const js = observedKeys(file, renderer);
      const report: Record<string, unknown> = {};
      const top = compare(rust.top, js.top);
      if (top.rustOnly.length || top.smokeOnly.length) report.keys = top;
      for (const [property, owner] of Object.entries(nestedProperties)) {
        if (owner !== command) continue;
        if (!rust.nested[property])
          throw new Error(`Command::${command} lacks ${property} keys`);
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
    for (const [command, { renderer }] of Object.entries(observations)) {
      const rust = bridgeKeys(command).top;
      const js = observedKeys(file, renderer).top;
      for (const key of ["ok", "action", "trustedInput"]) {
        if (command === "Tables") continue;
        expect(rust.has(key), `${command} rust ${key}`).toBe(true);
        expect(js.has(key), `${command} smoke ${key}`).toBe(true);
      }
      expect(js.size, `${command} smoke keys`).toBeGreaterThan(3);
      expect(rust.size, `${command} rust keys`).toBe(js.size);
    }
  });

  it("matches the local historySettings renderer and native boolean observation schema", () => {
    const path = "src-tauri/debug/history-setup.js";
    const file = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    const js = observedKeys(file, "observe").top;
    const native = readFileSync("src-tauri/src/history_setup.rs", "utf8");
    const struct = native.match(/^struct Observation \{([\s\S]*?)^}/m)?.[1];
    expect(struct, "historySettings native observation schema").toBeDefined();
    const rust = new Set(
      [...struct!.matchAll(/(\w+): bool,/g)].map(([, key]) =>
        key.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase()),
      ),
    );
    expect(compare(rust, js), "historySettings keys").toEqual({
      rustOnly: [],
      smokeOnly: [],
    });
  });
  it("matches the parallel-chat demo observation with the closed native boolean result", () => {
    const js = observedKeys(parseSmoke(), "parallelChatReply").top;
    const native = readFileSync("src-tauri/src/demo_scene.rs", "utf8");
    expect(native).toMatch(
      /\| Self::ParallelChat \{ \.\. \} => count == Some\(2\) && value\["ready"\]\.is_boolean\(\)/,
    );
    expect(compare(new Set(["ok", "ready"]), js), "ParallelChat keys").toEqual({
      rustOnly: [],
      smokeOnly: [],
    });
  });

  it("fails loudly rather than passing on an unresolved bridge arm", () => {
    expect(() => bridgeKeys("NoSuchCommand")).toThrow(/not found/);
  });
});
