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
