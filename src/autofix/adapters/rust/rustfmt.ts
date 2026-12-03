import fs from "node:fs";
import path from "node:path";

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

function rustfmtSourceFilesTask(cwd: string, sourceFiles: string[]): ExecutionTask {
  return {
    id: `rustfmt:source:${cwd}`,
    toolId: "rustfmt",
    capability: "format",
    executable: "rustfmt",
    args: [...sourceFiles, "--emit", "files"],
    cwd,
    mode: "fix",
    description: "Rustfmt: format source files",
    resolution: "path",
    formatFailure: rustfmtFormatFailure,
  };
}

/**
 * Collects `.rs` source files under `cwd`, bounded by `maxDirs` directory reads.
 * Skips common dependency, build, cache, and VCS directories.
 */
function collectRustSourceFiles(cwd: string, maxDirs: number = 5_000): string[] {
  const files: string[] = [];
  const stack: string[] = [cwd];
  let visited = 0;
  const excludedDirs = new Set([
    "target",
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "env",
    "site-packages",
    "__pycache__",
    "dist",
    "build",
    "out",
    ".next",
    ".astro",
    "vendor",
    ".yarn",
  ]);

  while (stack.length > 0 && visited < maxDirs) {
    const currentDir = stack.pop()!;
    visited++;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (!excludedDirs.has(entry.name)) {
          stack.push(fullPath);
        }
      } else if (entry.isFile() && entry.name.endsWith(".rs")) {
        files.push(fullPath);
      }
    }
  }
  return files;
}

/**
 * Formats Rust source with `cargo fmt --all`, honoring the project's rustfmt.toml / .rustfmt.toml
 * (read automatically by cargo fmt). Runs once per workspace root (covering every member) plus
 * once per independent project, so a workspace is never formatted crate-by-crate.
 *
 * For source-only directories (no Cargo.toml), falls back to running `rustfmt` directly on
 * discovered `.rs` files so formatting is available independent of a Cargo project.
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

    // Source-only: run `rustfmt` directly on discovered .rs files.
    const sourceFiles = collectRustSourceFiles(context.cwd);
    if (sourceFiles.length === 0) {
      return [];
    }
    return [rustfmtSourceFilesTask(context.cwd, sourceFiles)];
  }
}
