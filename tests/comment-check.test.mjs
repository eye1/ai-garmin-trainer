import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  compareToBaseline,
  lowerBaseline,
  unexemptedComments,
} from "../scripts/check-comments.mjs";
import { scanComments, scanRustSafety } from "../scripts/comment-scanner.mjs";

const checker = path.resolve("scripts/check-comments.mjs");
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const lines = (files) =>
  Object.fromEntries(
    Object.entries(scanComments(files)).map(([name, list]) => [
      name,
      list.map((comment) => [comment.line, comment.text]),
    ]),
  );

describe("comment scanner", () => {
  it("finds line, block, JSDoc, trailing and JSX comments in TypeScript", () => {
    const found = lines({
      "a.ts":
        "// one\nconst a = 1; // two\n/** doc */\nfunction f() {}\n/* three */",
      "b.tsx": "const x = <div>{/* jsx */}</div>;\n",
    });
    expect(found["a.ts"]).toEqual([
      [1, "// one"],
      [2, "// two"],
      [3, "/** doc */"],
      [5, "/* three */"],
    ]);
    expect(found["b.tsx"]).toEqual([[1, "/* jsx */"]]);
  });

  it("ignores comment-like text in strings, templates, URLs, regexes and JSX text", () => {
    const text = [
      "const a = \"// not\"; const b = '/* not */';",
      "const c = `x // not ${1 /* yes */} y`;",
      'const d = "https://example.test/a//b";',
      "const e = /\\/\\/ not/;",
      "const f = <p>// not</p>;",
    ].join("\n");
    expect(lines({ "a.tsx": text })["a.tsx"]).toEqual([[2, "/* yes */"]]);
  });

  it("tokenizes Python without counting strings or docstrings", () => {
    const found = lines({
      "a.py": '"""# not"""\nx = "# not"  # yes\ny = f"{x}#not"\n#!shebang\n',
    });
    expect(found["a.py"]).toEqual([
      [2, "# yes"],
      [4, "#!shebang"],
    ]);
  });

  it("handles Rust raw strings, nested blocks, lifetimes and char literals", () => {
    const text = [
      'let s = r#"// not "# ; // yes',
      "/* a /* nested */ b */ let c = '\"'; // after",
      "fn f<'a>() {} /// doc",
    ].join("\n");
    expect(lines({ "a.rs": text })["a.rs"].map(([line]) => line)).toEqual([
      1, 2, 2, 3,
    ]);
  });

  it("handles CSS, shell, TOML, YAML, HTML and Swift", () => {
    const found = lines({
      "a.css": 'a { content: "/* not */"; } /* yes */',
      "a.sh": 'echo "# not" # yes\necho $# a\\#b\n',
      "a.toml": "a = \"x # not\" # yes\nb = '# not'\n",
      "a.yml": 'a: "x # not" # yes\nrun: |\n  echo # not\nb: 1 # also\n',
      "a.html": "<p>a</p><!-- yes -->",
      "a.swift": 'let s = "a // \\(1 /* in */) b" // yes\n',
    });
    expect(found["a.css"]).toEqual([[1, "/* yes */"]]);
    expect(found["a.sh"]).toEqual([[1, "# yes"]]);
    expect(found["a.toml"]).toEqual([[1, "# yes"]]);
    expect(found["a.yml"]).toEqual([
      [1, "# yes"],
      [4, "# also"],
    ]);
    expect(found["a.html"]).toEqual([[1, "<!-- yes -->"]]);
    expect(found["a.swift"].map(([, text]) => text)).toEqual([
      "/* in */",
      "// yes",
    ]);
  });
});

