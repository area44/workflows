import fs from "node:fs";
import path from "node:path";

import type { ParsedToml, RustProjectContext, RustToolchainInfo } from "./types";

import { collectParentDirs, isWithin } from "./directory-utils";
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

/**
 * Inspects the Rust project rooted at (or enclosing) `cwd`:
 * - Locates the nearest Cargo.toml (self or ancestor) and its parsed contents.
 * - Detects an enclosing Cargo workspace and resolves its member directories.
 * - Reads rust-toolchain.toml / rust-toolchain from cwd or ancestors.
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

  let projectDir = resolvedCwd;
  let cargoToml: ParsedToml | null = null;
  let cargoTomlDir: string | undefined;

  for (let i = 0; i < dirs.length; i++) {
    if (hasOwnManifestFiles(dirs[i])) {
      projectDir = dirs[i];
      cargoToml = parseTomlFile(path.join(dirs[i], "Cargo.toml"));
      cargoTomlDir = dirs[i];
      break;
    }
  }

  // Detect an enclosing workspace (ancestor Cargo.toml with a [workspace] table that contains
  // cwd, including when cwd is nested inside a member crate such as `crates/app/src`).
  const ancestorWs = findWorkspaceRoot(dirs, resolvedCwd);

  // A member outside the workspace directory may declare its workspace explicitly via
  // `[package] workspace = "..."` in its own manifest.
  const explicitWsDir = findExplicitWorkspaceDir(cargoTomlDir, cargoToml);

  let wsDir: string | undefined;
  let wsToml: ParsedToml | null | undefined;
  let wsMembers: string[] = [];
  let isWorkspace = false;

  if (explicitWsDir) {
    // Explicit `package.workspace` is authoritative for this member.
    wsDir = explicitWsDir;
    wsToml = parseTomlFile(path.join(explicitWsDir, "Cargo.toml"));
    const cfg = getWorkspaceConfigInDir(explicitWsDir);
    wsMembers = cfg ? resolveWorkspaceMembers(explicitWsDir, cfg) : [];
    // The external member (cwd's crate) belongs to this workspace even though it is not
    // matched by the workspace's member globs.
    if (cargoTomlDir && !wsMembers.some((m) => path.resolve(m) === path.resolve(cargoTomlDir))) {
      wsMembers = [...wsMembers, cargoTomlDir];
    }
    isWorkspace = true;
  } else if (ancestorWs) {
    wsDir = ancestorWs.dir;
    wsToml = ancestorWs.toml;
    wsMembers = ancestorWs.members;
    isWorkspace = true;
  } else if (
    cargoToml?.success === true &&
    typeof cargoToml.data.workspace === "object" &&
    cargoToml.data.workspace !== null
  ) {
    // cwd is the workspace root itself (virtual or root package manifest).
    wsDir = cargoTomlDir;
    wsToml = cargoToml;
    const cfg = cargoTomlDir ? getWorkspaceConfigInDir(cargoTomlDir) : null;
    wsMembers = cfg && cargoTomlDir ? resolveWorkspaceMembers(cargoTomlDir, cfg) : [];
    isWorkspace = true;
  }

  const workspaceRootDir = wsDir ?? cargoTomlDir;
  const workspaceRootToml = wsToml ?? (cargoTomlDir ? cargoToml : null);

  // Lockfile lookup: Cargo stores a single shared Cargo.lock at the workspace root, which may
  // live outside cwd's ancestor chain (e.g. an external member via `package.workspace`). Prefer
  // the workspace root, then fall back to cwd's ancestors.
  let hasCargoLock = false;
  let cargoLockDir: string | undefined;
  const workspaceRootResolved = workspaceRootDir ? path.resolve(workspaceRootDir) : undefined;
  const lockSearchDirs = workspaceRootResolved
    ? [workspaceRootResolved, ...dirs.filter((dir) => path.resolve(dir) !== workspaceRootResolved)]
    : dirs;
  for (const dir of lockSearchDirs) {
    if (fs.existsSync(path.join(dir, "Cargo.lock"))) {
      hasCargoLock = true;
      cargoLockDir = dir;
      break;
    }
  }

  const toolchain = findToolchainInDirs(dirs);
  const rustfmtConfig = findConfigInDirs(dirs, RUSTFMT_CONFIGS);
  const clippyConfig = findConfigInDirs(dirs, CLIPPY_CONFIGS);

  // Scan for Rust source once. When a Cargo project/workspace is detected, scope the scan to
  // its root (generous bound) so a large repo is not walked in full; for an external member
  // (outside the workspace dir) also scan the member directory. When NO Cargo manifest exists,
  // use a low bound so JavaScript/Python repositories do not pay for an expensive full-tree scan.
  const isCargo = Boolean(wsDir) || Boolean(cargoTomlDir);
  const scanRoot = wsDir ?? cargoTomlDir ?? resolvedCwd;
  const noCargoLimit = options.maxScanDirsNoCargo ?? DEFAULT_NO_CARGO_SCAN_DIRS;
  let hasSource = hasRustSource(
    scanRoot,
    DEFAULT_EXCLUDED_DIRS,
    isCargo ? DEFAULT_MAX_SCAN_DIRS : noCargoLimit,
  );
  if (!hasSource && wsDir && cargoTomlDir && !isWithin(wsDir, cargoTomlDir)) {
    hasSource = hasRustSource(cargoTomlDir, DEFAULT_EXCLUDED_DIRS, DEFAULT_MAX_SCAN_DIRS);
  }

  return {
    cwd: resolvedCwd,
    projectDir,
    cargoToml,
    cargoTomlDir,
    workspaceRootToml,
    workspaceRootDir,
    hasCargoLock,
    cargoLockDir,
    toolchain,
    hasRustfmtConfig: Boolean(rustfmtConfig),
    rustfmtConfigDir: rustfmtConfig ? path.dirname(rustfmtConfig) : undefined,
    hasClippyConfig: Boolean(clippyConfig),
    clippyConfigDir: clippyConfig ? path.dirname(clippyConfig) : undefined,
    isWorkspace,
    workspaceMembers: wsMembers,
    hasSource,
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
  if (!fs.existsSync(cwd)) {
    return false;
  }

  const stack: string[] = [cwd];
  let visited = 0;

  while (stack.length > 0) {
    if (visited >= maxDirs) {
      return false;
    }
    const currentDir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }
    visited++;

    for (const entry of entries) {
      const name = entry.name;

      if (entry.isDirectory()) {
        if (excludedDirs.includes(name)) {
          continue;
        }
        stack.push(path.join(currentDir, name));
      } else if (entry.isFile()) {
        if (name.endsWith(".rs")) {
          return true;
        }
      }
    }
  }

  return false;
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
