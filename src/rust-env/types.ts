export type RustToolchainFileName = "rust-toolchain.toml" | "rust-toolchain";

export const RUST_PACKAGE_MANAGER = "cargo" as const;

/**
 * Directories skipped during Rust source detection
 * skip `target/`, `.git/`, `generated/`, and `vendor/` plus `node_modules` for mixed
 * JS/Rust repositories. Build-named directories such as `build`, `dist`, or `out` are NOT
 * excluded by default because some projects keep real Rust source there. Callers that need a
 * different policy may pass an explicit list to `hasRustSource`.
 */
export const DEFAULT_EXCLUDED_DIRS: readonly string[] = [
  ".git",
  "target",
  "vendor",
  "generated",
  "node_modules",
] as const;

import type { ParsedTomlSuccess, ParsedTomlError, ParsedToml } from "@/utils/toml";
export type { ParsedTomlSuccess, ParsedTomlError, ParsedToml };

export interface RustToolchainInfo {
  /** Absolute path to the toolchain file. */
  path: string;
  fileName: RustToolchainFileName;
  /** Declared toolchain channel (e.g. "stable", "1.75.0", "nightly-2024-01-01"). */
  channel?: string;
}

export interface RustProjectContext {
  /** The directory detection started from (resolved). */
  cwd: string;
  /** Directory containing the nearest Cargo.toml (or cwd when none is found). */
  projectDir: string;
  /** Parsed nearest Cargo.toml, or null when absent. */
  cargoToml: ParsedToml | null;
  cargoTomlDir?: string;
  /** Parsed workspace root Cargo.toml when it differs from the nearest manifest. */
  workspaceRootToml?: ParsedToml | null;
  workspaceRootDir?: string;
  hasCargoLock: boolean;
  cargoLockDir?: string;
  /** Toolchain file (rust-toolchain.toml / rust-toolchain) discovered in cwd or ancestors. */
  toolchain?: RustToolchainInfo;
  /** rustfmt.toml or .rustfmt.toml present in cwd or ancestors. */
  hasRustfmtConfig: boolean;
  rustfmtConfigDir?: string;
  /** Absolute path to the discovered rustfmt config file, when present. */
  rustfmtConfigPath?: string;
  /**
   * Rust edition resolved during inspection: `[package] edition` from Cargo.toml
   * (honoring `[workspace.package] edition` inheritance) or `edition` from the
   * discovered rustfmt config. Never derived from the toolchain channel.
   */
  edition?: string;
  /** clippy.toml present in cwd or ancestors. */
  hasClippyConfig: boolean;
  clippyConfigDir?: string;
  /** Whether the nearest Cargo.toml declares a [workspace]. */
  isWorkspace: boolean;
  /** Resolved workspace member directories that contain a Cargo.toml. */
  workspaceMembers: string[];
  /**
   * Whether Rust source (`.rs`) was found, scanned once during inspection and scoped to the
   * detected project/workspace root when one exists (otherwise the inspection cwd). Reused by
   * callers so the repository is not walked twice per run.
   */
  hasSource: boolean;
  /**
   * Absolute paths to discovered Rust source files (`.rs`), populated when source is detected.
   * Used by format/lint adapters so the repository is not walked a second time.
   */
  sourceFiles: string[];
  /**
   * Result of the bounded source scan. `complete: false` means the scan hit the directory limit
   * before exhausting the tree, so `hasSource: false` is best-effort, not definitive.
   */
  sourceScanResult: { found: boolean; complete: boolean; visited: number };
}

export interface ResolvedRustEnvironment {
  detected: boolean;
  hasSource: boolean;
  hasProject: boolean;
  isWorkspace: boolean;
  toolchain?: RustToolchainInfo;
}

import { isObject } from "../utils/object";
export { isObject };
