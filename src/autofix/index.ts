import * as core from "@actions/core";
import * as io from "@actions/io";

import type {
  ExecutionTask,
  LanguageProvider,
  PlannedExecution,
  ProjectContext,
} from "@/autofix/types";

import { resolveVitePlusState } from "@/autofix/adapters/javascript/tools";
import { ExecutionEngine } from "@/autofix/engine";
import { collectErrors, isCancellationOutcome, TaskCancelledError } from "@/autofix/exec";
import { planExecution } from "@/autofix/planner/index";
import { installAndExecuteJsTasks, resolveJsPm } from "@/autofix/providers/javascript";
import { installPythonDependencies } from "@/autofix/providers/python";
import { defaultRegistry } from "@/autofix/registry";
import {
  inspectJsProjectEnvironment,
  hasJsSource,
  hasJsWorkspace,
  DEFAULT_NO_PROJECT_SCAN_DIRS as JS_NO_PROJECT_SCAN_DIRS,
  sanitizePackageManager,
  type SupportedPackageManager,
} from "@/javascript-env";
import {
  findPythonProjectContext,
  hasPythonProject,
  hasPythonSource,
  detectPythonPackageManagerFromContext,
  type PythonPackageManagerInfo,
} from "@/python-env";
import {
  DEFAULT_MAX_SCAN_DIRS,
  DEFAULT_NO_PROJECT_SCAN_DIRS,
} from "@/python-env/project-inspector";
import { hasRustProject, inspectRustProject } from "@/rust-env";
import { isMain } from "@/utils/is-main";

import {
  computeJsCapabilities,
  computePythonCapabilities,
  computeRustCapabilities,
  isUvWorkspaceConfig,
} from "./capabilities";

export { sanitizePackageManager };

/**
 * Builds the project context once: inspects the JavaScript environment, detects Python project
 * and source, best-effort resolves the JavaScript package manager, and resolves Vite+ state
 * exactly once. All downstream planning and execution reuse this context so environment
 * inspection never runs twice within a single `run()`.
 *
 * The scan limit is selected *before* any source traversal, and each language's raw detection
 * flags (`hasSource`, `hasManifest`, `hasWorkspace`, `hasProject`) plus independent
 * capabilities (`dependency`, `format`, `lint`) are computed once and attached to the context.
 */
