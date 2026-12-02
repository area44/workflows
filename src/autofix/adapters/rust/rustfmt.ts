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

const rustfmtFormatFailure = (displayCmd: string): string =>
  `Rustfmt command "${displayCmd}" failed. Check the Rust toolchain and rustfmt configuration.`;

function rustfmtTask(cwd: string, mode: ExecutionMode): ExecutionTask {
  const isFix = mode === "fix";
  return {
    id: `rustfmt:${cwd}`,
    toolId: "rustfmt",
    capability: "format",
    executable: "cargo",
    args: isFix ? ["fmt", "--all"] : ["fmt", "--all", "--check"],
    cwd,
    mode,
    description: isFix ? "Rustfmt: format" : "Rustfmt: format check",
    resolution: "path",
    formatFailure: rustfmtFormatFailure,
  };
}

/**
 * Formats Rust source with `cargo fmt --all`, honoring the project's rustfmt.toml / .rustfmt.toml
 * (read automatically by cargo fmt). Runs once per workspace root (covering every member) plus
 * once per independent project, so a workspace is never formatted crate-by-crate.
 */
export class RustfmtAdapter implements ToolAdapter {
  public readonly id = "rustfmt";
  public readonly name = "Rustfmt";
  public readonly capabilities: readonly Capability[] = ["format"];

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
      // No Rust source to format; skip without emitting a task.
      return [];
    }

    return collectRustProjectRoots(context).map((root) => rustfmtTask(root, mode));
  }
}
