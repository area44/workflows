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

function taskIdentityKey(task: ExecutionTask): string {
  return `${task.id}@${task.cwd}`;
}

/**
 * Serializes a task's `env` map deterministically. Object key order is not guaranteed
 * by JavaScript, so keys are sorted before serialization to ensure two equivalent env
 * maps always produce the same semantic key.
 */
function serializeEnv(env: ExecutionTask["env"]): string {
  if (!env) return "undefined";
  const keys = Object.keys(env).sort();
  const entries = keys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(env[key])}`);
  return `{${entries.join(",")}}`;
}

/**
 * Canonical semantic key for a task. Two tasks are considered duplicates (and one is
 * dropped) only when every field that affects execution behavior is identical:
 *
 * - `id`, `cwd`, `toolId`, `toolName`, `providerId` — task identity, owning tool, tool display name, and owning provider
 * - `executable`, `args`, `capability`, `capabilities` — what runs and what it provides
 * - `env` — environment variables passed to the process
 * - `provisioningCwd` — directory used to resolve the executable
 * - `resolution` — executable resolution strategy
 * - `requiredPackage` — package that must be installed for the task
 * - `timeoutMs` — per-task timeout
 *
 * Fields intentionally excluded:
 * - `formatFailure` — compared by reference identity (`===`) separately because it is a
 *   function callback and cannot be serialized. Two tasks with different `formatFailure`
 *   references are a genuine conflict, not duplicates.
 * - `description` — human-readable only, does not affect execution.
 *
 * Any difference in the included fields for the same id@cwd is a genuine conflict
 * that must not be silently dropped.
 */
function taskSemanticKey(task: ExecutionTask): string {
  return JSON.stringify({
    id: task.id,
    cwd: task.cwd,
    toolId: task.toolId,
    toolName: task.toolName,
    providerId: task.providerId,
    executable: task.executable,
    args: task.args,
    capability: task.capability,
    capabilities: task.capabilities ?? [],
    env: serializeEnv(task.env),
    provisioningCwd: task.provisioningCwd ?? undefined,
    resolution: task.resolution ?? undefined,
    requiredPackage: task.requiredPackage ?? undefined,
    timeoutMs: task.timeoutMs ?? undefined,
  });
}

function deduplicateTasks(tasks: ExecutionTask[]): ExecutionTask[] {
  const deduplicatedTasks: ExecutionTask[] = [];
  const seenByIdentity = new Map<
    string,
    { semantic: string; formatFailure: ExecutionTask["formatFailure"] | undefined }
  >();
  for (const task of tasks) {
    const identity = taskIdentityKey(task);
    const semantic = taskSemanticKey(task);
    const previous = seenByIdentity.get(identity);
    if (previous === undefined) {
      seenByIdentity.set(identity, { semantic, formatFailure: task.formatFailure });
      deduplicatedTasks.push(task);
      continue;
    }
    if (previous.semantic !== semantic || previous.formatFailure !== task.formatFailure) {
      throw new Error(
        `Conflicting autofix tasks with identity "${identity}": tasks share the same id and cwd but differ in execution-relevant fields. ` +
          `Previous semantics: ${previous.semantic}. Current semantics: ${semantic}. ` +
          `Task deduplication requires tasks to be semantically identical (same id, cwd, toolId, toolName, providerId, executable, args, capability, capabilities, env, provisioningCwd, resolution, requiredPackage, and timeoutMs). ` +
          `formatFailure is compared by reference identity; a different formatFailure callback is a conflict, not a duplicate. ` +
          `description is an attribution field and does not affect execution. ` +
          `Resolve the conflict before planning; tasks are never silently dropped.`,
      );
    }
    // Semantically identical: drop the duplicate, keeping the first occurrence.
  }
  return deduplicatedTasks;
}

function hasAnyLanguageSection(context: ProjectContext): boolean {
  return Boolean(context.javascript || context.python || context.rust);
}

function ensureJsCapabilities(context: ProjectContext): ProjectContext {
  if (!context.javascript || context.javascript.capabilities) return context;
  const javascript = context.javascript;
  return {
    ...context,
    javascript: {
      ...javascript,
      capabilities: computeJsCapabilities({
        hasSource: javascript.hasSource ?? false,
        hasManifest: javascript.hasManifest ?? javascript.env?.hasPackageJson ?? false,
        hasWorkspace: javascript.hasWorkspace ?? false,
        sourceScanResult: javascript.sourceScanResult,
        packageManager: javascript.packageManager ?? null,
        env: javascript.env ?? {
          hasPackageJson: false,
          hasPnpmLock: false,
          hasPackageLock: false,
          hasBunLock: false,
          hasBunVersionFile: false,
          hasNodeVersionFile: false,
        },
      }),
    },
  };
}

function ensurePythonCapabilities(context: ProjectContext): ProjectContext {
  if (!context.python || context.python.capabilities) return context;
  const python = context.python;
  return {
    ...context,
    python: {
      ...python,
      capabilities: computePythonCapabilities({
        hasSource: python.hasSource ?? false,
        hasProject: python.hasProject ?? false,
        hasManifest: python.hasManifest ?? false,
        hasWorkspace: python.hasWorkspace ?? false,
        sourceScanResult: python.sourceScanResult,
        packageManager: python.packageManager ?? null,
      }),
    },
  };
}

function ensureRustCapabilities(context: ProjectContext): ProjectContext {
  if (!context.rust || context.rust.capabilities) return context;
  const rust = context.rust;
  return {
    ...context,
    rust: {
      ...rust,
      capabilities: computeRustCapabilities({
        hasSource: rust.hasSource ?? false,
        hasProject: rust.hasProject ?? false,
        hasManifest: rust.hasManifest ?? false,
        hasWorkspace: rust.hasWorkspace ?? false,
        sourceScanResult: rust.sourceScanResult,
        hasCargoLock: rust.inspection?.hasCargoLock ?? false,
        edition: rust.inspection?.edition,
      }),
    },
  };
}

function withComputedCapabilities(context: ProjectContext): ProjectContext {
  return ensureRustCapabilities(ensurePythonCapabilities(ensureJsCapabilities({ ...context })));
}

export class Planner {
  constructor(private readonly registry: AutofixRegistry) {}

  async plan(context: ProjectContext): Promise<PlannedExecution> {
    // A bare `{ cwd }` context carries no inspection data; expand it through the shared
    // builder and plan each built context (a single context is planned directly).
    if (hasAnyLanguageSection(context)) {
      return this.planContext(context);
    }

    const contexts = await buildProjectContexts(context.cwd);
    if (contexts.length === 0) return this.planEmpty(context.cwd);
    if (contexts.length === 1) return this.plan(contexts[0]);
    return mergePlans(await Promise.all(contexts.map((ctx) => this.plan(ctx))));
  }

  private planEmpty(cwd: string): PlannedExecution {
    const empty: ProjectContext = { cwd };
    return {
      tasks: [],
      selectedTools: [],
      skippedTools: [],
      summary: formatExecutionPlanSummary(this.registry, empty, [], [], []),
    };
  }

  private async planContext(context: ProjectContext): Promise<PlannedExecution> {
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

function mergePlans(plans: PlannedExecution[]): PlannedExecution {
  const mergedTasks = plans.flatMap((plan) => plan.tasks);
  const selectedTools = mergeUniqueById(plans.flatMap((plan) => plan.selectedTools));
  const skippedTools = mergeUniqueByKey(
    plans.flatMap((plan) => plan.skippedTools),
    (tool) => `${tool.id}\u0000${tool.reason}`,
  );
  return {
    tasks: deduplicateTasks(mergedTasks),
    selectedTools,
    skippedTools,
    summary: plans.map((plan) => plan.summary).join("\n\n"),
  };
}

function mergeUniqueById<T extends { id: string }>(items: T[]): T[] {
  const merged: T[] = [];
  const seenIds = new Set<string>();
  for (const item of items) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    merged.push(item);
  }
  return merged;
}

function mergeUniqueByKey<T>(items: T[], keyOf: (item: T) => string): T[] {
  const merged: T[] = [];
  const seenKeys = new Set<string>();
  for (const item of items) {
    const key = keyOf(item);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    merged.push(item);
  }
  return merged;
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
