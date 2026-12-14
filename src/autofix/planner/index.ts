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
import {
  computeJsCapabilities,
  computePythonCapabilities,
  computeRustCapabilities,
} from "@/autofix/capabilities";
import {
  inspectJsProjectEnvironment,
  hasJsSource,
  hasJsWorkspace,
  DEFAULT_NO_PROJECT_SCAN_DIRS as JS_NO_PROJECT_SCAN_DIRS,
} from "@/javascript-env";
import { hasPythonSource, findPythonProjectContext } from "@/python-env";
import {
  DEFAULT_MAX_SCAN_DIRS,
  DEFAULT_NO_PROJECT_SCAN_DIRS,
} from "@/python-env/project-inspector";

import {
  processCandidateTools,
  processStandaloneAdapters,
  getOrCreateScopeCapabilities,
} from "./scope-resolver";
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
    const pythonSourceScan =
      context.python?.sourceScanResult ??
      (() => {
        const ctx = findPythonProjectContext(context.cwd);
        const hasManifest = Boolean(
          ctx.pyprojectDir ||
          ctx.hasRequirementsTxt ||
          ctx.hasSetupPy ||
          ctx.hasSetupCfg ||
          ctx.hasUvLock,
        );
        const maxScanDirs = hasManifest ? DEFAULT_MAX_SCAN_DIRS : DEFAULT_NO_PROJECT_SCAN_DIRS;
        return hasPythonSource(context.cwd, undefined, maxScanDirs);
      })();
    const resolvedHasPythonSource = context.python?.hasSource ?? pythonSourceScan.found;
    const resolvedJsEnv = context.javascript?.env ?? inspectJsProjectEnvironment(context.cwd);

    // Compute JS source/manifest from the environment when not precomputed on the context.
    const jsScanLimit = resolvedJsEnv.hasPackageJson
      ? DEFAULT_MAX_SCAN_DIRS
      : JS_NO_PROJECT_SCAN_DIRS;
    const jsSourceScan =
      context.javascript?.sourceScanResult ?? hasJsSource(context.cwd, undefined, jsScanLimit);
    const jsHasSource = jsSourceScan.found;
    const jsHasManifest = context.javascript?.hasManifest ?? resolvedJsEnv.hasPackageJson;
    const jsHasWorkspace =
      context.javascript?.hasWorkspace ?? hasJsWorkspace(resolvedJsEnv.packageJson);

    // Resolve Vite+ state once per plan execution so detect() and plan() share the same
    // result instead of each re-inspecting the filesystem or re-resolving the `vp` binary.
    // Resolve when there's a package.json OR when there's JS/TS source (for source-only projects).
    let vitePlusState = context.javascript?.vitePlusState;
    if (!vitePlusState && (resolvedJsEnv.hasPackageJson || jsHasSource)) {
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
        hasSource: jsHasSource,
        sourceScanResult: jsSourceScan,
        hasManifest: jsHasManifest,
        hasWorkspace: jsHasWorkspace,
        capabilities: computeJsCapabilities({
          hasSource: jsHasSource,
          hasManifest: jsHasManifest,
          hasWorkspace: jsHasWorkspace,
          sourceScanResult: jsSourceScan,
          packageManager: context.javascript?.packageManager ?? null,
          env: resolvedJsEnv,
        }),
      },
      python: {
        hasSource: resolvedHasPythonSource,
        sourceScanResult: pythonSourceScan,
        hasProject: context.python?.hasProject ?? false,
        hasManifest: context.python?.hasManifest ?? false,
        hasWorkspace: context.python?.hasWorkspace ?? false,
        capabilities: computePythonCapabilities({
          hasSource: resolvedHasPythonSource,
          hasProject: context.python?.hasProject ?? false,
          hasManifest: context.python?.hasManifest ?? false,
          hasWorkspace: context.python?.hasWorkspace ?? false,
          sourceScanResult: pythonSourceScan,
          packageManager: context.python?.packageManager ?? null,
        }),
        inspection: context.python?.inspection,
        packageManager: context.python?.packageManager ?? null,
      },
      rust: context.rust
        ? {
            ...context.rust,
            hasSource: context.rust.hasSource ?? false,
            sourceScanResult: context.rust.sourceScanResult,
            hasProject: context.rust.hasProject ?? false,
            hasManifest: context.rust.hasManifest ?? false,
            hasWorkspace: context.rust.hasWorkspace ?? false,
            capabilities: computeRustCapabilities({
              hasSource: context.rust.hasSource ?? false,
              hasProject: context.rust.hasProject ?? false,
              hasManifest: context.rust.hasManifest ?? false,
              hasWorkspace: context.rust.hasWorkspace ?? false,
              sourceScanResult: context.rust.sourceScanResult,
              hasCargoLock: context.rust.inspection?.hasCargoLock ?? false,
            }),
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
          if (result.isEligible === false) {
            // Toolchain explicitly configured but not eligible (no executable, no dependency).
            // Reserve its capabilities to prevent fallback to default tools (e.g., Vite+).
            const scopeCapabilities = getOrCreateScopeCapabilities(
              coveredCapabilitiesByScope,
              scope,
            );
            for (const cap of adapter.capabilities) {
              scopeCapabilities.add(cap);
            }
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
