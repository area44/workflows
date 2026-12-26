import type {
  AdapterDetectionResult,
  Capability,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { resolveSupportedPackageManager } from "@/javascript-env";

import { resolveScriptTasks } from "./index";

export type { ScriptMapping, ScriptClassification } from "./index";

export class JavaScriptScriptAdapter implements ToolAdapter {
  public readonly id = "npm-scripts";
  public readonly name = "package.json scripts";
  public readonly capabilities: readonly Capability[] = ["autofix", "format", "lint"];

  public detect(context: ProjectContext): AdapterDetectionResult {
    const scripts = context.javascript?.env?.packageJson?.scripts;
    if (!scripts || Object.keys(scripts).length === 0) {
      return { detected: false, reason: "no scripts declared in package.json" };
    }

    const fixTasks = resolveScriptTasks(scripts);

    if (fixTasks.length > 0) {
      const uniqueNames = Array.from(new Set(fixTasks.map((t) => `"${t.scriptName}"`))).join(", ");
      return { detected: true, reason: `found supported scripts: ${uniqueNames}` };
    }

    return {
      detected: false,
      reason: "no supported autofix scripts found in package.json",
    };
  }

  public plan(context: ProjectContext): ExecutionTask[] {
    const scripts = context.javascript?.env?.packageJson?.scripts || {};
    const scriptMappings = resolveScriptTasks(scripts);

    const pm = context.javascript?.packageManager
      ? resolveSupportedPackageManager(context.javascript.packageManager)
      : resolveSupportedPackageManager(process.env.PACKAGE_MANAGER ?? "npm");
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
        description: `package.json script: ${pm} run ${scriptName}`,
        resolution: "passthrough",
        formatFailure: (displayCmd: string) =>
          `Script "${scriptName}" failed while executing "${displayCmd}".`,
      };
    });
  }
}
