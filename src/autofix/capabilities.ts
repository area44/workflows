import type { CapabilityStatus, LanguageCapabilities } from "@/autofix/types";
import type { JsProjectEnvironment, SupportedPackageManager } from "@/javascript-env";
import type { PythonPackageManagerInfo } from "@/python-env";

function disabled(reason: string): CapabilityStatus {
  return { enabled: false, reason };
}

function enabled(reason: string): CapabilityStatus {
  return { enabled: true, reason };
}

/**
 * Computes the independent JavaScript capability statuses from raw inspection flags.
 *
 * Dependency maintenance requires a supported manifest (package.json) and a resolvable
 * package manager (npm/pnpm/bun; npm is the default fallback).
 * Formatting and linting require a JavaScript/TypeScript target (source files or a
 * package.json manifest with config files); tool availability is confirmed by the
 * JavaScript adapters during planning, which emit their own skip reasons.
 */
export function computeJsCapabilities(opts: {
  hasSource: boolean;
  hasManifest: boolean;
  hasWorkspace: boolean;
  sourceScanResult?: { found: boolean; complete: boolean; visited: number };
  packageManager?: SupportedPackageManager | null;
  env: JsProjectEnvironment;
}): LanguageCapabilities {
  const { hasSource, hasManifest, packageManager, env, sourceScanResult } = opts;
  const pmName = packageManager ?? resolvePmName(env);
  const pmResolved = Boolean(packageManager);
  // JavaScript format/lint tools (Prettier, ESLint, Biome, etc.) are configured via
  // config files (.prettierrc, .eslintrc, biome.json, etc.) alongside package.json,
  // so they are applicable whenever a manifest exists even without loose source files.
  const hasJsTarget = hasSource || hasManifest;
  // When the source scan hit its limit without finding anything, source presence is
  // unknown rather than definitively absent; do not conclude "no source" from an
  // incomplete scan.
  const sourceUnknown = sourceScanResult && !sourceScanResult.found && !sourceScanResult.complete;
  return {
    dependency:
      hasManifest && pmResolved
        ? enabled(`package.json present; package manager ${pmName} resolved`)
        : hasManifest && !pmResolved
          ? disabled(
              "package.json present but package manager resolution failed; dependency maintenance unavailable",
            )
          : disabled("no package.json; dependency maintenance unavailable"),
    format: hasJsTarget
      ? enabled("JavaScript/TypeScript target detected; formatter resolved during planning")
      : sourceUnknown
        ? disabled("source scan incomplete; source presence unknown; formatting unavailable")
        : disabled("no JavaScript/TypeScript target; formatting unavailable"),
    lint: hasJsTarget
      ? enabled("JavaScript/TypeScript target detected; linter resolved during planning")
      : sourceUnknown
        ? disabled("source scan incomplete; source presence unknown; linting unavailable")
        : disabled("no JavaScript/TypeScript target; linting unavailable"),
  };
}

function resolvePmName(env: JsProjectEnvironment): string {
  if (env.packageJson?.packageManager) return String(env.packageJson.packageManager);
  if (env.hasPnpmLock) return "pnpm";
  if (env.hasBunLock) return "bun";
  return "npm";
}

export function isUvWorkspaceConfig(data: unknown): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const obj = data as Record<string, unknown>;
  const tool = obj.tool;
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) return false;
  const uv = (tool as Record<string, unknown>).uv;
  if (!uv || typeof uv !== "object" || Array.isArray(uv)) return false;
  const workspace = (uv as Record<string, unknown>).workspace;
  return (
    Array.isArray(workspace) &&
    workspace.length > 0 &&
    workspace.every((m) => typeof m === "string")
  );
}

/**
 * Computes the independent Python capability statuses from raw inspection flags.
 *
 * Dependency maintenance requires a supported manifest plus a valid project (so a package
 * manager and lockfile strategy can be selected). A source-only directory (no manifest) does
 * NOT qualify for dependency maintenance.
 * Formatting and linting require Python source files; Ruff availability is confirmed by the
 * Ruff adapter during planning.
 */
