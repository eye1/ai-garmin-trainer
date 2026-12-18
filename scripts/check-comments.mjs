import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMMENT_EXTENSIONS,
  scanComments,
  scanRustSafety,
} from "./comment-scanner.mjs";

export const BASELINE_PATH = "scripts/comment-baseline.json";
const MAX_REPORTED = 40;

const TOOL_DIRECTIVES = [
  /^eslint-(?:disable|enable)(?:-line|-next-line)?(?:\s|$)/,
  /^@ts-(?:expect-error|ignore)(?:\s|$)/,
  /^prettier-ignore(?:\s|$)/,
  /^@vitest-environment\s+\w+$/,
  /^@public\s+\S/,
  /^noqa: [A-Z]+\d+(?:\s+#.*)?$/,
  /^fmt: (?:skip|off|on)$/,
  /^SAFETY:\s+\S/,
  /^turbopackIgnore: true$/,
];

function directiveBody(text) {
  return text
    .replace(/^\/\*+|\*+\/$/g, "")
    .replace(/^\/\/(?!\/|!)|^#+/, "")
    .replace(/^\s*\*?\s*/, "")
    .trim();
}

function isDirective(comment, lineNumber) {
  if (lineNumber === 1 && comment.text.startsWith("#!")) return true;
  if (comment.text.startsWith("///") || comment.text.startsWith("//!"))
    return false;
  const body = directiveBody(comment.text);
  return TOOL_DIRECTIVES.some((pattern) => pattern.test(body));
}

export function unexemptedComments(files, rustDocs = {}) {
  const scanned = scanComments(files);
  const result = {};
  for (const [name, comments] of Object.entries(scanned)) {
    const lines = files[name].split("\n");
    const kept = [];
    let safetyEnd = -2;
    for (const comment of comments) {
      if (rustDocs[name]?.has(comment.start)) continue;
      const standalone = lines[comment.line - 1].trimStart().startsWith("//");
      if (
        name.endsWith(".rs") &&
        standalone &&
        comment.line === safetyEnd + 1
      ) {
        safetyEnd = comment.line;
        continue;
      }
      if (isDirective(comment, comment.line)) {
        if (
          name.endsWith(".rs") &&
          standalone &&
          /^\/\/\s*SAFETY:/.test(comment.text)
        )
          safetyEnd = comment.line;
        continue;
      }
      kept.push(comment);
    }
    if (kept.length) result[name] = kept;
  }
  return result;
}

export function compareToBaseline(found, baseline) {
  const problems = [];
  for (const name of Object.keys(found).sort()) {
    const actual = found[name].length;
    const allowed = baseline[name] ?? 0;
    if (actual > allowed) {
      const extra = found[name].slice(allowed);
      for (const comment of extra.slice(0, 3))
        problems.push(
          `${name}:${comment.line}: comment not allowed (${actual} found, baseline ${allowed}): ${comment.text.slice(0, 60)}`,
        );
    }
  }
  for (const name of Object.keys(baseline).sort()) {
    const actual = found[name]?.length ?? 0;
    if (baseline[name] > actual)
      problems.push(
        `${name}: baseline allows ${baseline[name]} but ${actual} remain; run npm run comments:lower`,
      );
  }
  return problems;
}

export function lowerBaseline(found, baseline) {
  const lowered = {};
  for (const name of Object.keys(baseline).sort()) {
    const count = Math.min(baseline[name], found[name]?.length ?? 0);
    if (count > 0) lowered[name] = count;
  }
  return lowered;
}

export function trackedSources(root) {
  const output = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  return output
    .split("\0")
    .filter((name) => COMMENT_EXTENSIONS.includes(path.extname(name)));
}

export function readSources(root, names) {
  return Object.fromEntries(
    names.map((name) => [name, readFileSync(path.join(root, name), "utf8")]),
  );
}

function main() {
  const root = process.cwd();
  const lower = process.argv.includes("--lower");
  const baseline = JSON.parse(
    readFileSync(path.join(root, BASELINE_PATH), "utf8"),
  );
  const files = readSources(root, trackedSources(root));
  const safetyProblems = [];
  const rustDocs = {};
  for (const [name, text] of Object.entries(files)) {
    if (!name.startsWith("src-tauri/src/") || !name.endsWith(".rs")) continue;
    const { missing, docNotes } = scanRustSafety(text);
    rustDocs[name] = docNotes;
    for (const { line, kind } of missing)
      safetyProblems.push(
        `${name}:${line}: rust-safety-note: add a preceding // SAFETY: <invariant> for this unsafe ${kind}${kind === "fn" ? " (or a # Safety doc section)" : ""}`,
      );
  }
  const found = unexemptedComments(files, rustDocs);
  if (lower) {
    const lowered = lowerBaseline(found, baseline);
    writeFileSync(
      path.join(root, BASELINE_PATH),
      `${JSON.stringify(lowered, null, 2)}\n`,
    );
  }
  const problems = [
    ...safetyProblems,
    ...compareToBaseline(
      found,
      lower ? lowerBaseline(found, baseline) : baseline,
    ),
  ];
  for (const problem of problems.slice(0, MAX_REPORTED)) console.error(problem);
  if (problems.length > MAX_REPORTED)
    console.error(`... ${problems.length - MAX_REPORTED} more`);
  const remaining = Object.values(found).reduce(
    (sum, list) => sum + list.length,
    0,
  );
  console.log(
    `Comments: ${remaining} remaining in ${Object.keys(found).length} files, ${problems.length} problems`,
  );
  process.exitCode = problems.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`Comment check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