async function buildProjectContext(cwd: string): Promise<ProjectContext> {
  const jsEnv = inspectJsProjectEnvironment(cwd);
  const jsHasManifest = jsEnv.hasPackageJson;
  const jsHasWorkspace = hasJsWorkspace(jsEnv.packageJson);
  // Select the scan limit BEFORE source traversal: low limit for non-project directories,
  // generous limit when a JavaScript project manifest exists.
  const jsScanLimit = jsHasManifest ? DEFAULT_MAX_SCAN_DIRS : JS_NO_PROJECT_SCAN_DIRS;
  const jsSource = hasJsSource(cwd, undefined, jsScanLimit);
  const jsHasSource = jsSource.found;

  const ctx = findPythonProjectContext(cwd);
  const hasManifest = Boolean(
    ctx.pyprojectDir ||
    ctx.hasRequirementsTxt ||
    ctx.hasSetupPy ||
    ctx.hasSetupCfg ||
    ctx.hasUvLock,
  );
  // Select the scan limit BEFORE source traversal: low limit for non-project directories,
  // generous limit when a project manifest exists.
  const maxScanDirs = hasManifest ? DEFAULT_MAX_SCAN_DIRS : DEFAULT_NO_PROJECT_SCAN_DIRS;
  const pySource = hasPythonSource(cwd, undefined, maxScanDirs);
  const hasSource = pySource.found;
  const hasProject = hasPythonProject(cwd, { ctx, hasSource });

  const rustCtx = inspectRustProject(cwd);
  const hasRustProjectFlag = hasRustProject(cwd, { ctx: rustCtx });
  const rustHasManifest = Boolean(rustCtx.cargoTomlDir);
  const rustHasWorkspace = Boolean(rustCtx.isWorkspace);

  let jsPm: SupportedPackageManager | undefined;
  if (jsEnv.hasPackageJson) {
    try {
      jsPm = resolveJsPm({ javascript: { env: jsEnv } });
    } catch {
      // Package manager resolution failed; the JavaScript provider surfaces the error.
      jsPm = undefined;
    }
  }

  // Resolve Vite+ state once per run (dependency, config, vp script, vp binary) so detect()
  // and plan() reuse the same result instead of re-inspecting or re-resolving.
  const vitePlusState = jsEnv.hasPackageJson
    ? await resolveVitePlusState({ cwd, javascript: { env: jsEnv } })
    : undefined;

  const pyHasWorkspace = Boolean(
    ctx.workspaceRootDir &&
    ctx.workspaceRootToml?.success === true &&
    isUvWorkspaceConfig(ctx.workspaceRootToml.data),
  );

  const context: ProjectContext = { cwd };
  context.javascript = {
    env: jsEnv,
    packageManager: jsPm,
    vitePlusState,
    hasSource: jsHasSource,
    sourceScanResult: {
      found: jsSource.found,
      complete: jsSource.complete,
      visited: jsSource.visited,
    },
    hasManifest: jsHasManifest,
    hasWorkspace: jsHasWorkspace,
    capabilities: computeJsCapabilities({
      hasSource: jsHasSource,
      hasManifest: jsHasManifest,
      hasWorkspace: jsHasWorkspace,
      sourceScanResult: {
        found: jsSource.found,
        complete: jsSource.complete,
        visited: jsSource.visited,
      },
      packageManager: jsPm ?? null,
      env: jsEnv,
    }),
  };
  // Resolve Python package manager once from the inspected context so the dependency
  // capability reflects the real install plan rather than always being disabled.
  const pyPm =
    hasManifest || hasProject
      ? detectPythonPackageManagerFromContext(ctx, ctx.pyprojectToml ?? undefined)
      : null;

  context.python = {
    hasSource,
    sourceScanResult: {
      found: pySource.found,
      complete: pySource.complete,
      visited: pySource.visited,
    },
    hasProject,
    hasManifest,
    hasWorkspace: pyHasWorkspace,
    inspection: ctx,
    packageManager: pyPm,
    capabilities: computePythonCapabilities({
      hasSource,
      hasProject,
      hasManifest,
      hasWorkspace: pyHasWorkspace,
      sourceScanResult: {
        found: pySource.found,
        complete: pySource.complete,
        visited: pySource.visited,
      },
      packageManager: pyPm,
    }),
  };
  context.rust = {
    hasSource: rustCtx.hasSource,
    sourceScanResult: rustCtx.sourceScanResult,
    hasProject: hasRustProjectFlag,
    hasManifest: rustHasManifest,
    hasWorkspace: rustHasWorkspace,
    isWorkspace: rustCtx.isWorkspace,
    inspection: rustCtx,
    capabilities: computeRustCapabilities({
      hasSource: rustCtx.hasSource,
      hasProject: hasRustProjectFlag,
      hasManifest: rustHasManifest,
      hasWorkspace: rustHasWorkspace,
      sourceScanResult: rustCtx.sourceScanResult,
      hasCargoLock: rustCtx.hasCargoLock,
    }),
  };
  return context;
}

function groupTasksByProvider(tasks: readonly ExecutionTask[]): Map<string, ExecutionTask[]> {
  const byProvider = new Map<string, ExecutionTask[]>();
  for (const task of tasks) {
    const key = task.providerId ?? "";
    const bucket = byProvider.get(key) ?? [];
    bucket.push(task);
    byProvider.set(key, bucket);
  }
  return byProvider;
}

/**
 * Executes a single provider's tasks.
 *
 * Providers that implement `run()` own their full lifecycle (dependency setup + execution).
 * Providers without a custom lifecycle fall back to direct engine execution of their tasks.
 */
