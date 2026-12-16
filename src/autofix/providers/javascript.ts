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
  provisionTool,
  collectProvisioningRequirements,
  logProvisioningPlan,
} from "@/autofix/tool-provisioning";
import {
  getJsInstallationPlan,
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
 * Uses the same provisioning logic as runJsProvider.
 */
export async function installAndExecuteJsTasks(
  context: ProjectContext,
  tasks: ExecutionTask[],
  engine: ExecutionEngine,
): Promise<Error[]> {
  return runJsProvider(context, tasks, engine);
}

/**
 * JavaScript provider lifecycle: gates on JS setup outcomes, provisions tools,
 * and executes the provider's tasks. Returns aggregated errors (empty on success).
 *
 * Tool provisioning is driven by the execution plan:
 * - Project-local binaries are preferred
 * - Project dependencies are installed only when a task requires them
 * - Missing tools are provisioned via pinned npx when applicable (Vite+ included:
 *   declared in the project it is installed with the project dependencies,
 *   otherwise the pinned `vite-plus` package provides the `vp` binary)
 * - Provisioning failures for one tool don't block independent tools
 */
async function runJsProvider(
  context: ProjectContext,
  tasks: ExecutionTask[],
  engine: ExecutionEngine,
): Promise<Error[]> {
  if (anySetupFailed(JS_SETUP_OUTCOME_VARS)) {
    return [new Error("JavaScript runtime or package manager setup failed.")];
  }

  // No tasks = no need to provision tools or install dependencies.
  if (tasks.length === 0) {
    core.info(
      "No autofix tasks planned for JavaScript. Skipping tool provisioning and dependency installation.",
    );
    return [];
  }

  // Collect and log provisioning requirements for observability
  const requirements = collectProvisioningRequirements(tasks, context);
  logProvisioningPlan(requirements);

  const jsEnv: JsProjectEnvironment = context.javascript?.env ?? {
    hasPackageJson: false,
    hasBunVersionFile: false,
    hasNodeVersionFile: false,
    hasPnpmLock: false,
    hasPackageLock: false,
    hasBunLock: false,
  };

  // Check for package.json errors early
  if (jsEnv.hasPackageJson && jsEnv.packageJsonError) {
    return [new Error(jsEnv.packageJsonError)];
  }

  // Resolve tools for each task, handling provisioning per task
  const resolvedTasks: ExecutionTask[] = [];
  const provisioningErrors: Error[] = [];
  let projectInstallRequired = false;

  for (const task of tasks) {
    try {
      const resolved = await provisionTool(context.cwd, task, context);
      resolvedTasks.push({
        ...task,
        executable: resolved.executable,
        args: resolved.args,
        resolution: resolved.source === "npx" ? "passthrough" : task.resolution,
      });
      if (resolved.requiresProjectInstall) {
        projectInstallRequired = true;
      }
    } catch (error) {
      provisioningErrors.push(error instanceof Error ? error : new Error(String(error)));
    }
  }

  // If all tasks failed provisioning, return errors
  if (resolvedTasks.length === 0) {
    return provisioningErrors;
  }

  // Install project dependencies only if at least one task requires them
  if (projectInstallRequired && jsEnv.hasPackageJson) {
    const jsCtx = { ...context, javascript: { ...context.javascript, env: jsEnv } };
    const pm = resolveJsPm(jsCtx);
    try {
      await installJsDependencies(context.cwd, pm, engine.getSignal());
    } catch (error) {
      return provisioningErrors.concat(toError(error));
    }
  } else if (!jsEnv.hasPackageJson) {
    core.info("No package.json found. Skipping dependency installation.");
  }

  const results = await engine.executeTasks(resolvedTasks);
  return provisioningErrors.concat(collectErrors(results));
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
    return Boolean(js?.env?.hasPackageJson || js?.hasSource);
  }

  public getAdapters(_context: ProjectContext): ToolAdapter[] {
    // Explicit toolchains (Biome, Prettier, ESLint, Oxlint, Oxfmt) take priority
    // when the project has explicitly configured them. Vite+ serves as the default
    // formatter/linter for JavaScript/TypeScript only when no explicit toolchain is detected.
    // The capability gate in the planner will skip tools whose capabilities are already covered.
    return [
      this.scriptAdapter,
      this.biomeAdapter,
      this.oxfmtAdapter,
      this.prettierAdapter,
      this.oxlintAdapter,
      this.eslintAdapter,
      this.vitePlusAdapter,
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
