import type {
  AdapterDetectionResult,
  Capability,
  ExecutionMode,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { hasRustProject, inspectRustProject } from "@/rust-env";

import { collectRustProjectRoots } from "./roots";

const clippyFormatFailure = (displayCmd: string): string =>
  `Clippy command "${displayCmd}" failed. Check the Rust toolchain, dependencies, and Clippy configuration.`;

function clippyTask(cwd: string, mode: ExecutionMode): ExecutionTask {
  const isFix = mode === "fix";
  return {
    id: `clippy:${cwd}`,
    toolId: "clippy",
    capability: "lint",
    executable: "cargo",
    args: isFix
      ? ["clippy", "--fix", "--workspace", "--all-targets", "--allow-dirty", "--allow-staged"]
      : ["clippy", "--workspace", "--all-targets"],
    cwd,
    mode,
    description: isFix ? "Clippy: lint autofix" : "Clippy: lint check",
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
    const hasProject = context.rust?.hasProject ?? hasRustProject(context.cwd);
    if (!hasProject) {
      return { detected: false, reason: "no Rust/Cargo project detected" };
    }
    return { detected: true, reason: "Cargo project detected" };
  }

  public plan(context: ProjectContext, mode: ExecutionMode): ExecutionTask[] {
    const ctx = context.rust?.inspection ?? inspectRustProject(context.cwd);
    const hasSource = context.rust?.hasSource ?? ctx.hasSource;
    if (!hasSource) {
      // No Rust source to lint; skip without emitting a task.
      return [];
    }

    // `cargo clippy` performs dependency resolution and can create a Cargo.lock as a side effect.
    // Honor the same lockfile policy as CargoAdapter (part 3): never run against a project that has
    // no Cargo.lock, so Autofix never introduces a lockfile the user did not already commit.
    const tasks: ExecutionTask[] = [];
    for (const root of collectRustProjectRoots(context)) {
      const projectCtx = inspectRustProject(root);
      if (!projectCtx.hasCargoLock) {
        continue;
      }
      tasks.push(clippyTask(root, mode));
    }
    return tasks;
  }
}
