import fs from "node:fs";
import path from "node:path";

import { isDirectoryMatchedByGlobs, makeMatcher } from "@/utils/glob";

import type { ParsedToml } from "./types";

import { isWithin } from "./directory-utils";
import { parseTomlFile } from "./toml-parser";
import { isObject } from "./types";

export interface CargoWorkspaceConfig {
  members: string[];
  exclude: string[];
  defaultMembers?: string[];
}

export interface ResolvedWorkspaceRoot {
  dir: string;
  toml: ParsedToml;
  config: CargoWorkspaceConfig;
  /** Concrete member directories (explicit globs + path dependencies) containing a Cargo.toml. */
  members: string[];
}

/** Directories never traversed while expanding `**` member globs (build output, VCS, deps). */
const GLOB_TRAVERSAL_SKIP: ReadonlySet<string> = new Set([".git", "target", "node_modules"]);

/** Dependency tables that may declare `path` dependencies inside a Cargo.toml. */
const DEPENDENCY_TABLE_KEYS = ["dependencies", "dev-dependencies", "build-dependencies"] as const;

/**
 * Reads the `[workspace]` table from a Cargo.toml in `dir`, returning a normalized config when
 * the table exists and is valid. An empty `[workspace]` (no `members`) is valid: Cargo allows a
 * root package to declare a workspace whose members come entirely from path dependencies. Returns
 * null only when the manifest is absent/invalid or has no `[workspace]` table.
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

  const exclude = Array.isArray(workspace.exclude)
    ? workspace.exclude.filter((e): e is string => typeof e === "string")
    : [];
  const defaultMembers = Array.isArray(workspace.defaultMembers)
    ? workspace.defaultMembers.filter((m): m is string => typeof m === "string")
    : undefined;

  return { members, exclude, defaultMembers };
}

/**
 * Resolves the concrete member directories for a workspace config rooted at `wsRootDir`.
 *
 * A directory is a member when it contains a Cargo.toml and is either:
 * - matched by an explicit `members` glob (Cargo glob semantics: `*`, `?`, `**`, `[...]`),
 * - or reachable as a `path` dependency of another member inside the workspace directory
 *   (Cargo auto-includes such path dependencies as members).
 *
 * `exclude` globs are honored for both sources. The workspace root itself is always a member.
 */
export function resolveWorkspaceMembers(wsRootDir: string, config: CargoWorkspaceConfig): string[] {
  const resolved: string[] = [];
  const seen = new Set<string>();
  const rootResolved = path.resolve(wsRootDir);

  const add = (candidate: string): boolean => {
    const resolvedCandidate = path.resolve(candidate);
    if (seen.has(resolvedCandidate)) {
      return false;
    }
    if (
      resolvedCandidate !== rootResolved &&
      isExcluded(wsRootDir, resolvedCandidate, config.exclude)
    ) {
      return false;
    }
    if (!fs.existsSync(path.join(resolvedCandidate, "Cargo.toml"))) {
      return false;
    }
    seen.add(resolvedCandidate);
    resolved.push(resolvedCandidate);
    return true;
  };

  // A root manifest that also declares [package] is itself a member (a virtual manifest root
  // with only [workspace] is not).
  const rootToml = parseTomlFile(path.join(wsRootDir, "Cargo.toml"));
  if (rootToml?.success === true && isObject(rootToml.data.package)) {
    add(wsRootDir);
  }

  // `[workspace.dependencies]` at the root backs inherited `{ workspace = true }` dependencies.
  const rootWorkspace =
    rootToml?.success === true && isObject(rootToml.data.workspace)
      ? (rootToml.data.workspace as Record<string, unknown>)
      : undefined;
  const wsDeps =
    rootWorkspace && isObject(rootWorkspace.dependencies)
      ? (rootWorkspace.dependencies as Record<string, unknown>)
      : undefined;

  // Explicit member globs.
  for (const member of config.members) {
    for (const memberPath of expandMemberPaths(wsRootDir, member)) {
      add(memberPath);
    }
  }

  // Path dependencies of members that live inside the workspace directory are members too.
  // Iterate to a fixpoint so transitive path dependencies are included (bounded by seen set).
  const queue = [...resolved];
  for (let i = 0; i < queue.length; i++) {
    const memberDir = queue[i];
    const toml = parseTomlFile(path.join(memberDir, "Cargo.toml"));
    if (toml?.success !== true) {
      continue;
    }
    for (const depPath of extractPathDependencies(toml.data, memberDir, wsDeps, wsRootDir)) {
      if (!isWithin(rootResolved, depPath)) {
        continue;
      }
      if (add(depPath)) {
        queue.push(path.resolve(depPath));
      }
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
 * Expands a single member glob into every concrete directory it matches relative to the
 * workspace root, walking the filesystem segment by segment. Supports `*`, `?`, `**`,
 * `[...]` character classes, brace expansion (`{a,b}`), and extglob (`@(a|b)`, `+(a)`, etc.)
 * via picomatch, with wildcards allowed in any segment (including the first).
 */
function expandMemberPaths(wsRootDir: string, member: string): string[] {
  const normalized = member.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "");
  if (normalized === "" || normalized === ".") {
    return [wsRootDir];
  }

  let current: string[] = [wsRootDir];
  for (const segment of normalized.split("/")) {
    if (segment === "**") {
      // `**` matches the current directory and every descendant directory.
      current = current.flatMap((dir) => collectDirTree(dir));
      continue;
    }

    if (!/[?*[\]{}@+!()|,]/.test(segment)) {
      // Literal segment: descend only where the child exists.
      current = current
        .map((dir) => path.join(dir, segment))
        .filter((candidate) => fs.existsSync(candidate));
      continue;
    }

    const matcher = makeMatcher(segment);
    const next: string[] = [];
    for (const dir of current) {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && matcher(entry.name)) {
          next.push(path.join(dir, entry.name));
        }
      }
    }
    current = next;
  }

  return current;
}

