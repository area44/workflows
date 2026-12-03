import fs from "node:fs";
import path from "node:path";

import { isWithin } from "./directory";

/**
 * Result of a bounded directory scan.
 *
 * - `found`: whether a matching entry was encountered.
 * - `complete`: whether the scan finished without hitting the directory limit.
 *   When `false`, the result is best-effort: absence of a match is not definitive.
 * - `visited`: number of directories read.
 */
export interface ScanResult {
  found: boolean;
  complete: boolean;
  visited: number;
}

/**
 * Options for {@link scanDirectory}.
 */
export interface ScanOptions {
  /** Directories to skip by name (e.g. `node_modules`, `.git`). */
  excludedDirs?: readonly string[];
  /** Maximum number of directories to read before stopping. */
  maxDirs: number;
  /** Predicate evaluated on each directory's entries; return true to stop and report found. */
  match: (entries: fs.Dirent[], currentDir: string) => boolean | "prune";
  /** Optional predicate to decide whether to descend into a subdirectory. */
  shouldDescend?: (entry: fs.Dirent, currentDir: string) => boolean;
}

/**
 * Traverses a directory tree breadth-first, bounded by `maxDirs` directory reads.
 *
 * Skips directories whose name is listed in `excludedDirs`. The `match` predicate inspects
 * each directory's entries; return `true` to report a match and stop, or `"prune"` to report a
 * match but avoid descending further into that directory. Use `shouldDescend` to skip
 * subdirectories (e.g. dependency caches, build output, VCS metadata).
 *
 * Returns a `ScanResult` so callers can distinguish a complete negative result from an
 * incomplete (limit-exhausted) scan.
 */
export function scanDirectory(root: string, options: ScanOptions): ScanResult {
  const { excludedDirs = [], maxDirs, match, shouldDescend } = options;
  const excluded = new Set(excludedDirs);

  if (!fs.existsSync(root)) {
    return { found: false, complete: true, visited: 0 };
  }

  const queue: string[] = [root];
  let head = 0;
  let visited = 0;

  while (head < queue.length && visited < maxDirs) {
    const currentDir = queue[head++];
    visited++;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    const outcome = match(entries, currentDir);
    if (outcome === true) {
      return { found: true, complete: true, visited };
    }
    if (outcome === "prune") {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (excluded.has(entry.name)) continue;
      if (shouldDescend && !shouldDescend(entry, currentDir)) continue;
      const candidate = path.join(currentDir, entry.name);
      if (shouldDescend && !isWithin(root, candidate)) continue;
      queue.push(candidate);
    }
  }

  // The scan is complete only when the queue was fully drained. Exiting because
  // `visited >= maxDirs` means the limit was reached before the tree was exhausted,
  // so a negative result is best-effort, not definitive.
  return { found: false, complete: head >= queue.length, visited };
}

export { isWithin };
