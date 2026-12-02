import fs from "node:fs";
import path from "node:path";

import type { ParsedToml, RustProjectContext, RustToolchainInfo } from "./types";

import { collectParentDirs } from "./directory-utils";
import { parseTomlFile } from "./toml-parser";
import { DEFAULT_EXCLUDED_DIRS } from "./types";
import { findWorkspaceRoot } from "./workspace";

const TOOLCHAIN_TOML = "rust-toolchain.toml";
const TOOLCHAIN_PLAIN = "rust-toolchain";
const RUSTFMT_CONFIGS = ["rustfmt.toml", ".rustfmt.toml"] as const;
const CLIPPY_CONFIG = "clippy.toml";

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
 * Inspects the Rust project rooted at (or enclosing) `cwd`:
 * - Locates the nearest Cargo.toml (self or ancestor) and its parsed contents.
 * - Detects an enclosing Cargo workspace and resolves its member directories.
 * - Reads rust-toolchain.toml / rust-toolchain from cwd or ancestors.
 * - Detects rustfmt.toml / .rustfmt.toml and clippy.toml configuration.
 *
 * This performs no Cargo execution; it is pure filesystem inspection.
 */
export function inspectRustProject(cwd: string = process.cwd()): RustProjectContext {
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

  // Detect an enclosing workspace (root Cargo.toml with a [workspace] table).
  const ws = findWorkspaceRoot(dirs, resolvedCwd);
  const workspaceRootToml = ws?.toml ?? (cargoTomlDir ? cargoToml : null);
  const workspaceRootDir = ws?.dir ?? cargoTomlDir;
  const isWorkspace =
    Boolean(ws) ||
    (cargoToml?.success === true &&
      typeof cargoToml.data.workspace === "object" &&
      cargoToml.data.workspace !== null);
  const workspaceMembers = ws ? ws.members : [];

  // Lockfile is looked up from cwd upward.
  let hasCargoLock = false;
  let cargoLockDir: string | undefined;
  for (const dir of dirs) {
    if (fs.existsSync(path.join(dir, "Cargo.lock"))) {
      hasCargoLock = true;
      cargoLockDir = dir;
      break;
    }
  }

  const toolchain = findToolchainInDirs(dirs);
  const rustfmtConfig = findConfigInDirs(dirs, RUSTFMT_CONFIGS);
  const clippyConfig = findConfigInDirs(dirs, [CLIPPY_CONFIG]);

  // Scan for Rust source once, scoped to the detected project/workspace root when present so a
  // large repository is not walked in full. Falls back to the inspection cwd for source-only
  // trees (no Cargo.toml), preserving independent source detection.
  const scanRoot = ws?.dir ?? cargoTomlDir ?? resolvedCwd;
  const hasSource = hasRustSource(scanRoot);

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
    workspaceMembers,
    hasSource,
  };
}

/**
 * Recursively checks whether a directory contains Rust source files (`.rs`),
 * skipping excluded dependency, build, vendor, and generated directories.
 */
export function hasRustSource(
  cwd: string = process.cwd(),
  excludedDirs: readonly string[] = DEFAULT_EXCLUDED_DIRS,
): boolean {
  if (!fs.existsSync(cwd)) {
    return false;
  }

  const stack: string[] = [cwd];

  while (stack.length > 0) {
    const currentDir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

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