describe("Rust safety notes", () => {
  it("finds blocks, impls and function declarations even in disabled cfgs or tests", () => {
    const source = [
      "#[cfg(test)] mod tests {",
      "  #[cfg(any())] fn sample() {",
      "    let value = unsafe { read() };",
      "  }",
      "  unsafe impl Send for Handle {}",
      '  pub unsafe extern "C" fn call() {}',
      "}",
    ].join("\n");
    expect(scanRustSafety(source).missing).toEqual([
      { line: 3, kind: "block" },
      { line: 5, kind: "impl" },
      { line: 6, kind: "fn" },
    ]);
  });

  it("accepts direct, multiline, and attribute-separated notes and Safety docs", () => {
    const source = [
      "// SAFETY: The handle stays open.",
      "// The caller owns it for the duration of this call.",
      "#[cfg(any(",
      '  windows, target_os = "macos"',
      "))]",
      "#[allow(dead_code)]",
      "unsafe impl Send for Handle {}",
      "#[cfg(test)]",
      "// SAFETY: The write is single-threaded.",
      "unsafe { write() };",
      "/// # Safety",
      "///",
      "/// The caller must pass a live pointer.",
      "#[cfg(test)]",
      "pub unsafe fn call() {}",
    ].join("\n");
    expect(scanRustSafety(source).missing).toEqual([]);
    expect(scanRustSafety(source).docNotes.size).toBe(3);
  });

  it("does not borrow a note across a blank line, code, or a second unsafe site", () => {
    const source = [
      "// SAFETY: live pointer.",
      "",
      "unsafe { read() };",
      "// SAFETY: live pointer.",
      "let unrelated = 1;",
      "unsafe { read() };",
      "// SAFETY: live pointer.",
      "unsafe { read() }; unsafe { write() };",
      "/// # Safety",
      "unsafe fn empty_docs() {}",
      "// SAFETY:  ",
      "unsafe impl Sync for Handle {}",
    ].join("\n");
    expect(scanRustSafety(source).missing).toEqual([
      { line: 3, kind: "block" },
      { line: 6, kind: "block" },
      { line: 8, kind: "block" },
      { line: 10, kind: "fn" },
      { line: 12, kind: "impl" },
    ]);
  });

  it("ignores literals, nested comments, raw identifiers, extern blocks and function pointer types", () => {
    const source = [
      'const _: &str = "unsafe { ignored() }";',
      'const _: &[u8] = br############"unsafe impl Foo for Baz {}"############;',
      "/* outer /* unsafe fn hidden() {} */ */",
      "fn r#unsafe() {}",
      "fn áunsafe() {}",
      'unsafe extern "C" { fn c_call(); }',
      'type Handler = unsafe extern "C" fn();',
    ].join("\n");
    expect(scanRustSafety(source).missing).toEqual([]);
  });
});

describe("comment exemptions", () => {
  const kept = (files) =>
    Object.fromEntries(
      Object.entries(unexemptedComments(files)).map(([name, list]) => [
        name,
        list.map((comment) => comment.text),
      ]),
    );

  it.each([
    ["a.ts", "#!/usr/bin/env node\nconst a = 1;\n"],
    ["a.ts", "// eslint-disable-next-line no-console\nconsole.log(1);\n"],
    ["a.ts", "/* eslint-disable no-console */\nconsole.log(1);\n"],
    ["a.ts", "// @ts-expect-error reason\nconst a: number = 'x';\n"],
    ["a.ts", "// prettier-ignore\nconst a = [ 1 ];\n"],
    ["a.test.ts", "/** @vitest-environment jsdom */\n"],
    ["a.test.ts", "// @vitest-environment jsdom\n"],
    [
      "a.ts",
      "/** @public Used by the capability composer. */\nexport const a = 1;\n",
    ],
    ["a.py", "import x  # noqa: E402\n"],
    ["a.py", "import x  # noqa: E402  # Requires the path.\n"],
    ["a.py", "x = [\n]  # fmt: skip\n"],
    ["a.py", "#!/usr/bin/env python3\nx = 1\n"],
    [
      "a.rs",
      "// SAFETY: the pointer is live.\n// It is owned by the caller.\nunsafe { f() }\n",
    ],
  ])("allows the functional form in %s", (name, text) => {
    expect(kept({ [name]: text })).toEqual({});
  });

  it("rejects look-alikes and prose", () => {
    expect(kept({ "a.ts": "// eslint is nice\n// @public\n" })).toEqual({
      "a.ts": ["// eslint is nice", "// @public"],
    });
    expect(
      kept({ "a.rs": "// uses unsafe\n/// SAFETY: doc\nfn f() {}\n" })["a.rs"],
    ).toEqual(["// uses unsafe", "/// SAFETY: doc"]);
    expect(kept({ "a.py": "x = 1  # noqa\n" })).toEqual({ "a.py": ["# noqa"] });
    expect(
      kept({ "a.ts": "const a = 1;\n// #!notashebang\n" })["a.ts"],
    ).toHaveLength(1);
  });

  it("allows a shebang only on the first line", () => {
    expect(kept({ "a.py": "x = 1\n#!/bin/sh\n" })).toEqual({
      "a.py": ["#!/bin/sh"],
    });
  });
});