async function runProvider(
  provider: LanguageProvider,
  context: ProjectContext,
  tasks: ExecutionTask[],
  engine: ExecutionEngine,
): Promise<Error[]> {
  if (provider.run) {
    return provider.run(context, tasks, engine);
  }
  if (tasks.length === 0) {
    return [];
  }
  return collectErrors(await engine.executeTasks(tasks));
}

export interface RunOptions {
  /**
   * Optional cancellation signal. When aborted, the engine terminates the active task's process
   * and stops launching new tasks; providers that have not started yet do not begin work. The
   * cancellation is surfaced as a failure (never as success).
   */
  signal?: AbortSignal;
}

/** Reports a fatal run failure to the runner and exits non-zero outside tests. */
function failRun(message: string): void {
  core.setFailed(message);
  if (process.env.NODE_ENV !== "test") {
    process.exit(1);
  }
}

/**
 * Plans execution, surfacing a planning failure as a fatal run error. Returns `undefined` after
 * reporting the failure so the caller can stop without running providers with no plan.
 */
async function planOrFail(context: ProjectContext): Promise<PlannedExecution | undefined> {
  try {
    return await planExecution(defaultRegistry, context, "fix");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failRun(`Failed to plan autofix execution: ${message}`);
    return undefined;
  }
}

/** Detects the providers active for this project, ordered by their execution order. */
async function detectActiveProviders(context: ProjectContext): Promise<LanguageProvider[]> {
  const providersByExecutionOrder = [...defaultRegistry.getProviders()].sort(
    (a, b) => (a.executionOrder ?? 0) - (b.executionOrder ?? 0),
  );
  const activeProviders: LanguageProvider[] = [];
  for (const provider of providersByExecutionOrder) {
    if (await provider.detect(context)) {
      activeProviders.push(provider);
    }
  }
  return activeProviders;
}

interface ProviderRunOutcome {
  errors: Error[];
  cancelled: boolean;
}

/**
 * Runs each provider's lifecycle in order, aggregating errors. Stops early (reporting
 * `cancelled`) when the signal is aborted before a provider, when a provider reports a
 * cancellation, or when the signal aborts during a provider that did not self-report it.
 */
async function runProviders(
  providers: readonly LanguageProvider[],
  context: ProjectContext,
  tasksByProvider: Map<string, ExecutionTask[]>,
  engine: ExecutionEngine,
  signal: AbortSignal | undefined,
): Promise<ProviderRunOutcome> {
  const errors: Error[] = [];
  for (const provider of providers) {
    // Honor cancellation requested after a previous provider finished (e.g. it had no tasks and
    // never observed the abort). Record it as a failure and stop launching further providers.
    if (signal?.aborted) {
      errors.push(new TaskCancelledError(provider.id, "run"));
      return { errors, cancelled: true };
    }
    const providerTasks = tasksByProvider.get(provider.id) ?? [];
    const providerErrors = await runProvider(provider, context, providerTasks, engine);
    errors.push(...providerErrors);
    // Explicit cancellation stops further providers, regardless of continue-on-error. A
    // cancellation whose process could not be terminated (TaskTerminationError, cause cancelled)
    // also stops the run, consistent with the documented contract.
    if (providerErrors.some(isCancellationOutcome)) {
      return { errors, cancelled: true };
    }
    // Defense-in-depth: a provider can complete without self-reporting a cancellation that
    // arrived during its lifecycle (e.g. a no-op setup path that returned before checking the
    // signal). Honor it here so cancellation is never silently dropped.
    if (signal?.aborted) {
      errors.push(new TaskCancelledError(provider.id, "run"));
      return { errors, cancelled: true };
    }
  }
  // The loop can complete without observing an abort (e.g. an empty provider list, or the signal
  // aborted after the last provider's check). Never report a silent success in that case.
  if (signal?.aborted) {
    errors.push(new TaskCancelledError("autofix", "run"));
    return { errors, cancelled: true };
  }
  return { errors, cancelled: false };
}

