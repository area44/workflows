import type {
  AdapterDetectionResult,
  Capability,
  ExecutionMode,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import {
  findAllCargoProjectsInTree,
  hasRustProject,
  inspectRustProject,
  isWithin,
} from "@/rust-env";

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

    // A Cargo workspace shares one Cargo.lock at its root: synchronize once from the workspace
    // root, never once per member.
    if (ctx.isWorkspace && ctx.workspaceRootDir) {
      return [cargoTask(ctx.workspaceRootDir)];
    }

    // The run cwd is inside a specific Cargo project (manifest at cwd or an ancestor): sync only
    // that project.
    if (
      ctx.cargoTomlDir &&
      (ctx.cargoTomlDir === context.cwd || isWithin(ctx.cargoTomlDir, context.cwd))
    ) {
      return [cargoTask(ctx.cargoTomlDir)];
    }

    // The run cwd is the repository root (or outside any single project): synchronize every
    // independent Cargo project discovered in the tree. Projects belonging to a workspace are
    // already covered by the workspace branch above, so here every result is a standalone crate.
    //
    // `cargo check` runs Cargo's native dependency resolver, which reconciles Cargo.lock with the
    // manifest: it creates a missing lockfile when Cargo requires one and updates an existing
    // lockfile when constraints change. Existing locked versions that still satisfy the constraints
    // are preserved; no proactive dependency upgrade is performed. Lockfile creation/update policy
    // is Cargo's responsibility, not Autofix's—no library-versus-binary distinction is enforced here.
    const projects = findAllCargoProjectsInTree(context.cwd, 200_000);
    return projects.map((dir: string) => cargoTask(dir));
  }
}
