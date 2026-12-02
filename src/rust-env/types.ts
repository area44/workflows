export type RustToolchainFileName = "rust-toolchain.toml" | "rust-toolchain";

export const RUST_PACKAGE_MANAGER = "cargo" as const;

/**
 * Directories skipped during Rust source detection, matching Issue #363's acceptance criteria
 * (skip `target/`, `.git/`, `generated/`, and `vendor/`) plus `node_modules` for mixed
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

export interface ParsedTomlSuccess {
  success: true;
  data: Record<string, unknown>;
  rawContent?: string;
}

export interface ParsedTomlError {
  success: false;
  error: Error;
}

export type ParsedToml = ParsedTomlSuccess | ParsedTomlError;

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
}

export interface ResolvedRustEnvironment {
  detected: boolean;
  hasSource: boolean;
  hasProject: boolean;
  isWorkspace: boolean;
  toolchain?: RustToolchainInfo;
}

export function isObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}
