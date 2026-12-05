import { expect, it, vi } from "vitest";
import { createProfile } from "../src/lib/profile/application";
import type { TrainerProfile } from "../src/lib/profile/contracts";

it("normalizes Profile lists but preserves the flexible preferences object and synchronous save/read", () => {
  const current = { goals: [], sports: [], constraints: [], preferences: {} };
  const storage = {
    read: vi.fn(() => current),
    save: vi.fn((profile: TrainerProfile) => profile),
  };
  const profile = createProfile(storage);
  expect(profile.read()).toBe(current);
  const preferences = { nested: { enabled: true } };
  expect(
    profile.save({
      goals: "a,b\nc",
      sports: [1, " swim "],
      preferences,
      constraints: null,
    } as unknown as Parameters<typeof profile.save>[0]),
  ).toEqual({
    goals: ["a", "b", "c"],
    sports: ["1", "swim"],
    preferences,
    constraints: [],
  });
  expect(storage.save.mock.calls[0]?.[0].preferences).toBe(preferences);
});