/** Returns `root` plus every descendant directory, skipping build/VCS/dependency directories. */
function collectDirTree(root: string): string[] {
  const result: string[] = [];
  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    result.push(dir);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !GLOB_TRAVERSAL_SKIP.has(entry.name)) {
        stack.push(path.join(dir, entry.name));
      }
    }
  }
  return result;
}

/**
 * Extracts absolute candidate paths for `path` dependencies declared by a member manifest.
 * Covers `[dependencies]`, `[dev-dependencies]`, `[build-dependencies]`, and the same tables
 * nested under `[target.<triple>.*]`.
 *
 * A dependency declared as `{ workspace = true }` inherits its definition from the workspace
 * root's `[workspace.dependencies]`; such a path is resolved relative to the workspace root
 * (not the member directory).
 */
function collectDependencyTables(data: Record<string, unknown>): unknown[] {
  const tables: unknown[] = [];
  for (const key of DEPENDENCY_TABLE_KEYS) {
    if (key in data) {
      tables.push(data[key]);
    }
  }
  if (isObject(data.target)) {
    for (const targetValue of Object.values(data.target)) {
      if (!isObject(targetValue)) {
        continue;
      }
      for (const key of DEPENDENCY_TABLE_KEYS) {
        if (key in targetValue) {
          tables.push((targetValue as Record<string, unknown>)[key]);
        }
      }
    }
  }
  return tables;
}

/** Resolves a single dependency entry to an absolute path, or undefined when it is not a path. */
function resolveDependencyPath(
  name: string,
  depValue: unknown,
  memberDir: string,
  wsDeps: Record<string, unknown> | undefined,
  wsRootDir: string,
): string | undefined {
  if (!isObject(depValue)) {
    return undefined;
  }
  if (typeof depValue.path === "string" && depValue.path.length > 0) {
    return path.resolve(memberDir, depValue.path);
  }
  // Inherited dependency: resolve its path from `[workspace.dependencies]` at the ws root.
  if (depValue.workspace === true && wsDeps) {
    const wsDep = wsDeps[name];
    if (isObject(wsDep) && typeof wsDep.path === "string" && wsDep.path.length > 0) {
      return path.resolve(wsRootDir, wsDep.path);
    }
  }
  return undefined;
}

function extractPathDependencies(
  data: Record<string, unknown>,
  memberDir: string,
  wsDeps: Record<string, unknown> | undefined,
  wsRootDir: string,
): string[] {
  const results: string[] = [];
  for (const table of collectDependencyTables(data)) {
    if (!isObject(table)) {
      continue;
    }
    for (const [name, depValue] of Object.entries(table)) {
      const resolved = resolveDependencyPath(name, depValue, memberDir, wsDeps, wsRootDir);
      if (resolved) {
        results.push(resolved);
      }
    }
  }
  return results;
}

/**
 * Determines whether `childDir` is a member of the workspace rooted at `wsRootDir`, honoring
 * exclude globs and path-dependency membership. The workspace root is always a member, and a
 * directory nested anywhere inside a member (e.g. `member/src`) counts as inside that member.
 */
export function isWorkspaceMember(
  wsRootDir: string,
  childDir: string,
  config: CargoWorkspaceConfig,
): boolean {
  const resolvedChild = path.resolve(childDir);
  if (resolvedChild === path.resolve(wsRootDir)) {
    return true;
  }
  return resolveWorkspaceMembers(wsRootDir, config).some((member) =>
    isWithin(member, resolvedChild),
  );
}

/**
 * Finds the nearest ancestor workspace root (a Cargo.toml with a [workspace] table) that
 * contains `childDir` as a member, including when `childDir` is nested inside a member crate
 * (e.g. `crates/app/src`). Returns null when no enclosing workspace is found.
 */
export function findWorkspaceRoot(dirs: string[], childDir: string): ResolvedWorkspaceRoot | null {
  const resolvedChild = path.resolve(childDir);
  for (const dir of dirs) {
    const config = getWorkspaceConfigInDir(dir);
    if (!config) {
      continue;
    }
    const members = resolveWorkspaceMembers(dir, config);
    const isMember =
      resolvedChild === path.resolve(dir) ||
      members.some((member) => isWithin(member, resolvedChild));
    if (!isMember) {
      continue;
    }
    const toml = parseTomlFile(path.join(dir, "Cargo.toml"));
    if (toml) {
      return { dir, toml, config, members };
    }
  }
  return null;
}
