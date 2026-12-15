import fs from "node:fs";
import path from "node:path";

export interface ScanResult {
  found: boolean;
  complete: boolean;
  visited: number;
}

export interface DirectoryScanResult<T> extends ScanResult {
  matches: T[];
}

export interface ScanOptions {
  excludedDirs?: readonly string[];
  maxDirs: number;
  maxDepth?: number;
  match: (entries: fs.Dirent[], currentDir: string) => boolean | "prune";
  shouldDescend?: (entry: fs.Dirent) => boolean;
}

export interface CollectScanOptions<T> {
  excludedDirs?: readonly string[];
  maxDirs: number;
  maxDepth?: number;
  collect: (entries: fs.Dirent[], currentDir: string) => T[];
  prune?: (entries: fs.Dirent[], currentDir: string) => boolean;
  shouldDescend?: (entry: fs.Dirent) => boolean;
}

interface TraverseOptions {
  excludedDirs?: readonly string[];
  maxDirs: number;
  maxDepth?: number;
  shouldDescend?: (entry: fs.Dirent) => boolean;
  visit: (entries: fs.Dirent[], currentDir: string) => "stop" | "prune" | void;
}

function traverseDirectory(
  root: string,
  options: TraverseOptions,
): { complete: boolean; visited: number; stopped: boolean } {
  if (!fs.existsSync(root)) {
    return { complete: true, visited: 0, stopped: false };
  }

  const excluded = new Set(options.excludedDirs ?? []);
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let head = 0;
  let visited = 0;
  let incomplete = false;

  while (head < queue.length) {
    if (visited >= options.maxDirs) {
      return { complete: false, visited, stopped: false };
    }
    const { dir: currentDir, depth } = queue[head++];
    visited++;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      // Unreadable directory: mark scan incomplete (absence is best-effort) but
      // continue exploring the remaining queued branches.
      incomplete = true;
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const outcome = options.visit(entries, currentDir);
    if (outcome === "stop") {
      return { complete: head >= queue.length && !incomplete, visited, stopped: true };
    }
    if (outcome === "prune") {
      continue;
    }
    if (options.maxDepth !== undefined && depth >= options.maxDepth) {
      continue;
    }
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !excluded.has(entry.name) &&
        (options.shouldDescend?.(entry) ?? true)
      ) {
        const candidate = path.join(currentDir, entry.name);
        // Do not descend into nested git repositories: they are separate projects/scopes
        // (e.g. a checked-out action source) and must not be folded into this scan.
        if (fs.existsSync(path.join(candidate, ".git"))) {
          continue;
        }
        queue.push({ dir: candidate, depth: depth + 1 });
      }
    }
  }

  return { complete: head >= queue.length && !incomplete, visited, stopped: false };
}

export function scanDirectory(root: string, options: ScanOptions): ScanResult {
  let found = false;
  const result = traverseDirectory(root, {
    excludedDirs: options.excludedDirs,
    maxDirs: options.maxDirs,
    maxDepth: options.maxDepth,
    shouldDescend: options.shouldDescend,
    visit: (entries, currentDir) => {
      const outcome = options.match(entries, currentDir);
      if (outcome === true) {
        found = true;
        return "stop";
      }
      if (outcome === "prune") {
        return "prune";
      }
      return undefined;
    },
  });
  return { found, complete: result.complete, visited: result.visited };
}

export function collectDirectoryMatches<T>(
  root: string,
  options: CollectScanOptions<T>,
): DirectoryScanResult<T> {
  const matches: T[] = [];
  const result = traverseDirectory(root, {
    excludedDirs: options.excludedDirs,
    maxDirs: options.maxDirs,
    maxDepth: options.maxDepth,
    shouldDescend: options.shouldDescend,
    visit: (entries, currentDir) => {
      matches.push(...options.collect(entries, currentDir));
      if (options.prune?.(entries, currentDir)) {
        return "prune";
      }
      return undefined;
    },
  });
  return {
    found: matches.length > 0,
    complete: result.complete,
    visited: result.visited,
    matches,
  };
}

export const scanDirectoryCollect = collectDirectoryMatches;
export const collectFromDirectory = collectDirectoryMatches;
