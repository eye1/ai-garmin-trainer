import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const TS_KINDS = new Map([
  [".ts", ts.ScriptKind.TS],
  [".tsx", ts.ScriptKind.TSX],
  [".js", ts.ScriptKind.JS],
  [".mjs", ts.ScriptKind.JS],
  [".cjs", ts.ScriptKind.JS],
]);

const C_LIKE = new Map([
  [".rs", (text) => scanRust(text).found],
  [".swift", scanSwift],
  [".css", scanCss],
]);

const HASH_LIKE = new Map([
  [".sh", scanShell],
  [".toml", scanToml],
  [".yml", scanYaml],
  [".yaml", scanYaml],
]);

export const COMMENT_EXTENSIONS = [
  ...TS_KINDS.keys(),
  ".py",
  ".html",
  ...C_LIKE.keys(),
  ...HASH_LIKE.keys(),
];

const scannerDirectory = path.dirname(fileURLToPath(import.meta.url));

function lineLocator(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++)
    if (text[i] === "\n") starts.push(i + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}

function collector(text) {
  const lineAt = lineLocator(text);
  const found = [];
  return {
    found,
    add(start, end) {
      found.push({
        line: lineAt(start),
        text: text.slice(start, end),
        start,
        end,
      });
    },
  };
}

function scanTypeScript(extension, text) {
  const source = ts.createSourceFile(
    "file",
    text,
    ts.ScriptTarget.Latest,
    false,
    TS_KINDS.get(extension),
  );
  const { found, add } = collector(text);
  const seen = new Set();
  const take = (ranges) => {
    for (const range of ranges ?? []) {
      if (seen.has(range.pos)) continue;
      seen.add(range.pos);
      add(range.pos, range.end);
    }
  };
  const visit = (node) => {
    if (
      node.kind >= ts.SyntaxKind.FirstJSDocNode &&
      node.kind <= ts.SyntaxKind.LastJSDocNode
    )
      return;
    const children = node.getChildren(source);
    if (children.length) {
      for (const child of children) visit(child);
      return;
    }
    if (node.kind === ts.SyntaxKind.JsxText) return;
    take(ts.getLeadingCommentRanges(text, node.pos));
    take(ts.getTrailingCommentRanges(text, node.pos));
  };
  visit(source);
  return found.sort((x, y) => x.line - y.line);
}

function skipQuoted(text, index, quote) {
  for (let i = index + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === quote) return i + 1;
  }
  return text.length;
}

function lineEnd(text, index) {
  const end = text.indexOf("\n", index);
  return end === -1 ? text.length : end;
}

function blockEnd(text, index, nested) {
  let depth = 1;
  let i = index + 2;
  while (i < text.length) {
    if (nested && text.startsWith("/*", i)) {
      depth++;
      i += 2;
    } else if (text.startsWith("*/", i)) {
      depth--;
      i += 2;
      if (!depth) return i;
    } else i++;
  }
  return text.length;
}

function rawStringEnd(text, index, prefixLength) {
  let i = index + prefixLength;
  let hashes = 0;
  while (text[i] === "#") {
    hashes++;
    i++;
  }
  if (text[i] !== '"') return -1;
  const close = `"${"#".repeat(hashes)}`;
  const end = text.indexOf(close, i + 1);
  return end === -1 ? text.length : end + close.length;
}