export async function run(cwd: string = process.cwd(), options: RunOptions = {}): Promise<void> {
  const signal = options.signal;

  // If cancellation was requested before execution began, do no work at all: skip environment
  // inspection, planning, provider detection, and every provider lifecycle (dependency setup,
  // task execution). Report the cancellation as a failure (never as success).
  if (signal?.aborted) {
    failRun(`Failed to run scripts: ${new TaskCancelledError("autofix", "run").message}`);
    return;
  }

  const context = await buildProjectContext(cwd);

  // If package.json exists but couldn't be read/parsed, fail fast.
  if (context.javascript?.env.hasPackageJson && context.javascript.env.packageJsonError) {
    failRun(`Failed to run scripts: ${context.javascript.env.packageJsonError}`);
    return;
  }

  // Informational: surface when the project has no JavaScript component, since the JS
  // provider's lifecycle (which previously emitted this) only runs when it is detected.
  if (!context.javascript?.env.hasPackageJson) {
    core.info("No package.json found. Skipping scripts.");
  }

  // Planning is authoritative: a planning failure is a real error, not an empty plan.
  const overallPlan = await planOrFail(context);
  if (!overallPlan) {
    return;
  }

  const tasksByProvider = groupTasksByProvider(overallPlan.tasks);
  const engine = new ExecutionEngine(process.platform, { signal });
  const activeProviders = await detectActiveProviders(context);

  // Detection is async: the signal may have been aborted while a provider's detect() was in
  // flight. Honor it before running any provider so an empty active set cannot silently succeed.
  if (signal?.aborted) {
    failRun(`Failed to run scripts: ${new TaskCancelledError("autofix", "run").message}`);
    return;
  }

  const { errors, cancelled } = await runProviders(
    activeProviders,
    context,
    tasksByProvider,
    engine,
    signal,
  );

  // Tasks without an owning provider (standalone adapters) execute generically after providers,
  // unless cancellation already stopped the run.
  if (!cancelled) {
    const standaloneTasks = tasksByProvider.get("") ?? [];
    if (standaloneTasks.length > 0) {
      errors.push(...collectErrors(await engine.executeTasks(standaloneTasks)));
    }
  }

  if (errors.length > 0) {
    failRun(`Failed to run scripts: ${errors.map((e) => e.message).join("\n")}`);
  }
}

/**
 * Standalone entry point: runs the JavaScript provider lifecycle for a single project.
 * Plans JavaScript tasks, installs dependencies, executes them, and throws on failure.
 */
export async function executeJsWorkflow(cwd: string = process.cwd()): Promise<void> {
  const jsEnv = inspectJsProjectEnvironment(cwd);
  if (!jsEnv.hasPackageJson) {
    core.info("No package.json found. Skipping scripts.");
    return;
  }
  if (jsEnv.packageJsonError) {
    throw new Error(jsEnv.packageJsonError);
  }

  let jsPm: SupportedPackageManager | undefined;
  if (jsEnv.hasPackageJson) {
    try {
      jsPm = resolveJsPm({ javascript: { env: jsEnv } });
    } catch {
      // Package manager resolution failed; installAndExecuteJsTasks re-resolves and surfaces the error.
      jsPm = undefined;
    }
  }

  const vitePlusState = await resolveVitePlusState({ cwd, javascript: { env: jsEnv } });

  const jsSource = hasJsSource(cwd);
  const context: ProjectContext = {
    cwd,
    javascript: {
      env: jsEnv,
      packageManager: jsPm,
      vitePlusState,
      hasSource: jsSource.found,
      hasManifest: true,
      hasWorkspace: hasJsWorkspace(jsEnv.packageJson),
      capabilities: computeJsCapabilities({
        hasSource: jsSource.found,
        hasManifest: true,
        hasWorkspace: hasJsWorkspace(jsEnv.packageJson),
        packageManager: jsPm ?? null,
        env: jsEnv,
      }),
    },
    python: {
      hasSource: false,
      hasProject: false,
      hasManifest: false,
      hasWorkspace: false,
      capabilities: computePythonCapabilities({
        hasSource: false,
        hasProject: false,
        hasManifest: false,
        hasWorkspace: false,
        packageManager: null,
      }),
    },
  };
  const plan = await planExecution(defaultRegistry, context, "fix");
  // JavaScript-owned tasks only; other providers' tasks are not routed through the JS lifecycle.
  const jsTasks = plan.tasks.filter((t) => t.providerId === "javascript");

  if (jsTasks.length === 0) {
    core.info("No matching scripts (fix, format, lint, check, etc.) found in package.json.");
  }

  // Install dependencies even when there are no autofix tasks: installAndExecuteJsTasks runs the
  // package manager's install command before executing any tasks, so dependency synchronization
  // happens regardless of task presence.
  const engine = new ExecutionEngine();
  const errors = await installAndExecuteJsTasks(context, jsTasks, engine);
  if (errors.length > 0) {
    throw new Error(errors.map((e) => e.message).join("\n"));
  }
}

