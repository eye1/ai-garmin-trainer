import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Keep Vitest's results cache out of node_modules so a routine run leaves
  // the installed-dependency build identity untouched.
  cacheDir: fileURLToPath(new URL("./.vite-cache", import.meta.url)),
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: [
      "tests/**/*.test.ts",
      "tests/**/*.test.tsx",
      "tests/**/*.test.mjs",
    ],
  },
});
