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
 * Patterns are matched with OR semantics: the first matching pattern returns true.
 * `.` and `""` as a path refer to the workspace root itself.
 * `.` and `""` as globs match only the root (empty path).
 * Windows backslashes, leading `./`, and trailing slashes are normalized before matching.
 * There is no gitignore-style `!` negation; exclude lists are honored by the caller.
 */
export function isDirectoryMatchedByGlobs(relPath: string, globs: string[]): boolean {
  const normalizedPath = normalizePath(relPath);

  return globs.some((glob) => {
    const normalizedGlob = normalizePath(glob);
    if (normalizedGlob === "." || normalizedGlob === "") {
      return normalizedPath === "" || normalizedPath === ".";
    }
    return makeMatcher(normalizedGlob)(normalizedPath);
  });
}
