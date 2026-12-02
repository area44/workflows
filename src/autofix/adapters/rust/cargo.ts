import type {
  AdapterDetectionResult,
  Capability,
  ExecutionMode,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { hasRustProject, inspectRustProject } from "@/rust-env";

function cargoFormatFailure(displayCmd: string): string {
  return `Cargo command "${displayCmd}" failed. Check Rust toolchain and Cargo configuration.`;
}

function cargoTask(cwd: string): ExecutionTask {
  return {
    id: "cargo-check",
    toolId: "cargo",
    capability: "autofix",
    executable: "cargo",
    args: ["check"],
    cwd,
    mode: "fix",
    description: "Cargo: check and synchronize dependencies",
    resolution: "path",
    formatFailure: (_displayCmd: string): string => cargoFormatFailure(_displayCmd),
  };
}

export class CargoAdapter implements ToolAdapter {
  public readonly id = "cargo";
  public readonly name = "Cargo";
  public readonly capabilities: readonly Capability[] = ["autofix"];

  public detect(context: ProjectContext): AdapterDetectionResult {
    const hasProject = context.rust?.hasProject ?? hasRustProject(context.cwd);
    if (!hasProject) {
      return { detected: false, reason: "no Rust/Cargo project detected" };
    }
    return { detected: true, reason: "Cargo project detected" };
  }

  public async plan(context: ProjectContext, mode: ExecutionMode): Promise<ExecutionTask[]> {
    if (mode !== "fix") {
      return [];
    }

    const ctx = context.rust?.inspection ?? inspectRustProject(context.cwd);
    const hasProject = context.rust?.hasProject ?? hasRustProject(context.cwd, { ctx });
    if (!hasProject) {
      return [];
    }

    // Run Cargo's native dependency resolver from the workspace/project root. `cargo check`
    // resolves dependencies and reconciles Cargo.lock with the manifest; it creates a missing
    // lockfile when project policy requires one and preserves existing locked versions that
    // still satisfy the constraints. Never runs `cargo update` or `cargo generate-lockfile`.
    const cwd = ctx.workspaceRootDir ?? ctx.cargoTomlDir ?? context.cwd;
    return [cargoTask(cwd)];
  }
}
