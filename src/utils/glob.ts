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
 * Preserves the legacy semantics:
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

  return globs.some((glob) => {
    const normalizedGlob = normalizePath(glob);
    if (normalizedGlob === "." || normalizedGlob === "") {
      return normalizedPath === "";
    }
    return makeMatcher(normalizedGlob)(normalizedPath);
  });
}