describe("baseline comparison", () => {
  const found = (counts) =>
    Object.fromEntries(
      Object.entries(counts).map(([name, count]) => [
        name,
        Array.from({ length: count }, (_, index) => ({
          line: index + 1,
          text: "// x",
        })),
      ]),
    );

  it("passes when counts match the baseline", () => {
    expect(compareToBaseline(found({ "a.ts": 2 }), { "a.ts": 2 })).toEqual([]);
    expect(compareToBaseline({}, {})).toEqual([]);
  });

  it("names the file and line of a comment in a file missing from the baseline", () => {
    const [problem] = compareToBaseline(found({ "new.ts": 1 }), {});
    expect(problem).toMatch(/^new\.ts:1: comment not allowed/);
  });

  it("fails when a count exceeds its baseline", () => {
    const problems = compareToBaseline(found({ "a.ts": 3 }), { "a.ts": 2 });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^a\.ts:3: comment not allowed/);
  });

  it("fails when a baseline entry is higher than the actual count", () => {
    expect(compareToBaseline(found({ "a.ts": 1 }), { "a.ts": 2 })[0]).toMatch(
      /^a\.ts: baseline allows 2 but 1 remain/,
    );
    expect(compareToBaseline({}, { "gone.ts": 1 })[0]).toMatch(
      /^gone\.ts: baseline allows 1/,
    );
  });

  it("lowers counts, drops empty files and never raises or adds", () => {
    expect(
      lowerBaseline(found({ "a.ts": 1, "b.ts": 5, "new.ts": 2 }), {
        "a.ts": 3,
        "b.ts": 2,
        "c.ts": 1,
      }),
    ).toEqual({ "a.ts": 1, "b.ts": 2 });
  });
});

describe("command", () => {
  function repository(files, baseline) {
    const root = mkdtempSync(path.join(os.tmpdir(), "comments-"));
    roots.push(root);
    execFileSync("git", ["init", "-q"], { cwd: root });
    for (const [name, text] of Object.entries({
      ...files,
      "scripts/comment-baseline.json": JSON.stringify(baseline),
    })) {
      mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      writeFileSync(path.join(root, name), text);
    }
    execFileSync("git", ["add", "-A"], { cwd: root });
    return root;
  }
  const run = (root, ...args) =>
    spawnSync(process.execPath, [checker, ...args], {
      cwd: root,
      encoding: "utf8",
    });

  it("passes on a clean tree, fails on a new comment and reports file and line", () => {
    expect(run(repository({ "a.ts": "const a = 1;\n" }, {})).status).toBe(0);
    const failing = run(repository({ "a.ts": "const a = 1;\n// new\n" }, {}));
    expect(failing.status).toBe(1);
    expect(failing.stderr).toContain("a.ts:2: comment not allowed");
  });

  it("checks untracked non-ignored files and skips gitignored files", () => {
    const root = repository({ ".gitignore": "ignored/\n" }, {});
    mkdirSync(path.join(root, "ignored"), { recursive: true });
    writeFileSync(path.join(root, "ignored/skip.ts"), "// ignored\n");
    expect(run(root).status).toBe(0);
    mkdirSync(path.join(root, "nested"), { recursive: true });
    writeFileSync(
      path.join(root, "nested/new.ts"),
      "const a = 1;\n// untracked\n",
    );
    const failing = run(root);
    expect(failing.status).toBe(1);
    expect(failing.stderr).toContain("nested/new.ts:2: comment not allowed");
  });

  it("checks exact native source scope and exempts a real Safety doc section", () => {
    const name = "src-tauri/src/check.rs";
    const good = repository(
      {
        [name]:
          "/// # Safety\n/// The caller owns the pointer.\nunsafe fn call() {}\n",
        "src-tauri/tests/other.rs": "unsafe fn outside() {}\n",
      },
      {},
    );
    expect(run(good).status).toBe(0);
    const missing = run(
      repository({ [name]: "#[cfg(any())]\nunsafe fn call() {}\n" }, {}),
    );
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(
      /src-tauri\/src\/check\.rs:2: rust-safety-note: add .*# Safety/,
    );
  });

  it("lowers the baseline in place and keeps the check green", () => {
    const root = repository({ "a.ts": "const a = 1;\n" }, { "a.ts": 3 });
    expect(run(root).status).toBe(1);
    expect(run(root, "--lower").status).toBe(0);
    expect(
      JSON.parse(
        readFileSync(path.join(root, "scripts/comment-baseline.json"), "utf8"),
      ),
    ).toEqual({});
  });
});
