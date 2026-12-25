# Blocking project guardrails

[Validation](validation.md) owns setup and execution profiles. After pinned setup, `npm ci && CI=true npm run validate` is comprehensive local validation; push `validate:ci` omits the production build. Both run the stage list in `scripts/validate-stages.mjs`, which generates Next types once before the static checks and runs the test suites side by side. Checks do not rewrite source. Fix formatting explicitly with Prettier, pinned rustfmt or Ruff; type generation/build create ignored output.

The [local pre-push hook](validation.md#local-tool-setup) refuses pushes that fail the comment or Prettier check. Required hosted checks still run independently.

## Comments

New comments are not allowed. A comment that restates the code, describes a past implementation or excuses a workaround does not belong in the source. Put a durable decision in a guide or an [ADR](adr/README.md), and fix a workaround instead of explaining it. Python docstrings are strings, not comments, and Markdown is out of scope.

`npm run comments` scans every tracked and untracked non-ignored `.ts .tsx .js .mjs .cjs .py .rs .css .sh .swift .html .yml .yaml .toml` file with a language-aware tokenizer, so text in strings, templates, regexes and URLs is never counted. It compares per-file counts of non-exempt comments with `scripts/comment-baseline.json` and blocks in `validate` and `validate:ci`. It fails for a comment in a file that is not in the baseline, for a count above its baseline and for a baseline entry above the actual count, naming file and line.

Exempt, in this exact functional form only:

- a first-line shebang `#!`;
- `eslint-disable*`, `@ts-expect-error`, `@ts-ignore` and `prettier-ignore`;
- `@vitest-environment <name>`;
- `@public <reason>` for Knip dynamic contracts;
- `# noqa: <code>` with an optional reason and `# fmt: skip|off|on`;
- `/* turbopackIgnore: true */`;
- Every Rust `unsafe` block, impl and function in `src-tauri/src` needs a preceding `// SAFETY: <invariant>` note (with continuation lines), or a `# Safety` doc section for an unsafe function. [`npm run comments`](../scripts/check-comments.mjs) checks all configurations, including tests.

A new exemption needs a tool that reads the comment, and is added to `scripts/check-comments.mjs`, its tests and this list.

The baseline holds the comments that remain. It only goes down: `npm run comments:lower` lowers counts and drops cleared files, and never raises a count or adds a file. Lower the baseline in the same change that removes a comment. Raising it, or adding a file, needs an explicit decision recorded with the change.

Comments do not satisfy the [rejection lint rule](#typed-asynchronous-work).

## Lint selection

ESLint 10 uses Next 16 core-web-vitals/React hooks, TypeScript recommended, no explicit `any` and no unused variables (underscore arguments are intentional). SonarJS 4 blocks identical functions/branches/conditions, overwritten elements, extra arguments, ignored returns, inverted boolean checks, collection-size misuse, redundant jumps and use of empty returns. Duplicate-string and cognitive-complexity are not selected: repeated vocabulary need not duplicate knowledge, and there is no measured numerical complexity budget. This grants no baseline/debt waiver.

Source uses strict equality except for comparisons to `null`; backend TypeScript (`src/lib` and `src/app/api`) cannot use `for…in` on arrays. In `src/app`, switches over unions must be exhaustive (a default can handle the remaining cases), duplicated branches fail, and buttons need an explicit type.

Dashboard views (`src/app/**/*.tsx`) cannot use global `fetch`. Hooks (`use-*`), the Mapbox loader and API delivery are outside this view rule; backend capability ownership still applies. Rule modules (`.ts` outside API delivery and hooks) cannot use the [ambient capabilities](../scripts/architecture-policy.mjs) or import runtime values from React, React DOM or Recharts; type imports are allowed. Throughout `src/app`, native `confirm`, `alert` and `prompt` are banned, including through `window`. Tauri's dialog plugin makes `window.confirm` asynchronous; use in-app confirmation instead.

## Typed asynchronous work

TS/TSX application, tests and tooling use the actual tsconfig project. `no-floating-promises` (`ignoreVoid:false`), `no-misused-promises` including JSX/void callbacks, and `await-thenable` are errors. JS/MJS/CJS are untyped. Await or return promises for sequencing. `async/no-discarded-rejection` requires a failure to be used. A catch block or `.catch`/`.then` rejection handler fails when it only discards the error: an empty body, `undefined`, a bare `return`, `void e`, a call to a function that does nothing (local, exported or imported), or unrelated constant work. A handler is fine when it reads its error (reports, wraps or rethrows it) or returns a fallback the caller uses; a fallback thrown away by an `await` statement is rejected, as is a discarded `Promise.allSettled` result. Untyped JavaScript cannot follow an imported handler, so it must use an inline one. The one deliberate exception is `acceptFailure(<code>, error)` from `src/lib/diagnostics/accepted-failure.ts`, where `<code>` is a literal registered with a description in `src/lib/diagnostics/accepted-failure-reasons.ts` and `error` is that handler's own error. The failure is still reported through the bounded local diagnostics. Add a new code only for a genuinely new class of case; an unused code fails the guardrails test. The rule covers `src/` and `scripts/`, not `tests/`, where failure paths are exercised on purpose. `async/no-void-promise` also rejects concise-arrow promise erasure, not synchronous void expressions. UI final rejection boundaries expose sanitized unexpected-failure status, not response bodies. SQLite stays synchronous.

`CI=true npx vitest run tests/guardrails.test.ts` exercises real configured lint with successive overlays/imported types. Its long-lived API disables automatic single-run inference so overlays remain current; production CLI retains the optimization. Cold project setup has 30 seconds in `beforeAll`; probes retain five-second timeouts. Setup failure still fails. Lint needs no generated Next files, so it runs alone; the runner generates types before the static checks start, so type-aware lint and Knip never read declarations while typegen writes them.

## Architecture boundaries

Run `npm run architecture` to check import boundaries in one TypeScript-resolved graph:

- Client runtime closures cannot reach DB, Garmin connector/import, environment or provider capabilities. Pure helpers and erased client contracts are allowed.
- Storage cannot reach AI runtime/SDKs; plain type contracts and normalization/persistence dependencies are allowed.
- Runtime cycles, including self-cycles, fail anywhere in `src`; tests/tooling are not runtime roots.
- Bounded math may import verified pure local helpers only. Its whole closure excludes DB/filesystem/network/process/environment/connector/code execution. Scope-aware ambient checks cover process/fetch/globals/browser network/require/eval/Function; lexical shadows are legal. External packages, Node builtins and assets are opaque, not pure-helper exceptions.

Resolution follows aliases, extensions/indexes and canonical identities. Imports/re-exports, literal dynamic import, unshadowed require and TS import-equals are analyzed. Explicit erased declarations contribute no **runtime** edges; mixed/inferred type usage is conservative, so use `import type`/`export type`. Missing locals fail. Nonliteral loaders/out-of-closure modules fail inside constrained closures. Existing Next CSS/static assets are leaf edges, never math helpers. The checker executes no application module.

This is not package-internal, arbitrary alias or object/prototype/callback capability-flow analysis, a filesystem sandbox, or proof of privacy/coaching semantics. Review aliased loaders and passed capabilities.

### Capability owners

The [`capabilityOwners` table](../scripts/architecture-policy.mjs) lists which files can import capability packages at runtime or use `process.env` anywhere in `src`, and which backend files (`lib/` and `app/api/`) can reference the global `fetch`. Type-only imports and lexical shadows do not count as capability uses. Existing layer, client, storage and math restrictions still apply to owners.

A `capability-owner` violation names the file, line and owner for a direct use. Call the owner's port instead or have the new owner and its reason reviewed in the table. Remove entries when the owning use disappears. The check does not trace capabilities passed through aliases or objects.

### Feature/layer ownership (runtime and erased contracts)

`scripts/backend-roles.mjs` explicitly classifies every backend file as domain, application, adapter, composition or delivery, with separate presentation ownership. Unreachable/unclassified source fails too; folders outside lib/api are no escape. New files require reviewed ownership, not suppression. Operational scripts remain outer entrypoints with lint/Knip/type/test coverage.

Allowed edges:

- Domain/plain contracts → domain.
- Application/ports → domain or application, including another feature's use-case contract.
- Adapter → domain, application or adapter.
- Composition/compatibility facade → domain, application, adapter or composition.
- HTTP delivery → domain, application, composition or delivery, never concrete adapters.

Ownership includes erased imports/exports, mixed imports, import-type expressions and TS import-equals, transitively. Erased cycles are not runtime cycles. Unknown/unresolved/nonliteral modules, assets and external packages (including their types) fail in inner closures. Only existing exact Zod imports in `ai/tool-contracts` and `training-plan/snapshot` are exceptions, not blanket package purity. Delivery permits `next/server` only, including for type-only dependencies. Inner ambient restrictions still apply.

Role assignment needs review: do not label policy an adapter to pass. Graph diagnostics give source/line/target witnesses. `architecture-graph` exercises the checker; `backend-composition` separately verifies lazy route composition.

## Knip

Both full-project and production Knip 6 modes block. Production does not count tests as consumers. Framework routes, desktop/OAuth helpers, native bootstraps and package/workflow/Python-invoked tools are individually modelled entrypoints in `knip.json`; orphan helpers are not blanket entries. Default mode can report “Remove redundant entry pattern” for production (`!`) entries that `knip --production` still needs. Remove an entry only if both modes pass without it. Ollama remains externally managed.

Knip detects unused files/exports/types/dependencies and missing direct dependencies, not arbitrary dynamic reachability/security. JS/MJS is analyzed but not typechecked. Narrow `@public` reasons may model supported dynamic consumption; a test-only consumer never justifies public status, baseline or debt list. Generated/dependency/coverage/local-data/token folders and `next-env.d.ts` are excluded; credentials/private copied data never belong in fixtures.

Investigate framework/dynamic/CLI use, then remove real dead code or fix ownership. Keep test-only helpers in tests; delete test-only product code while preserving production-entry coverage. Model a genuinely missed dynamic entry narrowly with reason/regression coverage. Retiring a supported contract requires a scope decision. No blanket ignores, debt lists, file-level suppressions or hotspot limits to avoid remediation.

## Rust

`desktop:build` refuses a compiler that does not match the [Rust release pin](../scripts/desktop/rust-version.txt) before building resources. See [local tool setup](validation.md#local-tool-setup) for the build command.

Pinned rustfmt checks the whole crate, including Windows source, without compilation. Locked all-target Clippy denies warnings, `dbg_macro`, `todo`, `unimplemented`, `unwrap_used`, `panic`, `get_unwrap`, `unused_result_ok`, `mem_forget` and `await_holding_lock`; `src-tauri/clippy.toml` lets test code unwrap and panic. Assemble current resources first. Hosted Clippy runs after merge, natively in the [macOS](validation.md#macos-nightly) and [Windows tests](validation.md#windows-tests-nightly) nightlies, after assembly and before native tests. It replaces a separate cargo check on macOS. Rustfmt is not compilation or lint proof.

Fix findings in code. Retain existing narrow allows; new allows require a genuinely incorrect finding, smallest item and reason. Deny flags stay in quality commands, not Cargo-wide `warnings=deny`.

## Python

`scripts/python-quality-requirements.txt` pins Ruff **0.17.8** and Vulture **2.16** for local/CI/nightly. Wrong/missing tools fail. Tracked-file format/lint covers all Python, including tests/runners; product bundles none. Ruff uses Python 3.12, single quotes, 100 columns, F/E4/E7/E9, the explicit dangerous-call S rules in `ruff.toml`, RUF100, PGH and B; it does not typecheck. B023 is ignored because the audited loop closures are consumed inside their iteration; B018 is ignored only in `scripts/python_quality_protocols.py`, where expressions deliberately model dynamic protocol usage for Vulture.

Vulture scans non-test tracked Python at confidence 60; tests supply neither definitions nor usage. Its analysis-only dynamic model names standard HTTP/thread callbacks and attributes and never executes. Name matching proves no reachability/absence of dead code.

Trace qualified/dynamic access and side effects before deleting. Use the same narrow dynamic-contract rules as Knip; never retain test-only code as public. Only line-level `# noqa: E402` with a reason after deliberate sys.path setup is allowed. Mechanical formatting stays separate from hand fixes and uses AST comparison ignoring only docstring whitespace.

## Runtime remediation and verification

[Dashboard](architecture/dashboard.md) owns Effect Events, persistent request owners, generation guards and navigation behavior; [backend roles](architecture/backend-roles.md#conversation-titles-and-selection) owns durable selection. Focused UI/hydration tests and applicable real smoke accompany behavior changes. Developer checks themselves do not migrate/backfill, deploy/release or add telemetry; ordered migrations remain authoritative.
