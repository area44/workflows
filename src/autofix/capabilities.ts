import type { CapabilityStatus, LanguageCapabilities } from "@/autofix/types";
import type { JsProjectEnvironment, SupportedPackageManager } from "@/javascript-env";
import type { PythonPackageManagerInfo } from "@/python-env";

function disabled(reason: string): CapabilityStatus {
  return { enabled: false, reason };
}

function enabled(reason: string): CapabilityStatus {
  return { enabled: true, reason };
}

export const REASON_NO_SOURCE_FILES = "No source files detected.";
export const REASON_SOURCE_SCAN_INCOMPLETE = "Source scan incomplete; project presence is unknown.";
export const REASON_CARGO_LOCK_MISSING =
  "Cargo.lock is missing; dependency synchronization skipped.";
export const REASON_RUST_EDITION_UNAVAILABLE = "Rust source found but edition is unavailable";
export const REASON_WORKSPACE_MEMBER_COVERED = "Workspace member is covered by workspace root.";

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
  const hasJsTarget = hasSource || hasManifest;
  const sourceUnknown =
    sourceScanResult !== undefined &&
    !sourceScanResult.found &&
    !sourceScanResult.complete &&
    !hasJsTarget;
  return {
    dependency:
      hasManifest && pmResolved
        ? enabled(`package.json present; package manager ${pmName} resolved`)
        : hasManifest && !pmResolved
          ? disabled(
              "package.json present but package manager resolution failed; dependency maintenance unavailable.",
            )
          : disabled("No package.json detected; dependency maintenance unavailable."),
    format: hasJsTarget
      ? enabled("JavaScript/TypeScript target detected; formatter resolved during planning.")
      : sourceUnknown
        ? disabled(REASON_SOURCE_SCAN_INCOMPLETE)
        : disabled(REASON_NO_SOURCE_FILES),
    lint: hasJsTarget
      ? enabled("JavaScript/TypeScript target detected; linter resolved during planning.")
      : sourceUnknown
        ? disabled(REASON_SOURCE_SCAN_INCOMPLETE)
        : disabled(REASON_NO_SOURCE_FILES),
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
  const sourceUnknown = sourceScanResult && !sourceScanResult.found && !sourceScanResult.complete;
  return {
    dependency: hasInstallableProject
      ? enabled(
          `manifest and project detected; package manager ${packageManager?.name ?? "unknown"} available.`,
        )
      : hasManifest && !hasProject
        ? disabled(
            "Manifest present but no valid Python project; dependency maintenance unavailable.",
          )
        : !hasManifest
          ? disabled("No Python dependency manifest detected; dependency maintenance unavailable.")
          : disabled(
              "No installable Python project configuration; dependency maintenance unavailable.",
            ),
    format: hasSource
      ? enabled("Python source detected; Ruff formatting resolved during planning.")
      : sourceUnknown
        ? disabled(REASON_SOURCE_SCAN_INCOMPLETE)
        : disabled(REASON_NO_SOURCE_FILES),
    lint: hasSource
      ? enabled("Python source detected; Ruff linting resolved during planning.")
      : sourceUnknown
        ? disabled(REASON_SOURCE_SCAN_INCOMPLETE)
        : disabled(REASON_NO_SOURCE_FILES),
  };
}

export function computeRustCapabilities(opts: {
  hasSource: boolean;
  hasProject: boolean;
  hasManifest: boolean;
  hasWorkspace: boolean;
  sourceScanResult?: { found: boolean; complete: boolean; visited: number };
  hasCargoLock: boolean;
  edition?: string;
  isWorkspaceMember?: boolean;
}): LanguageCapabilities {
  const {
    hasSource,
    hasProject,
    hasManifest,
    hasCargoLock,
    sourceScanResult,
    edition,
    isWorkspaceMember,
  } = opts;
  const sourceUnknown = sourceScanResult && !sourceScanResult.found && !sourceScanResult.complete;

  if (isWorkspaceMember) {
    return {
      dependency: disabled(REASON_WORKSPACE_MEMBER_COVERED),
      format: disabled(REASON_WORKSPACE_MEMBER_COVERED),
      lint: disabled(REASON_WORKSPACE_MEMBER_COVERED),
    };
  }

  const format: CapabilityStatus = !hasSource
    ? sourceUnknown
      ? disabled(REASON_SOURCE_SCAN_INCOMPLETE)
      : disabled(REASON_NO_SOURCE_FILES)
    : hasProject
      ? enabled("Rust source detected in Cargo project; cargo fmt resolved during planning.")
      : edition
        ? enabled(`Rust source detected with edition ${edition}; rustfmt resolved during planning.`)
        : disabled(REASON_RUST_EDITION_UNAVAILABLE);

  const lint: CapabilityStatus = !hasSource
    ? sourceUnknown
      ? disabled(REASON_SOURCE_SCAN_INCOMPLETE)
      : disabled(REASON_NO_SOURCE_FILES)
    : !hasProject
      ? disabled("No Cargo project/workspace detected; Clippy linting unavailable.")
      : !hasCargoLock
        ? disabled("Cargo.lock is missing; Clippy linting skipped.")
        : enabled(
            "Cargo project with Cargo.lock detected; Clippy linting resolved during planning.",
          );

  return {
    dependency:
      hasManifest && hasCargoLock
        ? enabled("Cargo.toml and Cargo.lock present; dependency synchronization available.")
        : hasManifest && !hasCargoLock
          ? disabled(REASON_CARGO_LOCK_MISSING)
          : disabled("No Cargo.toml detected; dependency maintenance unavailable."),
    format,
    lint,
  };
}

export function disabledCapabilities(): LanguageCapabilities {
  return {
    dependency: disabled("language domain not detected"),
    format: disabled("language domain not detected"),
    lint: disabled("language domain not detected"),
  };
}
