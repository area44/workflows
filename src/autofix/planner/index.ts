import type { AutofixRegistry } from "@/autofix/registry";
import type {
  Capability,
  ExecutionTask,
  PlannedExecution,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import {
  computeJsCapabilities,
  computePythonCapabilities,
  computeRustCapabilities,
} from "@/autofix/capabilities";
import { buildProjectContexts } from "@/autofix/context-builder";

import { formatExecutionPlanSummary } from "./execution-plan-summary";
import { processCandidateTools, processStandaloneAdapters } from "./scope-resolver";

type ToolRecord = { id: string; name: string; reason?: string; providerId?: string };

function deduplicateTasks(tasks: ExecutionTask[]): ExecutionTask[] {
  const deduplicatedTasks: ExecutionTask[] = [];
  const seenTaskIds = new Set<string>();
  for (const task of tasks) {
    const key = `${task.id}@${task.cwd}`;
    if (!seenTaskIds.has(key)) {
      seenTaskIds.add(key);
      deduplicatedTasks.push(task);
    }
  }
  return deduplicatedTasks;
}

function hasAnyLanguageSection(context: ProjectContext): boolean {
  return Boolean(context.javascript || context.python || context.rust);
}

function withComputedCapabilities(context: ProjectContext): ProjectContext {
  const effective: ProjectContext = { ...context };

  if (effective.javascript && !effective.javascript.capabilities) {
    effective.javascript = {
      ...effective.javascript,
      capabilities: computeJsCapabilities({
        hasSource: effective.javascript.hasSource ?? false,
        hasManifest:
          effective.javascript.hasManifest ?? effective.javascript.env?.hasPackageJson ?? false,
        hasWorkspace: effective.javascript.hasWorkspace ?? false,
        sourceScanResult: effective.javascript.sourceScanResult,
        packageManager: effective.javascript.packageManager ?? null,
        env: effective.javascript.env ?? {
          hasPackageJson: false,
          hasPnpmLock: false,
          hasPackageLock: false,
          hasBunLock: false,
          hasBunVersionFile: false,
          hasNodeVersionFile: false,
        },
      }),
    };
  }

  if (effective.python && !effective.python.capabilities) {
    effective.python = {
      ...effective.python,
      capabilities: computePythonCapabilities({
        hasSource: effective.python.hasSource ?? false,
        hasProject: effective.python.hasProject ?? false,
        hasManifest: effective.python.hasManifest ?? false,
        hasWorkspace: effective.python.hasWorkspace ?? false,
        sourceScanResult: effective.python.sourceScanResult,
        packageManager: effective.python.packageManager ?? null,
      }),
    };
  }

  if (effective.rust && !effective.rust.capabilities) {
    effective.rust = {
      ...effective.rust,
      capabilities: computeRustCapabilities({
        hasSource: effective.rust.hasSource ?? false,
        hasProject: effective.rust.hasProject ?? false,
        hasManifest: effective.rust.hasManifest ?? false,
        hasWorkspace: effective.rust.hasWorkspace ?? false,
        sourceScanResult: effective.rust.sourceScanResult,
        hasCargoLock: effective.rust.inspection?.hasCargoLock ?? false,
        edition: effective.rust.inspection?.edition,
      }),
    };
  }

  return effective;
}

export class Planner {
  constructor(private readonly registry: AutofixRegistry) {}

  async plan(context: ProjectContext): Promise<PlannedExecution> {
    // A bare `{ cwd }` context carries no inspection data. The planner never discovers
    // projects or inspects the filesystem itself; such contexts are expanded once through
    // the shared `buildProjectContexts` builder and then planned from the built contexts.
    // A context with any language section is used exactly as supplied.
    if (!hasAnyLanguageSection(context)) {
      const contexts = await buildProjectContexts(context.cwd);
      if (contexts.length === 0) {
        const empty: ProjectContext = { cwd: context.cwd };
        return {
          tasks: [],
          selectedTools: [],
          skippedTools: [],
          summary: formatExecutionPlanSummary(this.registry, empty, [], [], []),
        };
      }
      if (contexts.length === 1) {
        return this.plan(contexts[0]);
      }
      const mergedTasks: ExecutionTask[] = [];
      const mergedSelected: ToolRecord[] = [];
      const mergedSkipped: PlannedExecution["skippedTools"] = [];
      const summaries: string[] = [];
      for (const ctx of contexts) {
        const plan = await this.plan(ctx);
        mergedTasks.push(...plan.tasks);
        for (const tool of plan.selectedTools) {
          if (!mergedSelected.some((existing) => existing.id === tool.id)) {
            mergedSelected.push(tool);
          }
        }
        for (const tool of plan.skippedTools) {
          if (
            !mergedSkipped.some(
              (existing) => existing.id === tool.id && existing.reason === tool.reason,
            )
          ) {
            mergedSkipped.push(tool);
          }
        }
        summaries.push(plan.summary);
      }
      return {
        tasks: deduplicateTasks(mergedTasks),
        selectedTools: mergedSelected,
        skippedTools: mergedSkipped,
        summary: summaries.join("\n\n"),
      };
    }

    const effectiveContext = withComputedCapabilities(context);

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
          if (result.isEligible === false) {
            // Adapter detected but not eligible (e.g. configured without an executable or
            // dependency). Record it as skipped with a clear reason, but do NOT claim its
            // capabilities as covered: coverage must derive from actual executable tasks,
            // not from adapter declarations. Otherwise a later, runnable adapter (e.g. the
            // Vite+ default fallback) would be wrongly blocked from providing the capability.
            skippedTools.push({
              id: adapter.id,
              name: adapter.name,
              reason: result.reason ?? "not eligible",
              providerId: provider.id,
            });
          } else {
            candidateTools.push({ adapter, reason: result.reason, scope, providerId: provider.id });
          }
        } else if (result.reason && !result.reason.startsWith("no ")) {
          skippedTools.push({ id: adapter.id, name: adapter.name, reason: result.reason });
        }
      }

      await processCandidateTools(
        candidateTools,
        coveredCapabilitiesByScope,
        effectiveContext,
        selectedTools,
        skippedTools,
        tasks,
      );
    }

    await processStandaloneAdapters(
      this.registry,
      coveredCapabilitiesByScope,
      effectiveContext,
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
): Promise<PlannedExecution> {
  const planner = createPlanner(registry);
  return planner.plan(context);
}

export { filterCandidateTasks } from "./scope-resolver";
export { processCandidateTools } from "./scope-resolver";
export { processStandaloneAdapters } from "./scope-resolver";
export { formatExecutionPlanSummary } from "./execution-plan-summary";
export { deduplicateTasks };
