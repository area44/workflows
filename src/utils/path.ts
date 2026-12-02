export function normalizePath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "");
}

export function normalizeGlob(glob: string): string {
  return normalizePath(glob);
}
