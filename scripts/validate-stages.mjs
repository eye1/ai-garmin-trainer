#!/usr/bin/env node
// Single owner of the Validate stage list. `validate:ci` and `validate` both
// run these stages through runStages(). Wave 0 generates Next declarations once,
// wave 1 runs the static checks side by side, wave 2 runs the test suites side by
// side, and wave 3 (validate only) runs the production build after tests pass.
// A later wave starts only when every earlier stage passed.
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

export const STAGES = [
  { name: "typegen", wave: 0, command: "npm run typegen" },
  { name: "format", wave: 1, command: "npm run format" },
  { name: "format:rust", wave: 1, command: "npm run format:rust" },
  { name: "format:python", wave: 1, command: "npm run format:python" },
  { name: "lint:python", wave: 1, command: "npm run lint:python" },
  { name: "deadcode:python", wave: 1, command: "npm run deadcode:python" },
  { name: "lint", wave: 1, command: "npm run lint" },
  { name: "architecture", wave: 1, command: "npm run architecture" },
  { name: "comments", wave: 1, command: "npm run comments" },
  { name: "knip", wave: 1, command: "npm run knip" },
  { name: "typecheck", wave: 1, command: "npm run typecheck:tsc" },
  { name: "vitest", wave: 2, command: "npm run test:vitest" },
  { name: "smoke:test", wave: 2, command: "npm run smoke:test" },
];

const BUILD_STAGE = { name: "build", wave: 3, command: "npm run build" };

export function stagesFor(profile) {
  if (profile === "validate:ci") return STAGES;
  if (profile === "validate") return [...STAGES, BUILD_STAGE];
  throw new Error(`unknown validation profile: ${profile}`);
}

function terminate(child, signal) {
  if (child.pid === undefined) return;
  try {
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    // The process group already exited; there is nothing left to stop.
  }
}

function runStage(stage, session) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(stage.command, {
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
      detached: process.platform !== "win32",
    });
    const chunks = [];
    const collect = (chunk) => chunks.push(chunk);
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const stop = (signal) => terminate(child, signal);
    session.children.add(stop);
    let settled = false;
    const finish = (status, reason) => {
      if (settled) return;
      settled = true;
      session.children.delete(stop);
      resolve({
        name: stage.name,
        status,
        reason,
        seconds: (Date.now() - started) / 1000,
        output: Buffer.concat(chunks).toString("utf8"),
      });
    };
    child.on("error", (error) => finish("not-run", error.message));
    child.on("close", (code, signal) => {
      if (signal) finish("failed", `killed by ${signal}`);
      else if (code === 0) finish("passed", undefined);
      else finish("failed", `exit ${code}`);
    });
  });
}

function printBlock(write, result) {
  write(
    `===== ${result.name}: ${result.status} (${result.seconds.toFixed(1)}s)`,
  );
  write(result.output.replace(/\n?$/, "\n"));
}

export function summarize(results, stages) {
  const lines = ["Validation summary:"];
  for (const stage of stages) {
    const result = results.find((entry) => entry.name === stage.name);
    if (!result) {
      lines.push(`  ${stage.name}: not-run`);
      continue;
    }
    const detail = result.reason ? `, ${result.reason}` : "";
    lines.push(
      `  ${stage.name}: ${result.status} (${result.seconds.toFixed(1)}s${detail})`,
    );
  }
  return lines;
}

// Runs the stages wave by wave. Returns 0 only when every listed stage passed.
export async function runStages(stages, { write = defaultWrite } = {}) {
  const session = { children: new Set(), interrupted: null };
  const onSignal = (signal) => {
    session.interrupted ??= signal;
    for (const stop of session.children) stop(signal);
  };
  const onSigint = () => onSignal("SIGINT");
  const onSigterm = () => onSignal("SIGTERM");
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  const results = [];
  try {
    const waves = [...new Set(stages.map((stage) => stage.wave))].sort(
      (a, b) => a - b,
    );
    for (const wave of waves) {
      if (
        session.interrupted ||
        results.some((result) => result.status !== "passed")
      )
        break;
      const batch = stages.filter((stage) => stage.wave === wave);
      const settled = await Promise.all(
        batch.map((stage) => runStage(stage, session)),
      );
      for (const result of settled) printBlock(write, result);
      results.push(...settled);
    }
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  }
  for (const line of summarize(results, stages)) write(line);
  if (session.interrupted)
    write(`Validation interrupted by ${session.interrupted}.`);
  const allPassed =
    !session.interrupted &&
    stages.every(
      (stage) =>
        results.find((entry) => entry.name === stage.name)?.status === "passed",
    );
  return allPassed ? 0 : 1;
}

function defaultWrite(line) {
  process.stdout.write(`${line}\n`);
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const profile = process.argv[2];
  if (!profile) {
    console.error(
      "usage: node scripts/validate-stages.mjs <validate:ci|validate>",
    );
    process.exitCode = 2;
  } else {
    process.exitCode = await runStages(stagesFor(profile));
  }
}
