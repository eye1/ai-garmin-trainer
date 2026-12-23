import js from "@eslint/js";
import next from "eslint-config-next/core-web-vitals";
import sonarjs from "eslint-plugin-sonarjs";
import globals from "globals";
import tseslint from "typescript-eslint";
import architecture from "./scripts/eslint-architecture.mjs";
import noVoidPromise, {
  noDiscardedRejection,
} from "./scripts/eslint-async.mjs";
import { ambientCapabilities } from "./scripts/architecture-policy.mjs";

const nativePrompts = ["confirm", "alert", "prompt"];
const restrictGlobals = (...names) => [
  "error",
  { globals: names, checkGlobalObject: true },
];

const config = [
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "coverage/**",
      "data/**",
      ".garmin-token/**",
      ".garmin-mcp/**",
      "next-env.d.ts",
      "dist/**",
      "src-tauri/target/**",
      "src-tauri/gen/**",
      "src-tauri/resources/**",
    ],
  },
  js.configs.recommended,
  ...next,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs,ts,tsx}"],
    languageOptions: { globals: globals.node },
    plugins: {
      sonarjs,
      architecture: { rules: { boundaries: architecture } },
      async: {
        rules: {
          "no-void-promise": noVoidPromise,
          "no-discarded-rejection": noDiscardedRejection,
        },
      },
    },
    rules: {
      "async/no-discarded-rejection": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_" },
      ],
      "architecture/boundaries": "error",
      "sonarjs/no-identical-functions": "error",
      "sonarjs/no-all-duplicated-branches": "error",
      "sonarjs/no-identical-conditions": "error",
      "sonarjs/no-element-overwrite": "error",
      "sonarjs/no-extra-arguments": "error",
      "sonarjs/no-ignored-return": "error",
      "sonarjs/no-inverted-boolean-check": "error",
      "sonarjs/no-collection-size-mischeck": "error",
      "sonarjs/no-redundant-jump": "error",
      "sonarjs/no-use-of-empty-return-value": "error",
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": [
        "error",
        { ignoreVoid: false },
      ],
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "async/no-void-promise": "error",
    },
  },
  {
    files: [
      "src/app/**/*.{js,mjs,cjs,ts,tsx}",
      "tests/**/*.{ts,tsx}",
      "src-tauri/ui/*.js",
      "src-tauri/debug/*.js",
    ],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ["src/**/*.{js,mjs,cjs,ts,tsx}"],
    rules: { eqeqeq: ["error", "always", { null: "ignore" }] },
  },
  {
    files: ["src/lib/**/*.{ts,tsx}", "src/app/api/**/*.{ts,tsx}"],
    rules: { "@typescript-eslint/no-for-in-array": "error" },
  },
  {
    files: ["src/app/**/*.{js,mjs,cjs,ts,tsx}"],
    rules: {
      "no-restricted-globals": restrictGlobals(...nativePrompts),
      "sonarjs/no-duplicated-branches": "error",
      "react/button-has-type": "error",
    },
  },
  {
    files: ["src/app/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],
    },
  },
  {
    files: ["src/app/**/*.tsx"],
    ignores: [
      "src/app/api/**",
      "src/app/**/use-*.tsx",
      "src/app/dashboard/mapbox-loader.tsx",
    ],
    rules: {
      "no-restricted-globals": restrictGlobals(...nativePrompts, "fetch"),
    },
  },
  {
    files: ["src/app/**/*.ts"],
    ignores: ["src/app/api/**", "src/app/**/use-*.ts"],
    rules: {
      "no-restricted-globals": restrictGlobals(
        ...nativePrompts,
        ...ambientCapabilities,
      ),
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(?:react|react-dom|recharts)(?:/|$)",
              allowTypeImports: true,
              message: "Rule modules stay renderer-free.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/lib/ai/math-analysis.ts"],
    rules: {
      "no-restricted-globals": ["error", ...ambientCapabilities],
    },
  },
  {
    files: ["tests/**/*.{js,mjs,cjs,ts,tsx}"],
    rules: { "async/no-discarded-rejection": "off" },
  },
];

export default config;
