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

function cargoFormatFailure(displayCmd: string): string {
  return `Cargo command "${displayCmd}" failed. Check Rust toolchain and Cargo configuration.`;
}

function cargoTask(cwd: string): ExecutionTask {
  return {
    id: `cargo-check:${cwd}`,
    toolId: "cargo",
    capability: "typecheck",
    executable: "cargo",
    args: ["check"],
    cwd,
    mode: "fix",
    description: "Cargo: check and synchronize dependencies",
    resolution: "path",
    formatFailure: (_displayCmd: string): string => cargoFormatFailure(_displayCmd),
  };
}

/**
 * Synchronizes each project's Cargo.lock by running `cargo check` from its root. A task is only
 * planned when a Cargo.lock already exists (Autofix never auto-creates one). Workspace members are
 * folded into their workspace root so the shared lockfile is reconciled exactly once.
 */
export class CargoAdapter implements ToolAdapter {
  public readonly id = "cargo";
  public readonly name = "Cargo";
  public readonly capabilities: readonly Capability[] = ["typecheck"];

  public detect(context: ProjectContext): AdapterDetectionResult {
    const hasProject = context.rust?.hasProject ?? hasRustProject(context.cwd);
    if (!hasProject) {
      return { detected: false, reason: "no Rust/Cargo project detected" };
    }
    return { detected: true, reason: "Cargo project detected" };
  }

  public plan(context: ProjectContext, mode: ExecutionMode): ExecutionTask[] {
    if (mode !== "fix") {
      return [];
    }

    const tasks: ExecutionTask[] = [];
    for (const root of collectRustProjectRoots(context)) {
      const projectCtx = inspectRustProject(root);
      if (!projectCtx.hasCargoLock) {
        continue;
      }
      tasks.push(cargoTask(root));
    }
    return tasks;
  }
}