function scanRust(text, keepTokens = false) {
  const { found, add } = collector(text);
  const lineAt = lineLocator(text);
  const tokens = [];
  const identifier = /(?:r#)?[\p{XID_Start}_][\p{XID_Continue}]*/uy;
  const rawString = /(?:[bc])?r#*"/y;
  let i = 0;
  while (i < text.length) {
    const start = i;
    const c = text[i];
    let value = c;
    rawString.lastIndex = i;
    identifier.lastIndex = i;
    if (/\s/.test(c)) {
      i++;
      continue;
    } else if (text.startsWith("//", i)) {
      i = lineEnd(text, i);
      add(start, i);
      continue;
    } else if (text.startsWith("/*", i)) {
      i = blockEnd(text, i, true);
      add(start, i);
      continue;
    } else if (c === '"') i = skipQuoted(text, i, '"');
    else if (c === "'") {
      if (text[i + 1] === "\\") i = skipQuoted(text, i, "'");
      else {
        const length = (text.codePointAt(i + 1) ?? 0) > 0xffff ? 2 : 1;
        i += text[i + 1 + length] === "'" ? length + 2 : 1;
      }
    } else if (rawString.test(text)) {
      const end = rawStringEnd(text, i, c === "r" ? 1 : 2);
      i = end === -1 ? text.length : end;
      value = '"';
    } else {
      const word = identifier.exec(text)?.[0];
      if (word) value = word;
      i += value.length;
    }
    if (keepTokens) tokens.push({ value, line: lineAt(start) });
  }
  return { found, tokens };
}

function rustUnsafeKind(tokens, index) {
  let next = index + 1;
  const at = (offset) => tokens[offset]?.value;
  if (at(next) === "{") return "block";
  if (at(next) === "impl") return "impl";
  if (at(next) === "extern") {
    next++;
    if (at(next) === '"') next++;
  }
  if (at(next) === "fn" && /^(?:r#)?[\p{XID_Start}_]/u.test(at(next + 1) ?? ""))
    return "fn";
}

function rustSafetyAnchor(tokens, index) {
  const line = tokens[index].line;
  let first = index;
  while (tokens[first - 1]?.line === line) first--;
  let at = first;
  while (tokens[at - 1]?.value === "]") {
    let depth = 1;
    let i = at - 2;
    for (; i >= 0; i--) {
      if (tokens[i].value === "]") depth++;
      if (tokens[i].value === "[" && --depth === 0) break;
    }
    if (tokens[i - 1]?.value !== "#") break;
    at = i - 1;
  }
  if (at !== first && tokens[at - 1]?.line === tokens[at].line) return line;
  return tokens[at].line;
}

function attachedRustNote(comments, line, kind) {
  const last = comments.get(line - 1);
  if (!last) return;
  if (kind === "fn" && /^\/\/\/(?!\/)/.test(last.text)) {
    const section = [];
    let hasInvariant = false;
    for (let i = line - 1; i > 0; i--) {
      const comment = comments.get(i);
      const body = /^\/\/\/(?!\/)(.*)/.exec(comment?.text ?? "")?.[1].trim();
      if (body === undefined) break;
      section.push(comment);
      if (body === "# Safety") return hasInvariant ? section : undefined;
      if (body.startsWith("#")) break;
      if (body) hasInvariant = true;
    }
  } else {
    for (let i = line - 1; i > 0; i--) {
      const comment = comments.get(i);
      if (!/^\/\/(?![/!])/.test(comment?.text ?? "")) break;
      if (/^\/\/\s*SAFETY:/.test(comment.text))
        return /^\/\/\s*SAFETY:\s+\S/.test(comment.text)
          ? [comment]
          : undefined;
    }
  }
}

export function scanRustSafety(text) {
  const { found, tokens } = scanRust(text, true);
  const lines = text.split("\n");
  const comments = new Map(
    found
      .filter(
        (comment) =>
          comment.text.startsWith("//") &&
          lines[comment.line - 1].trimStart().startsWith("//"),
      )
      .map((comment) => [comment.line, comment]),
  );
  const used = new Set();
  const docNotes = new Set();
  const missing = [];
  for (const [index, token] of tokens.entries()) {
    if (token.value !== "unsafe") continue;
    const kind = rustUnsafeKind(tokens, index);
    if (!kind) continue;
    const anchor = rustSafetyAnchor(tokens, index);
    const note =
      attachedRustNote(comments, token.line, kind) ??
      (anchor !== token.line
        ? attachedRustNote(comments, anchor, kind)
        : undefined);
    const start = note?.at(-1).start;
    if (start === undefined || used.has(start)) {
      missing.push({ line: token.line, kind });
    } else {
      used.add(start);
      for (const comment of note)
        if (comment.text.startsWith("///")) docNotes.add(comment.start);
    }
  }
  return { missing, docNotes };
}

function scanSwift(text) {
  const { found, add } = collector(text);
  const string = (start) => {
    let hashes = 0;
    let i = start;
    while (text[i] === "#") {
      hashes++;
      i++;
    }
    const multiline = text.startsWith('"""', i);
    const quote = multiline ? '"""' : '"';
    const close = quote + "#".repeat(hashes);
    const escape = `\\${"#".repeat(hashes)}`;
    i += quote.length;
    while (i < text.length) {
      if (text.startsWith(escape + "(", i))
        i = code(i + escape.length + 1, true);
      else if (text.startsWith(escape, i)) i += escape.length + 1;
      else if (text.startsWith(close, i)) return i + close.length;
      else i++;
    }
    return text.length;
  };
  const code = (start, untilParenthesis) => {
    let depth = 0;
    let i = start;
    while (i < text.length) {
      const c = text[i];
      if (text.startsWith("//", i)) {
        const end = lineEnd(text, i);
        add(i, end);
        i = end;
      } else if (text.startsWith("/*", i)) {
        const end = blockEnd(text, i, true);
        add(i, end);
        i = end;
      } else if (c === '"' || (c === "#" && /^#+"/.test(text.slice(i, i + 40))))
        i = string(i);
      else {
        if (c === "(") depth++;
        else if (c === ")") {
          if (untilParenthesis && depth === 0) return i + 1;
          depth--;
        }
        i++;
      }
    }
    return text.length;
  };
  code(0, false);
  return found;
}

function scanCss(text) {
  const { found, add } = collector(text);
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (text.startsWith("/*", i)) {
      const end = blockEnd(text, i, false);
      add(i, end);
      i = end;
    } else if (c === '"' || c === "'") i = skipQuoted(text, i, c);
    else i++;
  }
  return found;
}

function scanHtml(text) {
  const { found, add } = collector(text);
  for (let i = text.indexOf("<!--"); i !== -1;) {
    const close = text.indexOf("-->", i + 4);
    const end = close === -1 ? text.length : close + 3;
    add(i, end);
    i = text.indexOf("<!--", end);
  }
  return found;
}

function scanShell(text) {
  const { found, add } = collector(text);
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") i += 2;
    else if (c === "'") {
      const end = text.indexOf("'", i + 1);
      i = end === -1 ? text.length : end + 1;
    } else if (c === '"') i = skipQuoted(text, i, '"');
    else if (c === "#" && (i === 0 || /[\s;&|(]/.test(text[i - 1]))) {
      const end = lineEnd(text, i);
      add(i, end);
      i = end;
    } else i++;
  }
  return found;
}

function scanToml(text) {
  const { found, add } = collector(text);
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (text.startsWith('"""', i)) {
      let end = text.indexOf('"""', i + 3);
      while (end !== -1 && text[end - 1] === "\\")
        end = text.indexOf('"""', end + 1);
      i = end === -1 ? text.length : end + 3;
    } else if (text.startsWith("'''", i)) {
      const end = text.indexOf("'''", i + 3);
      i = end === -1 ? text.length : end + 3;
    } else if (c === '"') i = skipQuoted(text, i, '"');
    else if (c === "'") {
      const end = lineEnd(text, i);
      const close = text.indexOf("'", i + 1);
      i = close === -1 || close > end ? end : close + 1;
    } else if (c === "#") {
      const end = lineEnd(text, i);
      add(i, end);
      i = end;
    } else i++;
  }
  return found;
}

function scanYaml(text) {
  const { found, add } = collector(text);
  const blockIndicator = /(?:^|[\s:-])[|>][+-]?[1-9]?\s*(?:#.*)?$/;
  let offset = 0;
  let blockColumn = -1;
  for (const line of text.split("\n")) {
    const indent = line.length - line.trimStart().length;
    if (blockColumn >= 0 && (line.trim() === "" || indent > blockColumn)) {
      offset += line.length + 1;
      continue;
    }
    blockColumn = -1;
    let quote = "";
    let previous = "";
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quote) {
        if (quote === '"' && c === "\\") i++;
        else if (c === quote) quote = "";
      } else if (
        (c === '"' || c === "'") &&
        (previous === "" || ":-,[{".includes(previous))
      )
        quote = c;
      else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
        add(offset + i, offset + line.length);
        break;
      }
      if (!/\s/.test(c)) previous = c;
    }
    const code = line.replace(/\s+#.*$/, "");
    if (blockIndicator.test(code)) blockColumn = indent;
    offset += line.length + 1;
  }
  return found;
}

function scanPython(files) {
  const names = Object.keys(files);
  if (!names.length) return {};
  const interpreter = process.platform === "win32" ? "python" : "python3";
  const result = spawnSync(
    interpreter,
    [path.join(scannerDirectory, "comment_tokens.py")],
    {
      input: JSON.stringify(files),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0)
    throw new Error(
      `Python comment tokenizer failed: ${result.error?.message ?? result.stderr.slice(0, 500)}`,
    );
  return JSON.parse(result.stdout);
}

export function scanComments(files) {
  const comments = {};
  const python = {};
  for (const [name, text] of Object.entries(files)) {
    const extension = path.extname(name);
    if (extension === ".py") python[name] = text;
    else if (TS_KINDS.has(extension))
      comments[name] = scanTypeScript(extension, text);
    else if (extension === ".html") comments[name] = scanHtml(text);
    else if (C_LIKE.has(extension))
      comments[name] = C_LIKE.get(extension)(text);
    else if (HASH_LIKE.has(extension))
      comments[name] = HASH_LIKE.get(extension)(text);
  }
  for (const [name, found] of Object.entries(scanPython(python)))
    comments[name] = found.map(([line, text, start, end]) => ({
      line,
      text,
      start,
      end,
    }));
  return comments;
}
