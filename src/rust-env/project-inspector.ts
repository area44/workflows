import fs from "node:fs";
import path from "node:path";

import { collectParentDirs, isWithin } from "@/utils/directory";

import type { ParsedToml, RustProjectContext, RustToolchainInfo } from "./types";

import { parseTomlFile } from "./toml-parser";
import { DEFAULT_EXCLUDED_DIRS, isObject } from "./types";
import { findWorkspaceRoot, getWorkspaceConfigInDir, resolveWorkspaceMembers } from "./workspace";

const TOOLCHAIN_TOML = "rust-toolchain.toml";
const TOOLCHAIN_PLAIN = "rust-toolchain";
const RUSTFMT_CONFIGS = ["rustfmt.toml", ".rustfmt.toml"] as const;
const CLIPPY_CONFIGS = ["clippy.toml", ".clippy.toml"] as const;

/**
 * Upper bound on directories visited by {@link hasRustSource}. Bounds the cost on very large
 * non-Rust repositories (e.g. JS/Python monorepos) while remaining far above the directory
 * count of typical projects, so real Rust source is still found.
 */
export const DEFAULT_MAX_SCAN_DIRS = 200_000;

/**
 * Low upper bound on directories scanned for source-only detection when NO Cargo manifest is
 * found. Keeps the cost of running Autofix on JavaScript/Python repositories low (a few thousand
 * synchronous `readdirSync` calls at most) while still detecting Rust source in typical trees.
 * Configurable via {@link InspectRustOptions.maxScanDirsNoCargo}.
 */
export const DEFAULT_NO_CARGO_SCAN_DIRS = 5_000;

export interface InspectRustOptions {
  /**
   * Max directory reads for source-only detection when no Cargo manifest is present. Defaults to
   * {@link DEFAULT_NO_CARGO_SCAN_DIRS}. Has no effect when a Cargo project/workspace is detected
   * (those use the scoped, generous {@link DEFAULT_MAX_SCAN_DIRS} bound).
   */
  maxScanDirsNoCargo?: number;
}

function hasOwnManifestFiles(dir: string): boolean {
  return fs.existsSync(path.join(dir, "Cargo.toml"));
}

function readToolchainFromDir(dir: string): RustToolchainInfo | undefined {
  const tomlPath = path.join(dir, TOOLCHAIN_TOML);
  if (fs.existsSync(tomlPath)) {
    const parsed = parseTomlFile(tomlPath);
    let channel: string | undefined;
    if (parsed?.success === true) {
      const toolchain = parsed.data.toolchain;
      if (typeof toolchain === "object" && toolchain !== null && !Array.isArray(toolchain)) {
        const ch = (toolchain as Record<string, unknown>).channel;
        if (typeof ch === "string" && ch.length > 0) {
          channel = ch;
        }
      }
    }
    return { path: tomlPath, fileName: TOOLCHAIN_TOML, channel };
  }

  const plainPath = path.join(dir, TOOLCHAIN_PLAIN);
  if (fs.existsSync(plainPath)) {
    let channel: string | undefined;
    try {
      const firstLine = fs.readFileSync(plainPath, "utf8").split(/\r?\n/, 1)[0]?.trim();
      if (firstLine) {
        channel = firstLine;
      }
    } catch {
      // Ignore read errors; the toolchain file still counts as present.
    }
    return { path: plainPath, fileName: TOOLCHAIN_PLAIN, channel };
  }

  return undefined;
}

function findToolchainInDirs(dirs: string[]): RustToolchainInfo | undefined {
  for (const dir of dirs) {
    const toolchain = readToolchainFromDir(dir);
    if (toolchain) {
      return toolchain;
    }
  }
  return undefined;
}

