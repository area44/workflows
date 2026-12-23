import * as core from "@actions/core";
import * as io from "@actions/io";
import path from "node:path";

import type {
  ExecutionTask,
  LanguageProvider,
  PlannedExecution,
  ProjectContext,
} from "@/autofix/types";
import type { PythonPackageManagerInfo } from "@/python-env";

import { buildProjectContexts } from "@/autofix/context-builder";
import { ExecutionEngine } from "@/autofix/engine";
import { collectErrors, isCancellationOutcome, TaskCancelledError } from "@/autofix/exec";
import { planExecution } from "@/autofix/planner/index";
import { installAndExecuteJsTasks } from "@/autofix/providers/javascript";
import { installPythonDependencies } from "@/autofix/providers/python";
import { defaultRegistry } from "@/autofix/registry";
import { sanitizePackageManager } from "@/javascript-env";
import { isMain } from "@/utils/is-main";

import { computePythonCapabilities } from "./capabilities";

export { sanitizePackageManager };
export { buildProjectContexts } from "@/autofix/context-builder";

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
  signal?: AbortSignal;
}

function failRun(message: string): void {
  core.setFailed(message);
  if (process.env.NODE_ENV !== "test") {
    process.exit(1);
  }
}

async function planOrFail(context: ProjectContext): Promise<PlannedExecution | undefined> {
  try {
    return await planExecution(defaultRegistry, context);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failRun(`Failed to plan autofix execution: ${message}`);
    return undefined;
  }
}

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

async function runProviders(
  providers: readonly LanguageProvider[],
  context: ProjectContext,
  tasksByProvider: Map<string, ExecutionTask[]>,
  engine: ExecutionEngine,
  signal: AbortSignal | undefined,
): Promise<ProviderRunOutcome> {
  const errors: Error[] = [];
  for (const provider of providers) {
    if (signal?.aborted) {
      errors.push(new TaskCancelledError(provider.id, "run"));
      return { errors, cancelled: true };
    }
    const providerTasks = tasksByProvider.get(provider.id) ?? [];
    const providerErrors = await runProvider(provider, context, providerTasks, engine);
    errors.push(...providerErrors);
    if (providerErrors.some(isCancellationOutcome)) {
      return { errors, cancelled: true };
    }
    if (signal?.aborted) {
      errors.push(new TaskCancelledError(provider.id, "run"));
      return { errors, cancelled: true };
    }
  }
  if (signal?.aborted) {
    errors.push(new TaskCancelledError("autofix", "run"));
    return { errors, cancelled: true };
  }
  return { errors, cancelled: false };
}

export async function run(cwd: string = process.cwd(), options: RunOptions = {}): Promise<void> {
  const signal = options.signal;

  if (signal?.aborted) {
    failRun(`Failed to run scripts: ${new TaskCancelledError("autofix", "run").message}`);
    return;
  }

  const contexts = await buildProjectContexts(cwd);

  for (const context of contexts) {
    if (context.javascript?.env.hasPackageJson && context.javascript.env.packageJsonError) {
      failRun(`Failed to run scripts: ${context.javascript.env.packageJsonError}`);
      return;
    }
  }

  if (!contexts.some((context) => context.javascript?.env.hasPackageJson)) {
    core.info("No package.json found. Skipping scripts.");
  }

  const allErrors: Error[] = [];
  let cancelled = false;

  for (const context of contexts) {
    const overallPlan = await planOrFail(context);
    if (!overallPlan) {
      return;
    }

    const tasksByProvider = groupTasksByProvider(overallPlan.tasks);
    const engine = new ExecutionEngine(process.platform, { signal });
    const activeProviders = await detectActiveProviders(context);

    if (signal?.aborted) {
      failRun(`Failed to run scripts: ${new TaskCancelledError("autofix", "run").message}`);
      return;
    }

    const outcome = await runProviders(activeProviders, context, tasksByProvider, engine, signal);
    allErrors.push(...outcome.errors);
    cancelled = outcome.cancelled;

    if (!cancelled) {
      const standaloneTasks = tasksByProvider.get("") ?? [];
      if (standaloneTasks.length > 0) {
        allErrors.push(...collectErrors(await engine.executeTasks(standaloneTasks)));
      }
    }

    if (cancelled) {
      break;
    }
  }

  if (allErrors.length > 0) {
    failRun(`Failed to run scripts: ${allErrors.map((e) => e.message).join("\n")}`);
  }
}

