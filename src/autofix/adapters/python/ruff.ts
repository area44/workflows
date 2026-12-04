import type {
  AdapterDetectionResult,
  Capability,
  ExecutionMode,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

const ruffFormatFailure = (displayCmd: string): string =>
  `Ruff command "${displayCmd}" failed. Check Python and Ruff configuration.`;

export class RuffAdapter implements ToolAdapter {
  public readonly id = "ruff";
  public readonly name = "Ruff";
  public readonly capabilities: readonly Capability[] = ["lint", "format"];

  public detect(context: ProjectContext): AdapterDetectionResult {
    const hasSource = context.python?.hasSource ?? false;
    if (hasSource) {
      return { detected: true, reason: "default Python toolchain" };
    }
    return { detected: false, reason: "no Python source files detected" };
  }

  public plan(context: ProjectContext, _mode: ExecutionMode): ExecutionTask[] {
    return [
      {
        id: "ruff-lint-fix",
        toolId: this.id,
        capability: "lint",
        executable: "ruff",
        args: ["check", "--fix", "."],
        cwd: context.cwd,
        mode: "fix",
        description: "Ruff: lint autofix",
        resolution: "path",
        formatFailure: ruffFormatFailure,
      },
      {
        id: "ruff-format",
        toolId: this.id,
        capability: "format",
        executable: "ruff",
        args: ["format", "."],
        cwd: context.cwd,
        mode: "fix",
        description: "Ruff: format",
        resolution: "path",
        formatFailure: ruffFormatFailure,
      },
    ];
  }
}
