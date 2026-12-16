import type {
  AdapterDetectionResult,
  Capability,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { collectRustProjectRoots, rustHasCargoLock } from "./roots";

const clippyFormatFailure = (displayCmd: string): string =>
  `Clippy command "${displayCmd}" failed. Check the Rust toolchain, dependencies, and Clippy configuration.`;

function clippyTask(cwd: string): ExecutionTask {
  return {
    id: `clippy:${cwd}`,
    toolId: "clippy",
    capability: "lint",
    executable: "cargo",
    args: ["clippy", "--fix", "--workspace", "--all-targets", "--allow-dirty", "--allow-staged"],
    cwd,
    description: "Clippy: lint autofix",
    resolution: "path",
    formatFailure: clippyFormatFailure,
  };
}

/**
 * Applies Clippy's machine-applicable suggestions with `cargo clippy --fix`, across the whole
 * workspace and all targets. Runs once per workspace root plus once per independent project.
 *
 * Deliberately does NOT pass `--all-features` (features are the project's choice) or `-D warnings`
 * (warnings are surfaced, not promoted to hard failures). `--allow-dirty` / `--allow-staged` let
 * `--fix` rewrite the working tree that Autofix later commits.
 */
export class ClippyAdapter implements ToolAdapter {
  public readonly id = "clippy";
  public readonly name = "Clippy";
  public readonly capabilities: readonly Capability[] = ["lint"];

  public detect(context: ProjectContext): AdapterDetectionResult {
    const hasProject = context.rust?.hasProject ?? false;
    if (!hasProject) {
      return { detected: false, reason: "no Rust/Cargo project detected" };
    }
    return { detected: true, reason: "Cargo project detected" };
  }

  public plan(context: ProjectContext): ExecutionTask[] {
    // Only plan Clippy when Rust source exists and Cargo.lock is present (never auto-create a lockfile).
    const hasSource = context.rust?.hasSource ?? false;
    if (!hasSource) {
      return [];
    }
    if (!rustHasCargoLock(context)) {
      return [];
    }
    return collectRustProjectRoots(context).map((root) => clippyTask(root));
  }
}
