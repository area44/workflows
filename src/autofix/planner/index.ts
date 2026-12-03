import type { AutofixRegistry } from "@/autofix/registry";
import type {
  Capability,
  ExecutionMode,
  ExecutionTask,
  PlannedExecution,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { resolveVitePlusState } from "@/autofix/adapters/javascript/tools";
import { disabledCapabilities } from "@/autofix/capabilities";
import { inspectJsProjectEnvironment } from "@/javascript-env";
import { hasPythonSource, findPythonProjectContext, hasPythonProject } from "@/python-env";
import {
  DEFAULT_MAX_SCAN_DIRS,
  DEFAULT_NO_PROJECT_SCAN_DIRS,
} from "@/python-env/project-inspector";

import { processCandidateTools, processStandaloneAdapters } from "./scope-resolver";
import { formatExecutionPlanSummary } from "./summary-maker";

type ToolRecord = { id: string; name: string; reason?: string; providerId?: string };

function deduplicateTasks(tasks: ExecutionTask[]): ExecutionTask[] {
  const deduplicatedTasks: ExecutionTask[] = [];
  const seenTaskIds = new Set<string>();
  for (const task of tasks) {
    if (!seenTaskIds.has(task.id)) {
      seenTaskIds.add(task.id);
      deduplicatedTasks.push(task);
    }
  }
  return deduplicatedTasks;
}

export class Planner {
  constructor(private readonly registry: AutofixRegistry) {}

  async plan(context: ProjectContext, mode: ExecutionMode = "fix"): Promise<PlannedExecution> {
    const resolvedHasPythonSource =
      context.python?.hasSource ??
      (() => {
        const ctx = findPythonProjectContext(context.cwd);
        const hasProject = hasPythonProject(context.cwd, { ctx });
        const maxScanDirs = hasProject ? DEFAULT_MAX_SCAN_DIRS : DEFAULT_NO_PROJECT_SCAN_DIRS;
        return hasPythonSource(context.cwd, undefined, maxScanDirs);
      })();
    const resolvedJsEnv = context.javascript?.env ?? inspectJsProjectEnvironment(context.cwd);

    // Resolve Vite+ state once per plan execution so detect() and plan() share the same
    // result instead of each re-inspecting the filesystem or re-resolving the `vp` binary.
    let vitePlusState = context.javascript?.vitePlusState;
    if (!vitePlusState && resolvedJsEnv.hasPackageJson) {
      vitePlusState = await resolveVitePlusState({
        cwd: context.cwd,
        javascript: { env: resolvedJsEnv },
      });
    }

    const effectiveContext: ProjectContext = {
      cwd: context.cwd,
      javascript: {
        ...context.javascript,
        env: resolvedJsEnv,
        packageManager: context.javascript?.packageManager,
        vitePlusState,
        hasSource: context.javascript?.hasSource ?? false,
        hasManifest: context.javascript?.hasManifest ?? false,
        hasWorkspace: context.javascript?.hasWorkspace ?? false,
        capabilities: context.javascript?.capabilities ?? disabledCapabilities(),
      },
      python: {
        hasSource: resolvedHasPythonSource,
        hasProject: context.python?.hasProject ?? false,
        hasManifest: context.python?.hasManifest ?? false,
        hasWorkspace: context.python?.hasWorkspace ?? false,
        capabilities: context.python?.capabilities ?? disabledCapabilities(),
        inspection: context.python?.inspection,
        packageManager: context.python?.packageManager ?? null,
      },
      rust: context.rust
        ? {
            ...context.rust,
            hasSource: context.rust.hasSource ?? false,
            hasProject: context.rust.hasProject ?? false,
            hasManifest: context.rust.hasManifest ?? false,
            hasWorkspace: context.rust.hasWorkspace ?? false,
            capabilities: context.rust.capabilities ?? disabledCapabilities(),
          }
        : undefined,
    };

    const selectedTools: ToolRecord[] = [];
    const skippedTools: Array<{ id: string; name: string; reason: string; providerId?: string }> =
      [];
    const tasks: ExecutionTask[] = [];

    const providers = this.registry.getProviders();
    const coveredCapabilitiesByScope = new Map<string, Set<Capability>>();

    for (const provider of providers) {
      const isDetected = await provider.detect(effectiveContext);
      if (!isDetected) {
        continue;
      }

      const adapters = provider.getAdapters(effectiveContext);
      const candidateTools: {
        adapter: ToolAdapter;
        reason?: string;
        scope: string;
        providerId?: string;
      }[] = [];

      for (const adapter of adapters) {
        const result = await adapter.detect(effectiveContext);
        const scope = adapter.scope ?? provider.id;
        if (result.detected) {
          candidateTools.push({ adapter, reason: result.reason, scope, providerId: provider.id });
        } else if (result.reason && !result.reason.startsWith("no ")) {
          skippedTools.push({ id: adapter.id, name: adapter.name, reason: result.reason });
        }
      }

      await processCandidateTools(
        candidateTools,
        coveredCapabilitiesByScope,
        effectiveContext,
        mode,
        selectedTools,
        skippedTools,
        tasks,
      );
    }

    await processStandaloneAdapters(
      this.registry,
      coveredCapabilitiesByScope,
      effectiveContext,
      mode,
      selectedTools,
      skippedTools,
      tasks,
    );

    const deduplicatedTasks = deduplicateTasks(tasks);

    const summary = formatExecutionPlanSummary(
      this.registry,
      effectiveContext,
      selectedTools,
      skippedTools,
      deduplicatedTasks,
    );

    return {
      tasks: deduplicatedTasks,
      selectedTools,
      skippedTools,
      summary,
    };
  }
}

export function createPlanner(registry: AutofixRegistry): Planner {
  return new Planner(registry);
}

export async function planExecution(
  registry: AutofixRegistry,
  context: ProjectContext,
  mode: ExecutionMode = "fix",
): Promise<PlannedExecution> {
  const planner = createPlanner(registry);
  return planner.plan(context, mode);
}

export { filterCandidateTasks } from "./scope-resolver";
export { processCandidateTools } from "./scope-resolver";
export { processStandaloneAdapters } from "./scope-resolver";
export { formatExecutionPlanSummary } from "./summary-maker";
export { deduplicateTasks };
