import * as core from "@actions/core";
import * as io from "@actions/io";

import type { ExecutionEngine } from "@/autofix/engine";
import type { ExecutionTask, LanguageProvider, ProjectContext, ToolAdapter } from "@/autofix/types";

import { JavaScriptScriptAdapter } from "@/autofix/adapters/javascript/script-adapter";
import {
  BiomeAdapter,
  EslintAdapter,
  OxfmtAdapter,
  OxlintAdapter,
  PrettierAdapter,
  VitePlusAdapter,
} from "@/autofix/adapters/javascript/tools";
import { collectErrors, formatCommand, runLoggedCommand } from "@/autofix/exec";
import {
  getJsInstallationPlan,
  inspectJsProjectEnvironment,
  resolveJsPackageManager,
  sanitizePackageManager,
  type SupportedPackageManager,
  type JsProjectEnvironment,
} from "@/javascript-env";

const JS_SETUP_OUTCOME_VARS = [
  "JS_SETUP_OUTCOME",
  "NODE_SETUP_OUTCOME",
  "BUN_SETUP_OUTCOME",
  "PNPM_SETUP_OUTCOME",
] as const;

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function anySetupFailed(vars: readonly string[]): boolean {
  return vars.some((name) => process.env[name] === "failure");
}

/**
 * Resolves the JavaScript package manager, reusing an already-resolved `context.jsPm` when
 * available. Falls back to resolving from the package manager env override or the project
 * environment, throwing an actionable error when resolution fails.
 */
export function resolveJsPm(context: {
  javascript?: { env: JsProjectEnvironment; packageManager?: SupportedPackageManager };
}): SupportedPackageManager {
  if (context.javascript?.packageManager) {
    return context.javascript.packageManager;
  }
  const rawPm =
    process.env.PACKAGE_MANAGER || resolveJsPackageManager(context.javascript!.env).name;
  return sanitizePackageManager(rawPm) as SupportedPackageManager;
}

/**
 * Installs JavaScript dependencies using the resolved package manager's install plan.
 * Resolves the package manager executable on PATH before logging; if it is unavailable, throws
 * without emitting an `Executing:` line. Surfaces an actionable error on non-zero exit.
 *
 * When `signal` is provided the install runs on the controlled path and throws a cancellation
 * error if aborted mid-install, so cancellation reaches dependency setup too.
 */
async function installJsDependencies(
  cwd: string,
  pm: SupportedPackageManager,
  signal?: AbortSignal,
): Promise<void> {
  const plan = getJsInstallationPlan(pm);
  const exitCode = await runLoggedCommand(
    plan.command,
    plan.args,
    cwd,
    async () => {
      const resolved = await io.which(plan.command, false);
      if (!resolved) {
        throw new Error(`Required package manager '${plan.command}' is not available in PATH.`);
      }
      // Validate availability, but invoke via the logical name to preserve existing behavior.
      return plan.command;
    },
    { signal, taskId: `${pm}-install` },
  );
  if (exitCode !== 0) {
    const displayCmd = formatCommand(plan.command, plan.args);
    throw new Error(
      `JS dependency installation failed executing "${displayCmd}". Check dependency constraints or lockfile compatibility.`,
    );
  }
}

/**
 * Installs JavaScript dependencies then executes the given tasks.
 * Returns aggregated errors (empty on success). Does not gate on setup outcomes.
 */
export async function installAndExecuteJsTasks(
  context: ProjectContext,
  tasks: ExecutionTask[],
  engine: ExecutionEngine,
): Promise<Error[]> {
  try {
    const pm = resolveJsPm(context);
    await installJsDependencies(context.cwd, pm, engine.getSignal());
  } catch (error) {
    return [toError(error)];
  }

  const results = await engine.executeTasks(tasks);
  return collectErrors(results);
}

/**
 * JavaScript provider lifecycle: gates on JS setup outcomes, installs dependencies,
 * and executes the provider's tasks. Returns aggregated errors (empty on success).
 *
 * Dependency installation runs whenever a valid package.json is present, independent of
 * whether lint/format adapters produced autofix tasks. Tasks are executed only when they
 * exist; an empty task set still reports a successful install as a no-tasks result.
 */
async function runJsProvider(
  context: ProjectContext,
  tasks: ExecutionTask[],
  engine: ExecutionEngine,
): Promise<Error[]> {
  if (anySetupFailed(JS_SETUP_OUTCOME_VARS)) {
    return [new Error("JavaScript runtime or package manager setup failed.")];
  }

  const jsEnv = context.javascript?.env ?? inspectJsProjectEnvironment(context.cwd);

  // Dependency installation requires a manifest; format/lint tasks can run source-only.
  if (jsEnv.hasPackageJson) {
    if (jsEnv.packageJsonError) {
      return [new Error(jsEnv.packageJsonError)];
    }

    const jsCtx = { ...context, javascript: { ...context.javascript, env: jsEnv } };
    const pm = resolveJsPm(jsCtx);
    try {
      await installJsDependencies(context.cwd, pm, engine.getSignal());
    } catch (error) {
      return [toError(error)];
    }
  } else {
    core.info("No package.json found. Skipping dependency installation.");
  }

  // Execute autofix tasks only when they exist (format/lint may run source-only).
  if (tasks.length === 0) {
    core.info("No matching scripts (fix, format, lint, check, etc.) found in package.json.");
    return [];
  }

  const results = await engine.executeTasks(tasks);
  return collectErrors(results);
}

export class JavaScriptLanguageProvider implements LanguageProvider {
  public readonly id = "javascript";
  public readonly name = "JavaScript/TypeScript";
  public readonly executionOrder = 0;

  private scriptAdapter = new JavaScriptScriptAdapter();
  private vitePlusAdapter = new VitePlusAdapter();
  private biomeAdapter = new BiomeAdapter();
  private prettierAdapter = new PrettierAdapter();
  private eslintAdapter = new EslintAdapter();
  private oxlintAdapter = new OxlintAdapter();
  private oxfmtAdapter = new OxfmtAdapter();

  public detect(context: ProjectContext): boolean {
    const js = context.javascript;
    return Boolean(js?.env.hasPackageJson || js?.hasSource);
  }

  public getAdapters(context: ProjectContext): ToolAdapter[] {
    const js = context.javascript;
    const hasPkg = Boolean(js?.env?.hasPackageJson);

    // Vite+ is the default formatter/linter for JavaScript/TypeScript.
    // Other toolchains (Biome, Prettier, ESLint, Oxlint, Oxfmt) remain available
    // as fallbacks for projects that explicitly declare them.
    // The capability gate in the planner will skip tools that aren't applicable.
    return [
      this.scriptAdapter,
      this.vitePlusAdapter,
      this.biomeAdapter,
      this.oxfmtAdapter,
      this.prettierAdapter,
      this.oxlintAdapter,
      this.eslintAdapter,
    ];
  }

  public run(
    context: ProjectContext,
    tasks: ExecutionTask[],
    engine: ExecutionEngine,
  ): Promise<Error[]> {
    return runJsProvider(context, tasks, engine);
  }
}
