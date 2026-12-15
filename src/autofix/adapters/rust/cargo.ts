import type {
  AdapterDetectionResult,
  Capability,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { collectRustProjectRoots, rustHasCargoLock } from "./roots";

function cargoFormatFailure(displayCmd: string): string {
  return `Cargo command "${displayCmd}" failed. Check Rust toolchain and Cargo configuration.`;
}

function cargoTask(cwd: string): ExecutionTask {
  return {
    id: `cargo-fetch:${cwd}`,
    toolId: "cargo",
    capability: "dependency",
    executable: "cargo",
    args: ["fetch"],
    cwd,
    description: "Cargo: fetch and synchronize dependencies",
    resolution: "path",
    formatFailure: (_displayCmd: string): string => cargoFormatFailure(_displayCmd),
  };
}

/**
 * Synchronizes each project's dependencies by running `cargo fetch` from its root.
 * A task is only planned when a Cargo.lock already exists (Autofix never auto-creates one).
 * Workspace members are folded into their workspace root so the shared lockfile is reconciled exactly once.
 * Uses `cargo fetch` (not `cargo check`) to avoid compiling source code during dependency maintenance.
 */
export class CargoAdapter implements ToolAdapter {
  public readonly id = "cargo";
  public readonly name = "Cargo";
  public readonly capabilities: readonly Capability[] = ["dependency"];

  public detect(context: ProjectContext): AdapterDetectionResult {
    const hasProject = context.rust?.hasProject ?? false;
    if (!hasProject) {
      return { detected: false, reason: "no Rust/Cargo project detected" };
    }
    return { detected: true, reason: "Cargo project detected" };
  }

  public plan(context: ProjectContext): ExecutionTask[] {
    if (!rustHasCargoLock(context)) {
      return [];
    }
    return collectRustProjectRoots(context).map((root) => cargoTask(root));
  }
}