export async function executeJsWorkflow(cwd: string = process.cwd()): Promise<void> {
  const contexts = await buildProjectContexts(cwd);
  const resolved = path.resolve(cwd);
  const context =
    contexts.find((c) => c.cwd === resolved && c.javascript?.env.hasPackageJson) ??
    contexts.find((c) => c.javascript?.env.hasPackageJson);

  if (!context?.javascript?.env.hasPackageJson) {
    core.info("No package.json found. Skipping scripts.");
    return;
  }
  if (context.javascript.env.packageJsonError) {
    throw new Error(context.javascript.env.packageJsonError);
  }

  const plan = await planExecution(defaultRegistry, context);
  const jsTasks = plan.tasks.filter((t) => t.providerId === "javascript");

  if (jsTasks.length === 0) {
    core.info("No matching scripts (fix, format, lint, check, etc.) found in package.json.");
  }

  const engine = new ExecutionEngine();
  const errors = await installAndExecuteJsTasks(context, jsTasks, engine);
  if (errors.length > 0) {
    throw new Error(errors.map((e) => e.message).join("\n"));
  }
}

export async function executePythonWorkflow(
  pmInfo: PythonPackageManagerInfo,
  cwd: string = process.cwd(),
): Promise<void> {
  await installPythonDependencies(pmInfo, cwd);
}

export async function executeRuffAutofix(
  cwd: string = process.cwd(),
  hasSource?: boolean,
  preplannedTasks?: ExecutionTask[],
): Promise<void> {
  const contexts = await buildProjectContexts(cwd);
  const baseContext = selectBaseContext(contexts, path.resolve(cwd));

  const hasSourceCode = hasSource ?? baseContext?.python?.hasSource ?? false;
  if (!hasSourceCode || !baseContext) {
    return;
  }

  const tasks = preplannedTasks ?? (await planRuffTasks(baseContext, hasSource));

  const engine = new ExecutionEngine();
  const results = await engine.executeTasks(tasks);
  const failures = collectErrors(results);
  if (failures.length > 0) {
    throw new Error(failures.map((e) => e.message).join("\n"));
  }
}

function selectBaseContext(
  contexts: ProjectContext[],
  resolvedCwd: string,
): ProjectContext | undefined {
  return (
    contexts.find((c) => c.cwd === resolvedCwd && c.python?.hasSource) ??
    contexts.find((c) => c.python?.hasSource) ??
    contexts.find((c) => c.cwd === resolvedCwd) ??
    contexts[0]
  );
}

async function planRuffTasks(
  baseContext: ProjectContext,
  hasSource: boolean | undefined,
): Promise<ExecutionTask[]> {
  const hasRuff = Boolean(await io.which("ruff", false));
  if (!hasRuff) {
    throw new Error("Required Python binary 'ruff' is not available in PATH.");
  }

  const context =
    hasSource && !baseContext.python?.hasSource ? withPythonSource(baseContext) : baseContext;
  const ruffPlan = await planExecution(defaultRegistry, context);
  return ruffPlan.tasks.filter((t) => t.providerId === "python");
}

function withPythonSource(baseContext: ProjectContext): ProjectContext {
  const python = baseContext.python;
  return {
    ...baseContext,
    python: {
      hasSource: true,
      hasProject: python?.hasProject ?? false,
      hasManifest: python?.hasManifest ?? false,
      hasWorkspace: python?.hasWorkspace ?? false,
      inspection: python?.inspection,
      packageManager: python?.packageManager ?? null,
      capabilities: computePythonCapabilities({
        hasSource: true,
        hasProject: python?.hasProject ?? false,
        hasManifest: python?.hasManifest ?? false,
        hasWorkspace: python?.hasWorkspace ?? false,
        sourceScanResult: python?.sourceScanResult,
        packageManager: python?.packageManager ?? null,
      }),
    },
  };
}

if (process.env.NODE_ENV !== "test" && isMain(import.meta.url)) {
  void run();
}
