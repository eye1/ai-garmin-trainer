import { describe, expect, it, vi } from "vitest";
import { trainerExecutionBudget } from "@/lib/ai/execution-budget";
import { orchestrateTrainerChat } from "@/lib/ai/orchestrator";

describe("default trainer turn budget", () => {
  it("keeps the hard limit, soft target and final-answer reserve", () => {
    expect(trainerExecutionBudget(2, 3)).toMatchObject({
      hardLimit: 30,
      softTarget: 20,
      finalAnswerReserve: 1,
      remaining: 25,
      exploratoryRemaining: 24,
    });
    expect(trainerExecutionBudget(28, 1)).toMatchObject({
      remaining: 1,
      exploratoryRemaining: 0,
    });
    expect(trainerExecutionBudget(30, 1).remaining).toBe(0);
  });

  it("rejects malformed generation proposals without running a tool", async () => {
    const generate = vi.fn(async () => ({
      toolCalls: [{ toolName: "unrecognized", input: {} }],
    }));
    const executeTool = vi.fn();
    await orchestrateTrainerChat(
      {
        system: "Synthetic policy",
        userRequest: "Fictional test only",
      },
      { generate, executeTool },
    );
    expect(generate.mock.calls.length).toBeGreaterThan(0);
    expect(generate.mock.calls.length).toBeLessThanOrEqual(30);
    expect(executeTool).not.toHaveBeenCalled();
  });
});
