import path from "node:path";

import type {
  AdapterDetectionResult,
  Capability,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { resolveRustEdition } from "@/rust-env";

import { collectRustProjectRoots, rustInspection } from "./roots";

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
    description: edition
      ? `Rustfmt: format source files (edition ${edition})`
      : "Rustfmt: format source files",
    resolution: "path",
    formatFailure: rustfmtFormatFailure,
  };
}

export class RustfmtAdapter implements ToolAdapter {
  public readonly id = "rustfmt";
  public readonly name = "Rustfmt";
  public readonly capabilities: readonly Capability[] = ["format"];

  public detect(context: ProjectContext): AdapterDetectionResult {
    const hasSource = context.rust?.hasSource ?? false;
    if (!hasSource) {
      return { detected: false, reason: "no Rust source files detected" };
    }
    return { detected: true, reason: "Rust source detected" };
  }

  public plan(context: ProjectContext): ExecutionTask[] {
    const hasSource = context.rust?.hasSource ?? false;
    if (!hasSource) {
      return [];
    }

    const hasProject = context.rust?.hasProject ?? false;
    if (hasProject) {
      return collectRustProjectRoots(context).map((root) => rustfmtTask(root));
    }

    const inspection = rustInspection(context);
    const sourceFiles = inspection?.sourceFiles ?? [];
    if (sourceFiles.length === 0) {
      return [];
    }

    let edition = inspection ? resolveRustEdition(inspection) : undefined;
    if (!edition && inspection?.rustfmtConfigDir) {
      for (const configFile of ["rustfmt.toml", ".rustfmt.toml"]) {
        edition = resolveRustEdition({
          ...inspection,
          rustfmtConfigPath: path.join(inspection.rustfmtConfigDir, configFile),
        });
        if (edition) break;
      }
    }

    if (!edition) {
      return [];
    }

    return [rustfmtSourceFilesTask(context.cwd, sourceFiles, edition)];
  }
}