function findConfigInDirs(dirs: string[], filenames: readonly string[]): string | undefined {
  for (const dir of dirs) {
    for (const filename of filenames) {
      const candidate = path.join(dir, filename);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

/**
 * Locates the shallowest Cargo project root inside `root` (breadth-first, so the
 * directory closest to `root` wins). Entries are visited in sorted order, which makes the
 * result deterministic when several Cargo projects live at the same depth; the
 * lexicographically first one is chosen. The walk is bounded by `maxDirs` so a large
 * non-Rust tree cannot trigger an unbounded scan. Returns the directory containing the
 * nearest `Cargo.toml`, or `undefined` when none is found.
 *
 * This complements {@link findNearestManifest}: that helper only inspects `cwd` and its
 * ancestors, so a Cargo project in a subdirectory of the repository is invisible to it.
 */
function findCargoProjectInTree(root: string, maxDirs: number): string | undefined {
  const matches = findAllCargoProjectsInTree(root, maxDirs);
  return matches.length > 0 ? matches[0] : undefined;
}

/**
 * Locates every directory inside `root` that contains its own `Cargo.toml` (breadth-first,
 * bounded by `maxDirs`). Independent Cargo projects are each returned once; directories nested
 * underneath an already-found project are not descended into (avoiding duplicate workspace
 * members and nested crates). Returns an empty array when no Cargo project is found.
 */
export function findAllCargoProjectsInTree(root: string, maxDirs: number): string[] {
  if (!fs.existsSync(root)) {
    return [];
  }

  const matches: string[] = [];
  const queue: string[] = [root];
  let head = 0;
  let visited = 0;

  while (head < queue.length && visited < maxDirs) {
    const dir = queue[head++];
    visited++;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    const hasManifest = entries.some((entry) => entry.isFile() && entry.name === "Cargo.toml");
    if (hasManifest) {
      // `dir` is a Cargo project root: record it. We still descend into its subdirectories so
      // independent Cargo projects nested underneath (e.g. a standalone crate in `tools/` while
      // the repository root also has a Cargo.toml) are discovered. Workspace members are later
      // deduplicated to their workspace root in CargoAdapter.plan().
      matches.push(dir);
    }

    for (const entry of entries) {
      if (entry.isDirectory() && !DEFAULT_EXCLUDED_DIRS.includes(entry.name)) {
        queue.push(path.join(dir, entry.name));
      }
    }
  }

  return matches;
}

/**
 * Resolves an explicit workspace root declared by a member manifest via
 * `[package] workspace = "..."` (relative to the manifest's directory). This lets a member
 * that lives outside the workspace directory still link to its workspace. Returns undefined
 * when the manifest does not declare `package.workspace`, or when the target path does not
 * exist / is not itself a workspace root.
 */
function findExplicitWorkspaceDir(
  cargoTomlDir: string | undefined,
  cargoToml: ParsedToml | null,
): string | undefined {
  if (!cargoTomlDir || cargoToml?.success !== true || !isObject(cargoToml.data.package)) {
    return undefined;
  }
  const workspacePath = (cargoToml.data.package as Record<string, unknown>).workspace;
  if (typeof workspacePath !== "string" || workspacePath.length === 0) {
    return undefined;
  }
  const resolved = path.resolve(cargoTomlDir, workspacePath);
  if (!fs.existsSync(path.join(resolved, "Cargo.toml"))) {
    return undefined;
  }
  const targetToml = parseTomlFile(path.join(resolved, "Cargo.toml"));
  if (targetToml?.success === true && isObject(targetToml.data.workspace)) {
    return resolved;
  }
  return undefined;
}

interface NearestManifest {
  projectDir: string;
  cargoToml: ParsedToml | null;
  cargoTomlDir?: string;
}

/** Locates the nearest Cargo.toml (self or ancestor) and its parsed contents. */
function findNearestManifest(dirs: string[], resolvedCwd: string): NearestManifest {
  for (const dir of dirs) {
    if (hasOwnManifestFiles(dir)) {
      return {
        projectDir: dir,
        cargoToml: parseTomlFile(path.join(dir, "Cargo.toml")),
        cargoTomlDir: dir,
      };
    }
  }
  return { projectDir: resolvedCwd, cargoToml: null, cargoTomlDir: undefined };
}

interface WorkspaceContext {
  dir?: string;
  toml?: ParsedToml | null;
  members: string[];
  isWorkspace: boolean;
}

/**
 * Resolves the workspace context for `cwd`, preferring (in order) an explicit
 * `[package] workspace`, an enclosing ancestor workspace, or cwd itself being the workspace root.
 */
function resolveWorkspaceContext(
  dirs: string[],
  resolvedCwd: string,
  cargoToml: ParsedToml | null,
  cargoTomlDir: string | undefined,
): WorkspaceContext {
  const explicitWsDir = findExplicitWorkspaceDir(cargoTomlDir, cargoToml);
  if (explicitWsDir) {
    const toml = parseTomlFile(path.join(explicitWsDir, "Cargo.toml"));
    const cfg = getWorkspaceConfigInDir(explicitWsDir);
    let members = cfg ? resolveWorkspaceMembers(explicitWsDir, cfg) : [];
    // The external member (cwd's crate) belongs to this workspace even though it is not
    // matched by the workspace's member globs.
    if (cargoTomlDir && !members.some((m) => path.resolve(m) === path.resolve(cargoTomlDir))) {
      members = [...members, cargoTomlDir];
    }
    return { dir: explicitWsDir, toml, members, isWorkspace: true };
  }

  const ancestorWs = findWorkspaceRoot(dirs, resolvedCwd);
  if (ancestorWs) {
    return {
      dir: ancestorWs.dir,
      toml: ancestorWs.toml,
      members: ancestorWs.members,
      isWorkspace: true,
    };
  }

  const isRootWorkspace =
    cargoToml?.success === true &&
    typeof cargoToml.data.workspace === "object" &&
    cargoToml.data.workspace !== null;
  if (isRootWorkspace && cargoTomlDir) {
    const cfg = getWorkspaceConfigInDir(cargoTomlDir);
    return {
      dir: cargoTomlDir,
      toml: cargoToml,
      members: cfg ? resolveWorkspaceMembers(cargoTomlDir, cfg) : [],
      isWorkspace: true,
    };
  }

  return { members: [], isWorkspace: false };
}

/** Finds Cargo.lock, preferring the workspace root (shared lockfile) for workspace members.
 * Independent projects (workspaceRootDir === projectDir) only use their own Cargo.lock at
 * project root; ancestor lockfiles are never inferred for them. */
function findCargoLock(
  workspaceRootDir: string | undefined,
  projectDir: string,
  _dirs: string[],
): { hasCargoLock: boolean; cargoLockDir?: string } {
  const projectResolved = path.resolve(projectDir);
  const rootResolved = workspaceRootDir ? path.resolve(workspaceRootDir) : undefined;

  // Independent project: only its own Cargo.lock counts; never an ancestor's.
  if (!rootResolved || rootResolved === projectResolved) {
    return fs.existsSync(path.join(projectResolved, "Cargo.lock"))
      ? { hasCargoLock: true, cargoLockDir: projectResolved }
      : { hasCargoLock: false };
  }

  // Workspace member: ONLY the workspace root's shared lockfile counts.
  // Never fall through to the member's own lockfile or any ancestor outside the workspace,
  // because those belong to different projects and must not be inferred here.
  if (!fs.existsSync(path.join(rootResolved, "Cargo.lock"))) {
    return { hasCargoLock: false };
  }
  return { hasCargoLock: true, cargoLockDir: rootResolved };
}

/**
 * Scans Rust source files under `root`, bounded by `maxDirs`. Returns the scan result plus the
 * list of discovered `.rs` file paths. The scan skips excluded directories.
 */
function scanRustSourceFiles(
  root: string,
  excludedDirs: readonly string[],
  maxDirs: number,
): { found: boolean; complete: boolean; visited: number; files: string[] } {
  const files: string[] = [];
  const excluded = new Set(excludedDirs);
  if (!fs.existsSync(root)) {
    return { found: false, complete: true, visited: 0, files };
  }

  const stack: string[] = [root];
  let visited = 0;

  while (stack.length > 0 && visited < maxDirs) {
    const currentDir = stack.pop()!;
    visited++;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (!excluded.has(entry.name)) {
          stack.push(fullPath);
        }
      } else if (entry.isFile() && entry.name.endsWith(".rs")) {
        files.push(fullPath);
      }
    }
  }

  // Complete only when the stack was fully drained; hitting visited >= maxDirs means incomplete.
  return {
    found: files.length > 0,
    complete: stack.length === 0,
    visited,
    files,
  };
}

/**
 * Detects Rust source once. Scoped to the workspace/project root (generous bound) when a Cargo
 * manifest exists; an external member's directory is scanned too. With no Cargo manifest, a low
 * bound keeps JavaScript/Python repositories from paying for an expensive full-tree scan.
 * Returns scan metadata plus discovered source file paths.
 */
function detectRustSource(
  wsDir: string | undefined,
  cargoTomlDir: string | undefined,
  resolvedCwd: string,
  noCargoLimit: number,
): {
  found: boolean;
  complete: boolean;
  visited: number;
  files: string[];
} {
  const isCargo = Boolean(wsDir) || Boolean(cargoTomlDir);
  const scanRoot = wsDir ?? cargoTomlDir ?? resolvedCwd;
  const limit = isCargo ? DEFAULT_MAX_SCAN_DIRS : noCargoLimit;
  let result = scanRustSourceFiles(scanRoot, DEFAULT_EXCLUDED_DIRS, limit);
  if (!result.found && wsDir && cargoTomlDir && !isWithin(wsDir, cargoTomlDir)) {
    const second = scanRustSourceFiles(cargoTomlDir, DEFAULT_EXCLUDED_DIRS, DEFAULT_MAX_SCAN_DIRS);
    if (second.found) {
      result = second;
    }
  }
  return result;
}

/**
 * Inspects the Rust project rooted at (or enclosing) `cwd`:
 * - Locates the nearest Cargo.toml (self or ancestor); when none exists, searches the
 *   repository tree for the shallowest Cargo project in a subdirectory.
 * - Detects an enclosing Cargo workspace and resolves its member directories.
 * - Reads rust-toolchain.toml / rust-toolchain from the project root or its ancestors.
 * - Detects rustfmt.toml / .rustfmt.toml and clippy.toml configuration.
 *
 * This performs no Cargo execution; it is pure filesystem inspection.
 */
export function inspectRustProject(
  cwd: string = process.cwd(),
  options: InspectRustOptions = {},
): RustProjectContext {
  const resolvedCwd = path.resolve(cwd);
  const dirs = collectParentDirs(resolvedCwd);
  const noCargoLimit = options.maxScanDirsNoCargo ?? DEFAULT_NO_CARGO_SCAN_DIRS;

  let manifest = findNearestManifest(dirs, resolvedCwd);
  let cargoFoundInTree = false;
  if (!manifest.cargoTomlDir) {
    // No Cargo.toml in cwd or its ancestors: fall back to searching the repository tree so a
    // Cargo project in a subdirectory (e.g. `backend/`) is still detected.
    const treeProjectDir = findCargoProjectInTree(resolvedCwd, noCargoLimit);
    if (treeProjectDir) {
      manifest = {
        projectDir: treeProjectDir,
        cargoToml: parseTomlFile(path.join(treeProjectDir, "Cargo.toml")),
        cargoTomlDir: treeProjectDir,
      };
      cargoFoundInTree = true;
    }
  }

  const ws = resolveWorkspaceContext(dirs, resolvedCwd, manifest.cargoToml, manifest.cargoTomlDir);
  const workspaceRootDir = ws.dir ?? manifest.cargoTomlDir;
  const workspaceRootToml = ws.toml ?? (manifest.cargoTomlDir ? manifest.cargoToml : null);
  const lock = findCargoLock(workspaceRootDir, manifest.projectDir, dirs);

  // Search for the toolchain/config files from the Cargo project root upward, so a toolchain
  // declared in a subdirectory project (or at the repository root) is honored. When the project
  // was found via cwd/ancestors this is equivalent to the original `dirs` search.
  const configDirs =
    cargoFoundInTree && manifest.cargoTomlDir ? collectParentDirs(manifest.cargoTomlDir) : dirs;
  const toolchain = findToolchainInDirs(configDirs);
  const rustfmtConfig = findConfigInDirs(configDirs, RUSTFMT_CONFIGS);
  const clippyConfig = findConfigInDirs(configDirs, CLIPPY_CONFIGS);

  const sourceScan = detectRustSource(ws.dir, manifest.cargoTomlDir, resolvedCwd, noCargoLimit);

  return {
    cwd: resolvedCwd,
    projectDir: manifest.projectDir,
    cargoToml: manifest.cargoToml,
    cargoTomlDir: manifest.cargoTomlDir,
    workspaceRootToml,
    workspaceRootDir,
    hasCargoLock: lock.hasCargoLock,
    cargoLockDir: lock.cargoLockDir,
    toolchain,
    hasRustfmtConfig: Boolean(rustfmtConfig),
    rustfmtConfigDir: rustfmtConfig ? path.dirname(rustfmtConfig) : undefined,
    hasClippyConfig: Boolean(clippyConfig),
    clippyConfigDir: clippyConfig ? path.dirname(clippyConfig) : undefined,
    isWorkspace: ws.isWorkspace,
    workspaceMembers: ws.members,
    hasSource: sourceScan.found,
    sourceFiles: sourceScan.files,
    sourceScanResult: {
      found: sourceScan.found,
      complete: sourceScan.complete,
      visited: sourceScan.visited,
    },
  };
}

/**
 * Recursively checks whether a directory contains Rust source files (`.rs`), skipping excluded
 * dependency, build, and VCS directories. The walk is bounded by `maxDirs` directory reads so a
 * very large non-Rust repository cannot trigger an unbounded full-tree scan; if the bound is
 * reached before any `.rs` is found, this returns false (best-effort).
 */
export function hasRustSource(
  cwd: string = process.cwd(),
  excludedDirs: readonly string[] = DEFAULT_EXCLUDED_DIRS,
  maxDirs: number = DEFAULT_MAX_SCAN_DIRS,
): boolean {
  return scanRustSourceFiles(cwd, excludedDirs, maxDirs).found;
}

/**
 * Determines whether `cwd` is a Rust/Cargo project. A project is identified by a Cargo.toml
 * manifest (self or ancestor) or by membership in an enclosing Cargo workspace. Pure Rust
 * source without any Cargo.toml is not considered a Cargo project.
 */
export function hasRustProject(
  cwd: string = process.cwd(),
  precomputed?: { ctx?: RustProjectContext },
): boolean {
  const ctx = precomputed?.ctx ?? inspectRustProject(cwd);

  if (ctx.cargoTomlDir) {
    return true;
  }
  if (ctx.isWorkspace && ctx.workspaceRootDir) {
    return true;
  }
  return false;
}
