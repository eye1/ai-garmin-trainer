import { describe, expect, it } from "vitest";
import { runStages, STAGES, stagesFor } from "../scripts/validate-stages.mjs";

const pass = (name, wave) => ({ name, wave, command: `echo ${name}-ok` });
const fail = (name, wave) => ({
  name,
  wave,
  command: `echo ${name}-broken; exit 3`,
});
const killed = (name, wave) => ({ name, wave, command: "kill -9 $$" });
const unstartable = (name, wave) => ({
  name,
  wave,
  command: `definitely-not-a-command-${name} 2>/dev/null`,
});

async function drive(stages) {
  const lines = [];
  const code = await runStages(stages, { write: (line) => lines.push(line) });
  return { code, output: lines.join("\n") };
}

describe("validate stage runner", () => {
  it("exits zero only when every enrolled stage ran and passed", async () => {
    const result = await drive([
      pass("typegen", 0),
      pass("lint", 1),
      pass("knip", 1),
      pass("smoke:test", 1),
      pass("vitest", 2),
    ]);
    expect(result.code).toBe(0);
    for (const name of ["typegen", "lint", "knip", "vitest", "smoke:test"])
      expect(result.output).toMatch(new RegExp(`${name}: passed`));
  });

  it.each(["lint", "smoke:test"])(
    "reports a failing %s, finishes its peers, and blocks Vitest and build",
    async (failingStage) => {
      const result = await drive(
        stagesFor("validate").map(({ name, wave }) =>
          name === failingStage ? fail(name, wave) : pass(name, wave),
        ),
      );
      expect(result.code).not.toBe(0);
      expect(result.output).toMatch(
        new RegExp(`${failingStage}: failed \\(\\d+\\.\\ds, exit 3\\)`),
      );
      const peer = failingStage === "lint" ? "smoke:test" : "lint";
      expect(result.output).toContain(`${peer}: passed`);
      expect(result.output).toContain("knip: passed");
      expect(result.output).toContain("vitest: not-run");
      expect(result.output).toContain("build: not-run");
      expect(result.output).toContain(`${failingStage}-broken`);
    },
  );

  it("does not start later waves once an earlier wave failed", async () => {
    const result = await drive([
      fail("typecheck", 1),
      pass("vitest", 2),
      pass("build", 3),
    ]);
    expect(result.code).not.toBe(0);
    expect(result.output).toMatch(/vitest: not-run/);
    expect(result.output).toMatch(/build: not-run/);
  });

  it("treats a stage killed by a signal as failed, never passed", async () => {
    const result = await drive([killed("knip", 1), pass("lint", 1)]);
    expect(result.code).not.toBe(0);
    expect(result.output).toMatch(/knip: failed \(\d+\.\ds, killed by/);
    expect(result.output).toMatch(/lint: passed/);
  });

  it("treats a stage that cannot start as non-zero and never as passed", async () => {
    const result = await drive([unstartable("format", 1)]);
    expect(result.code).not.toBe(0);
    expect(result.output).not.toMatch(/format: passed/);
  });

  it("pins the enrolled stage list and wave order for both profiles", () => {
    expect(STAGES.map(({ name, wave }) => [name, wave])).toEqual([
      ["typegen", 0],
      ["format", 1],
      ["format:rust", 1],
      ["format:python", 1],
      ["lint:python", 1],
      ["deadcode:python", 1],
      ["lint", 1],
      ["architecture", 1],
      ["comments", 1],
      ["knip", 1],
      ["typecheck", 1],
      ["smoke:test", 1],
      ["vitest", 2],
    ]);
    expect(stagesFor("validate:ci")).toEqual(STAGES);
    expect(stagesFor("validate").map((stage) => stage.name)).toEqual([
      ...STAGES.map((stage) => stage.name),
      "build",
    ]);
    expect(stagesFor("validate").at(-1).wave).toBeGreaterThan(
      Math.max(...STAGES.map((stage) => stage.wave)),
    );
    expect(() => stagesFor("validate:nightly")).toThrow(/unknown/);
  });
});
