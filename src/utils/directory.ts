import fs from "node:fs";
import path from "node:path";

/**
 * Traverses directories from cwd up to the repository root (stopping at .git or filesystem root)
 * to gather project configuration, manifests, and lockfiles across parent directories and workspace roots.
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
 * Returns the first existing file path found by checking each directory against each filename,
 * in order: every filename is tried in `dirs[0]`, then every filename in `dirs[1]`, and so on.
 * Returns `undefined` when no file exists.
 */
export function findFirstExistingFile(
  dirs: readonly string[],
  filenames: readonly string[],
): string | undefined {
  for (const dir of dirs) {
    for (const name of filenames) {
      const target = path.join(dir, name);
      if (fs.existsSync(target)) {
        return target;
      }
    }
  }
  return undefined;
}
