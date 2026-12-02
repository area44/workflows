import picomatch from "picomatch";

import { normalizePath } from "@/utils/path";

type GlobMatcher = ReturnType<typeof picomatch>;

/**
 * picomatch options chosen to preserve the legacy custom glob behavior:
 * - `dot: true` so `*`/`?` match names starting with `.` (e.g. `..shared`, `.config`)
 *   the same way the old `[^/]*` / `[^/]` regexes did.
 */
const PICOMATCH_OPTIONS = { dot: true };

const matcherCache = new Map<string, GlobMatcher>();

/**
 * Creates (and caches) a picomatch matcher for `glob` with consistent options.
 */
export function makeMatcher(glob: string): GlobMatcher {
  let matcher = matcherCache.get(glob);
  if (!matcher) {
    matcher = picomatch(glob, PICOMATCH_OPTIONS);
    matcherCache.set(glob, matcher);
  }
  return matcher;
}

/**
 * Returns true when `relPath` matches any of the `globs`, using picomatch for glob matching.
 *
 * Pattern semantics (ordered, like gitignore):
 * - Patterns are evaluated in order; the last matching pattern wins.
 * - A glob starting with `!` is a negative pattern: it un-matches a path.
 * - `.` and `""` as a path refer to the workspace root itself.
 * - `.` and `""` as globs match only the root (empty path).
 * - Windows backslashes, leading `./`, and trailing slashes are normalized before matching.
 */
export function isDirectoryMatchedByGlobs(relPath: string, globs: string[]): boolean {
  const normalizedPath = normalizePath(relPath);

  if (normalizedPath === ".") {
    return globs.some((g) => {
      const ng = normalizePath(g);
      return ng === "" || ng === ".";
    });
  }

  let matched = false;
  for (const glob of globs) {
    const normalizedGlob = normalizePath(glob);
    if (normalizedGlob === "." || normalizedGlob === "") {
      if (normalizedPath === "") {
        matched = true;
      }
      continue;
    }

    const isNegative = normalizedGlob.startsWith("!");
    const pattern = isNegative ? normalizedGlob.slice(1) : normalizedGlob;
    const result = makeMatcher(pattern)(normalizedPath);
    if (result) {
      matched = !isNegative;
    }
  }
  return matched;
}
