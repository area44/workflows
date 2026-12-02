import fs from "node:fs";
import path from "node:path";

import type { ParsedToml } from "./types";

import { isDirectoryMatchedByGlobs } from "./directory-utils";
import { parseTomlFile } from "./toml-parser";
import { isObject } from "./types";

export interface CargoWorkspaceConfig {
  members: string[];
  exclude: string[];
  defaultMembers?: string[];
}

/**
 * Reads the `[workspace]` table from a Cargo.toml in `dir`, returning a normalized config
 * when the table declares at least one member glob. Returns null when absent or invalid.
 */
export function getWorkspaceConfigInDir(dir: string): CargoWorkspaceConfig | null {
  const cargoToml = parseTomlFile(path.join(dir, "Cargo.toml"));
  if (cargoToml?.success !== true) {
    return null;
  }
  const workspace = cargoToml.data.workspace;
  if (!isObject(workspace)) {
    return null;
  }

  const members = Array.isArray(workspace.members)
    ? workspace.members.filter((m): m is string => typeof m === "string")
    : [];
  if (members.length === 0) {
    return null;
  }

  const exclude = Array.isArray(workspace.exclude)
    ? workspace.exclude.filter((e): e is string => typeof e === "string")
    : [];
  const defaultMembers = Array.isArray(workspace.defaultMembers)
    ? workspace.defaultMembers.filter((m): m is string => typeof m === "string")
    : undefined;

  return { members, exclude, defaultMembers };
}

/**
 * Resolves the concrete member directories (those containing a Cargo.toml) for a workspace
 * config rooted at `wsRootDir`. Member globs that match no directory are ignored.
 */
export function resolveWorkspaceMembers(wsRootDir: string, config: CargoWorkspaceConfig): string[] {
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const member of config.members) {
    for (const memberPath of expandMemberPaths(wsRootDir, member)) {
      if (seen.has(memberPath)) {
        continue;
      }
      if (isExcluded(wsRootDir, memberPath, config.exclude)) {
        continue;
      }
      if (!fs.existsSync(path.join(memberPath, "Cargo.toml"))) {
        continue;
      }
      seen.add(memberPath);
      resolved.push(memberPath);
    }
  }

  return resolved;
}

/** Returns true when `memberPath` matches any exclude glob relative to the workspace root. */
function isExcluded(wsRootDir: string, memberPath: string, exclude: readonly string[]): boolean {
  if (exclude.length === 0) {
    return false;
  }
  const relPath = path
    .relative(path.resolve(wsRootDir), path.resolve(memberPath))
    .replace(/\\/g, "/");
  const effectiveRelPath = relPath === "" ? "." : relPath;
  return isDirectoryMatchedByGlobs(effectiveRelPath, exclude as string[]);
}

/**
 * Expands a single member glob (e.g. "crates/*", "crates/foo", ".") into every concrete
 * directory it matches relative to the workspace root. A literal path yields zero or one
 * result; a glob yields all matching child directories.
 */
function expandMemberPaths(wsRootDir: string, member: string): string[] {
  const normalized = member.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "");
  if (normalized === "" || normalized === ".") {
    return [wsRootDir];
  }

  // Fast path: literal directory (no glob metacharacters).
  if (!/[*?]/.test(normalized)) {
    const candidate = path.join(wsRootDir, normalized);
    return fs.existsSync(candidate) ? [candidate] : [];
  }

  // Glob path: match children of the static prefix directory.
  const segments = normalized.split("/");
  const wildcardIndex = segments.findIndex((s) => s.includes("*") || s.includes("?"));
  if (wildcardIndex <= 0) {
    return [];
  }
  const staticPrefix = segments.slice(0, wildcardIndex).join("/");
  const baseDir = staticPrefix ? path.join(wsRootDir, staticPrefix) : wsRootDir;
  if (!fs.existsSync(baseDir)) {
    return [];
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const matches: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const relPath = `${staticPrefix ? staticPrefix + "/" : ""}${entry.name}`;
    if (isDirectoryMatchedByGlobs(relPath, [normalized])) {
      matches.push(path.join(wsRootDir, relPath));
    }
  }
  return matches;
}

/**
 * Determines whether `childDir` is a member of the workspace rooted at `wsRootDir`, honoring
 * exclude globs. A workspace root always counts as a member of itself.
 */
export function isWorkspaceMember(
  wsRootDir: string,
  childDir: string,
  config: CargoWorkspaceConfig,
): boolean {
  const resolvedWsRoot = path.resolve(wsRootDir);
  const resolvedChild = path.resolve(childDir);
  if (resolvedChild === resolvedWsRoot) {
    return true;
  }

  const relPath = path.relative(resolvedWsRoot, resolvedChild).replace(/\\/g, "/");
  if (relPath.startsWith("..") || path.isAbsolute(relPath)) {
    return false;
  }

  const effectiveRelPath = relPath === "" ? "." : relPath;

  if (config.exclude.length > 0 && isDirectoryMatchedByGlobs(effectiveRelPath, config.exclude)) {
    return false;
  }

  if (!isDirectoryMatchedByGlobs(effectiveRelPath, config.members)) {
    return false;
  }

  return fs.existsSync(path.join(resolvedChild, "Cargo.toml"));
}

/**
 * Finds the nearest ancestor workspace root (a Cargo.toml with a [workspace] table) that
 * contains `childDir` as a member. Returns null when no enclosing workspace is found.
 */
export function findWorkspaceRoot(
  dirs: string[],
  childDir: string,
): { dir: string; toml: ParsedToml; config: CargoWorkspaceConfig } | null {
  for (const dir of dirs) {
    const config = getWorkspaceConfigInDir(dir);
    if (config && isWorkspaceMember(dir, childDir, config)) {
      const toml = parseTomlFile(path.join(dir, "Cargo.toml"));
      if (toml) {
        return { dir, toml, config };
      }
    }
  }
  return null;
}
