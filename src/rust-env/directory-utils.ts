import fs from "node:fs";
import path from "node:path";

/**
 * Traverses directories from cwd up to the repository root (stopping at .git or filesystem root)
 * so Rust project configuration, manifests, and toolchain files can be discovered across
 * parent directories and workspace roots.
 */
export function collectParentDirs(resolvedCwd: string): string[] {
  const dirs: string[] = [];
  let curr = resolvedCwd;

  while (true) {
    dirs.push(curr);
    if (fs.existsSync(path.join(curr, ".git"))) {
      break;
    }
    const parent = path.dirname(curr);
    if (parent === curr) {
      break;
    }
    curr = parent;
  }
  return dirs;
}

/**
 * Returns true when `candidate` is `root` or lies underneath it (path containment, not equality).
 * Uses segment-aware comparison so a valid child directory whose name begins with `..`
 * (e.g. `..shared`) is still recognized as inside `root`, while a real parent (`..`) is not.
 */
export function isWithin(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Compiles the body (no `^`/`$` anchors) of a single path-segment glob. Supports `*`, `?`, and
 * `[...]` character classes (with `[!...]` negation), matching Cargo's glob semantics. A `/`
 * never appears inside a segment, so `*`/`?` are equivalent to `[^/]*`/`[^/]` here.
 */
function segmentToRegexBody(segment: string): string {
  let body = "";
  let i = 0;
  while (i < segment.length) {
    const char = segment[i];
    if (char === "*") {
      body += "[^/]*";
      i++;
      continue;
    }
    if (char === "?") {
      body += "[^/]";
      i++;
      continue;
    }
    if (char === "[") {
      let j = i + 1;
      let negate = false;
      if (segment[j] === "!") {
        negate = true;
        j++;
      }
      let charClass = "";
      while (j < segment.length && segment[j] !== "]") {
        charClass += segment[j];
        j++;
      }
      if (j >= segment.length) {
        // Unclosed bracket: treat `[` literally.
        body += "\\[";
        i++;
        continue;
      }
      body += `[${negate ? "^" : ""}${charClass.replace(/\\/g, "\\\\")}]`;
      i = j + 1;
      continue;
    }
    if ("./+^$()|{}\\".includes(char)) {
      body += "\\" + char;
      i++;
      continue;
    }
    body += char;
    i++;
  }
  return body;
}

/** Compiles a single path-segment glob (no `/`) into an anchored regular expression. */
export function segmentToRegex(segment: string): RegExp {
  return new RegExp("^" + segmentToRegexBody(segment) + "$");
}

/**
 * Compiles a full relative-path glob into a regular expression using the same per-segment
 * semantics as {@link segmentToRegex}, plus `**` for zero-or-more whole segments. This is the
 * single matcher used for both `members` and `exclude` so their character-class handling is
 * consistent (e.g. `crates/[ab]eta`).
 */
export function globToPathRegex(glob: string): RegExp {
  const normalized = glob.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "");
  if (normalized === "." || normalized === "") {
    return /^$/;
  }

  const segments = normalized.split("/");
  let regexStr = "^";
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment === "**") {
      // `**` matches zero or more whole segments (trailing `**` matches any remainder).
      regexStr += i === segments.length - 1 ? ".*" : "(?:[^/]+/)*";
      continue;
    }
    regexStr += segmentToRegexBody(segment);
    if (i < segments.length - 1) {
      regexStr += "/";
    }
  }
  regexStr += "$";
  return new RegExp(regexStr);
}

/** Returns true when `relPath` matches any glob, using Cargo glob semantics. */
export function isDirectoryMatchedByGlobs(relPath: string, globs: string[]): boolean {
  let normRelPath = relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "");
  if (normRelPath === ".") {
    normRelPath = "";
  }
  for (const glob of globs) {
    if (globToPathRegex(glob).test(normRelPath)) {
      return true;
    }
  }
  return false;
}
