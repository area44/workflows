import type {
  AdapterDetectionResult,
  Capability,
  ExecutionMode,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { findAllCargoProjectsInTree, hasRustProject, inspectRustProject } from "@/rust-env";

function cargoFormatFailure(displayCmd: string): string {
  return `Cargo command "${displayCmd}" failed. Check Rust toolchain and Cargo configuration.`;
}

function cargoTask(cwd: string): ExecutionTask {
  return {
    id: `cargo-check:${cwd}`,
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

    const candidateRoots = new Set<string>();
    if (ctx.cargoTomlDir) {
      candidateRoots.add(ctx.cargoTomlDir);
    }
    const scanRoot = ctx.isWorkspace
      ? (ctx.workspaceRootDir ?? ctx.cargoTomlDir ?? context.cwd)
      : context.cwd;
    for (const dir of findAllCargoProjectsInTree(scanRoot, 200_000)) {
      candidateRoots.add(dir);
    }

    const tasks: ExecutionTask[] = [];
    const seenRoots = new Set<string>();
    for (const dir of [...candidateRoots].sort()) {
      const projectCtx = inspectRustProject(dir);
      const root = projectCtx.workspaceRootDir ?? dir;

      if (projectCtx.workspaceRootDir && projectCtx.workspaceRootDir !== dir) {
        continue;
      }

      if (!projectCtx.hasCargoLock) {
        continue;
      }

      if (seenRoots.has(root)) {
        continue;
      }
      seenRoots.add(root);
      tasks.push(cargoTask(root));
    }
    return tasks;
  }
}
