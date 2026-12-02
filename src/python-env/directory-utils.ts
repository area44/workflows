import fs from "node:fs";
import path from "node:path";

/**
 * Traverses directories from cwd up to the repository root (stopping at .git or filesystem root)
 * to gather Python project configuration, manifests, and lockfiles across parent directories and workspace roots.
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
