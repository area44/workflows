import type {
  AdapterDetectionResult,
  Capability,
  ExecutionMode,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { sanitizePackageManager } from "@/javascript-env";

import { resolveScriptTasks } from "./index";

export type { ScriptMapping, ScriptClassification } from "./index";

export class JavaScriptScriptAdapter implements ToolAdapter {
  public readonly id = "npm-scripts";
  public readonly name = "package.json scripts";
  public readonly capabilities: readonly Capability[] = ["autofix", "format", "lint"];

  public detect(context: ProjectContext): AdapterDetectionResult {
    const scripts = context.javascript?.env.packageJson?.scripts;
    if (!scripts || Object.keys(scripts).length === 0) {
      return { detected: false, reason: "no scripts declared in package.json" };
    }

    const fixTasks = resolveScriptTasks(scripts, "fix");

    if (fixTasks.length > 0) {
      const uniqueNames = Array.from(new Set(fixTasks.map((t) => `"${t.scriptName}"`))).join(", ");
      return { detected: true, reason: `found supported scripts: ${uniqueNames}` };
    }

    return {
      detected: false,
      reason: "no supported autofix scripts found in package.json",
    };
  }

  public plan(context: ProjectContext, _mode: ExecutionMode): ExecutionTask[] {
    const scripts = context.javascript?.env.packageJson?.scripts || {};
    const scriptMappings = resolveScriptTasks(scripts, "fix");

    const pm = sanitizePackageManager(context.javascript?.packageManager || "npm");
    return scriptMappings.map((mapping) => {
      const scriptName = mapping.scriptName;
      return {
        id: `script-${scriptName}`,
        toolId: this.id,
        capability: mapping.capability,
        capabilities: mapping.capabilities,
        executable: pm,
        args: ["run", scriptName],
        cwd: context.cwd,
        mode: "fix",
        description: `package.json script: ${pm} run ${scriptName}`,
        resolution: "passthrough",
        formatFailure: (displayCmd: string) =>
          `Script "${scriptName}" failed while executing "${displayCmd}".`,
      };
    });
  }
}