/**
 * Standalone entry point: installs Python dependencies for the given package manager.
 */
export async function executePythonWorkflow(
  pmInfo: PythonPackageManagerInfo,
  cwd: string = process.cwd(),
): Promise<void> {
  await installPythonDependencies(pmInfo, cwd);
}

/**
 * Standalone entry point: runs Ruff lint/format autofix for a Python project.
 *
 * `hasSource` may be supplied by callers that already detected Python source (avoids a
 * duplicate scan). `preplannedTasks` may be supplied to skip re-planning.
 */
export async function executeRuffAutofix(
  cwd: string = process.cwd(),
  hasSource?: boolean,
  preplannedTasks?: ExecutionTask[],
): Promise<void> {
  const hasSourceCode =
    hasSource ??
    (() => {
      const ctx = findPythonProjectContext(cwd);
      const hasProject = hasPythonProject(cwd, { ctx });
      const maxScanDirs = hasProject ? DEFAULT_MAX_SCAN_DIRS : DEFAULT_NO_PROJECT_SCAN_DIRS;
      return hasPythonSource(cwd, undefined, maxScanDirs).found;
    })();
  if (!hasSourceCode) {
    return;
  }

  let tasks: ExecutionTask[];
  if (preplannedTasks) {
    tasks = preplannedTasks;
  } else {
    const hasRuff = Boolean(await io.which("ruff", false));
    if (!hasRuff) {
      throw new Error("Required Python binary 'ruff' is not available in PATH.");
    }
    // Resolve Python project context once so capabilities are based on real inspection.
    const pyCtx = findPythonProjectContext(cwd);
    const hasPyProject = hasPythonProject(cwd, { ctx: pyCtx });
    const hasPyManifest = Boolean(
      pyCtx.pyprojectDir ||
      pyCtx.hasRequirementsTxt ||
      pyCtx.hasSetupPy ||
      pyCtx.hasSetupCfg ||
      pyCtx.hasUvLock,
    );
    const pyHasWorkspace = Boolean(
      pyCtx.workspaceRootDir &&
      pyCtx.workspaceRootToml?.success === true &&
      isUvWorkspaceConfig(pyCtx.workspaceRootToml.data),
    );
    const context: ProjectContext = {
      cwd,
      python: {
        hasSource: true,
        hasProject: hasPyProject,
        hasManifest: hasPyManifest,
        hasWorkspace: pyHasWorkspace,
        capabilities: computePythonCapabilities({
          hasSource: true,
          hasProject: hasPyProject,
          hasManifest: hasPyManifest,
          hasWorkspace: pyHasWorkspace,
          packageManager: null,
        }),
      },
    };
    const ruffPlan = await planExecution(defaultRegistry, context, "fix");
    tasks = ruffPlan.tasks.filter((t) => t.providerId === "python");
  }

  const engine = new ExecutionEngine();
  const results = await engine.executeTasks(tasks);
  const failures = collectErrors(results);
  if (failures.length > 0) {
    throw new Error(failures.map((e) => e.message).join("\n"));
  }
}

if (process.env.NODE_ENV !== "test" && isMain(import.meta.url)) {
  void run();
}