export function computePythonCapabilities(opts: {
  hasSource: boolean;
  hasProject: boolean;
  hasManifest: boolean;
  hasWorkspace: boolean;
  sourceScanResult?: { found: boolean; complete: boolean; visited: number };
  packageManager?: PythonPackageManagerInfo | null;
}): LanguageCapabilities {
  const { hasSource, hasProject, hasManifest, packageManager, sourceScanResult } = opts;
  const hasInstallableProject =
    hasManifest && hasProject && Boolean(packageManager?.installCommands?.length);
  // When the source scan hit its limit without finding anything, source presence is
  // unknown rather than definitively absent.
  const sourceUnknown = sourceScanResult && !sourceScanResult.found && !sourceScanResult.complete;
  return {
    dependency: hasInstallableProject
      ? enabled(
          `manifest and project detected; package manager ${packageManager?.name ?? "unknown"} available`,
        )
      : hasManifest && !hasProject
        ? disabled(
            "manifest present but no valid Python project; dependency maintenance unavailable",
          )
        : !hasManifest
          ? disabled("no Python dependency manifest; dependency maintenance unavailable")
          : disabled(
              "no installable Python project configuration; dependency maintenance unavailable",
            ),
    format: hasSource
      ? enabled("Python source detected; Ruff formatting resolved during planning")
      : sourceUnknown
        ? disabled("source scan incomplete; source presence unknown; formatting unavailable")
        : disabled("no Python source files; formatting unavailable"),
    lint: hasSource
      ? enabled("Python source detected; Ruff linting resolved during planning")
      : sourceUnknown
        ? disabled("source scan incomplete; source presence unknown; linting unavailable")
        : disabled("no Python source files; linting unavailable"),
  };
}

/**
 * Computes the independent Rust capability statuses from raw inspection flags.
 *
 * Dependency maintenance requires a Cargo manifest and an existing Cargo.lock (Autofix never
 * auto-creates a lockfile).
 * Formatting requires Rust source files; rustfmt execution is resolved during planning and is
 * permitted for source-only directories when a Cargo execution root is available.
 * Linting (Clippy) requires a Cargo project and dependency context.
 */
export function computeRustCapabilities(opts: {
  hasSource: boolean;
  hasProject: boolean;
  hasManifest: boolean;
  hasWorkspace: boolean;
  sourceScanResult?: { found: boolean; complete: boolean; visited: number };
  hasCargoLock: boolean;
}): LanguageCapabilities {
  const { hasSource, hasProject, hasManifest, hasCargoLock, sourceScanResult } = opts;
  // When the source scan hit its limit without finding anything, source presence is
  // unknown rather than definitively absent.
  const sourceUnknown = sourceScanResult && !sourceScanResult.found && !sourceScanResult.complete;
  return {
    dependency:
      hasManifest && hasCargoLock
        ? enabled("Cargo.toml and Cargo.lock present; dependency synchronization available")
        : hasManifest && !hasCargoLock
          ? disabled("Cargo.toml present but no Cargo.lock; lockfile synchronization unavailable")
          : disabled("no Cargo.toml; dependency maintenance unavailable"),
    format: hasSource
      ? enabled("Rust source detected; rustfmt resolved during planning")
      : sourceUnknown
        ? disabled("source scan incomplete; source presence unknown; formatting unavailable")
        : disabled("no Rust source files; formatting unavailable"),
    lint: hasProject
      ? enabled("Cargo project detected; Clippy linting resolved during planning")
      : disabled("no Cargo project/workspace; Clippy linting unavailable"),
  };
}

/**
 * Default (all-disabled) capabilities used when a language domain is not detected.
 */
export function disabledCapabilities(): LanguageCapabilities {
  return {
    dependency: disabled("language domain not detected"),
    format: disabled("language domain not detected"),
    lint: disabled("language domain not detected"),
  };
}
