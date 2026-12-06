import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testTempDirectory } from "./temp-directory";

async function freshRepository() {
  vi.resetModules();
  process.env.DATABASE_PATH = join(
    testTempDirectory("training-plan-repo-"),
    "trainer.sqlite",
  );
  return import("../src/lib/training-plan/composition");
}

afterEach(async () => {
  (await import("../src/lib/db/connection")).getDatabase().close();
});

describe("training plan repository", () => {
  beforeEach(() => {
    delete process.env.DATABASE_PATH;
  });

  it("supports no-plan read, save/read, and advisory review status without writing", async () => {
    const repository = await freshRepository();

    expect(repository.trainingPlanStatus().plan).toBeNull();
    expect(
      repository.trainingPlanStatus(new Date("2026-08-12T00:00:00Z").getTime()),
    ).toMatchObject({
      plan: null,
      stale: true,
      staleAfterDays: 60,
    });

    const saved = repository.replaceTrainingPlan({
      title: " Summit build ",
      contentMarkdown: " # Week 1\n- Easy aerobic hike ",
      now: new Date("2026-08-01T09:00:00Z"),
    });

    expect(saved).toEqual({
      title: "Summit build",
      contentMarkdown: "# Week 1\n- Easy aerobic hike",
      revisedAt: "2026-08-01T09:00:00.000Z",
    });
    expect(repository.trainingPlanStatus().plan).toEqual(saved);
    expect(
      repository.trainingPlanStatus(new Date("2026-09-30T09:00:00Z").getTime())
        .stale,
    ).toBe(false);
    expect(
      repository.trainingPlanStatus(
        new Date("2026-09-30T09:00:00.001Z").getTime(),
      ).stale,
    ).toBe(true);
    expect(repository.trainingPlanStatus().plan).toEqual(saved);
  });

  it("rejects empty and oversized replacement content", async () => {
    const repository = await freshRepository();

    expect(() =>
      repository.replaceTrainingPlan({ contentMarkdown: "   " }),
    ).toThrow("training_plan_content_required");
    expect(() =>
      repository.replaceTrainingPlan({ contentMarkdown: "x".repeat(32001) }),
    ).toThrow("training_plan_content_too_large");
  });
});
