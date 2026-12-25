import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

if (
  !process.env.CI &&
  process.env.NODE_ENV !== "production" &&
  existsSync(".git") &&
  existsSync(".githooks/pre-push") &&
  spawnSync("git", ["config", "--get", "core.hooksPath"]).status === 1
) {
  const result = spawnSync(
    "git",
    ["config", "--local", "core.hooksPath", ".githooks"],
    {
      stdio: "inherit",
    },
  );
  if (result.status !== 0)
    console.warn(
      "Could not enable pre-push checks. See docs/validation.md for local setup.",
    );
}
