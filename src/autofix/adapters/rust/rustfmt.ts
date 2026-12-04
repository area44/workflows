import type {
  AdapterDetectionResult,
  Capability,
  ExecutionMode,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { inspectRustProject } from "@/rust-env";

import { collectRustProjectRoots } from "./roots";

const rustfmtFormatFailure = (displayCmd: string): string =>
  `Rustfmt command "${displayCmd}" failed. Check the Rust toolchain and rustfmt configuration.`;

function rustfmtTask(cwd: string): ExecutionTask {
  return {
    id: `rustfmt:${cwd}`,
    toolId: "rustfmt",
    capability: "format",
    executable: "cargo",
    args: ["fmt", "--all"],
    cwd,
    mode: "fix",
    description: "Rustfmt: format",
    resolution: "path",
    formatFailure: rustfmtFormatFailure,
  };
}

function rustfmtSourceFilesTask(
  cwd: string,
  sourceFiles: string[],
  edition?: string,
): ExecutionTask {
  const args = [...sourceFiles, "--emit", "files"];
  if (edition) {
    args.push("--edition", edition);
  }
  return {
    id: `rustfmt:source:${cwd}`,
    toolId: "rustfmt",
    capability: "format",
    executable: "rustfmt",
    args,
    cwd,
    mode: "fix",
    description: edition
      ? `Rustfmt: format source files (edition ${edition})`
      : "Rustfmt: format source files",
    resolution: "path",
    formatFailure: rustfmtFormatFailure,
  };
}

/**
 * Formats Rust source with `cargo fmt --all`, honoring the project's rustfmt.toml / .rustfmt.toml
 * (read automatically by cargo fmt). Runs once per workspace root (covering every member) plus
 * once per independent project, so a workspace is never formatted crate-by-crate.
 *
 * For source-only directories (no Cargo.toml), runs `rustfmt` directly on `.rs` files already
 * discovered during inspection, so the repository is not walked a second time.
 * Requires explicit edition configuration via rust-toolchain.toml / rust-toolchain when no
 * Cargo.toml is present; otherwise skips to avoid incorrect formatting.
 */
export class RustfmtAdapter implements ToolAdapter {
  public readonly id = "rustfmt";
  public readonly name = "Rustfmt";
  public readonly capabilities: readonly Capability[] = ["format"];

  public detect(context: ProjectContext): AdapterDetectionResult {
    const hasSource = context.rust?.hasSource ?? inspectRustProject(context.cwd).hasSource;
    if (!hasSource) {
      return { detected: false, reason: "no Rust source files detected" };
    }
    return { detected: true, reason: "Rust source detected" };
  }

  public plan(context: ProjectContext, _mode: ExecutionMode): ExecutionTask[] {
    const ctx = context.rust?.inspection ?? inspectRustProject(context.cwd);
    const hasSource = context.rust?.hasSource ?? ctx.hasSource;
    if (!hasSource) {
      // No Rust source to format; skip without emitting a task.
      return [];
    }

    const hasProject = context.rust?.hasProject ?? false;
    if (hasProject) {
      return collectRustProjectRoots(context).map((root) => rustfmtTask(root));
    }

    // Source-only: run `rustfmt` directly on .rs files already discovered during inspection.
    const sourceFiles = ctx.sourceFiles ?? [];
    if (sourceFiles.length === 0) {
      return [];
    }

    // Determine edition from rust-toolchain.toml / rust-toolchain when no Cargo.toml is present.
    // Cargo.toml projects use `cargo fmt` which reads edition from Cargo.toml automatically.
    // For source-only, we require explicit edition configuration to avoid incorrect formatting.
    const toolchain = ctx.toolchain;
    const edition = toolchain?.channel;

    if (!edition) {
      return [
        {
          id: `rustfmt:source:skip:${context.cwd}`,
          toolId: "rustfmt",
          capability: "format",
          executable: "rustfmt",
          args: ["--version"],
          cwd: context.cwd,
          mode: "fix",
          description: "Rustfmt: skipped - no edition configuration for source-only directory",
          resolution: "path",
          formatFailure: rustfmtFormatFailure,
        },
      ];
    }

    return [rustfmtSourceFilesTask(context.cwd, sourceFiles, edition)];
  }
}
