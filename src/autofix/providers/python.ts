import * as io from "@actions/io";

import type { ExecutionEngine } from "@/autofix/engine";
import type { ExecutionTask, LanguageProvider, ProjectContext, ToolAdapter } from "@/autofix/types";

import { RuffAdapter } from "@/autofix/adapters/python/ruff";
import { collectErrors, formatCommand, runLoggedCommand, TaskCancelledError } from "@/autofix/exec";
import {
  detectPythonPackageManager,
  findPythonProjectContext,
  hasPythonProject,
  hasPythonSource,
  validatePythonPmInfoStructure,
  type PythonPackageManagerInfo,
} from "@/python-env";
import {
  DEFAULT_MAX_SCAN_DIRS,
  DEFAULT_NO_PROJECT_SCAN_DIRS,
} from "@/python-env/project-inspector";

const PYTHON_SETUP_OUTCOME_VARS = [
  "PYTHON_SETUP_OUTCOME",
  "UV_SETUP_OUTCOME",
  "PY_SETUP_OUTCOME",
] as const;

const RUFF_SETUP_OUTCOME_VAR = "RUFF_SETUP_OUTCOME";

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function anySetupFailed(vars: readonly string[]): boolean {
  return vars.some((name) => process.env[name] === "failure");
}

/**
 * Runs a Python install command, resolving the executable on PATH before logging. If the
 * executable is unavailable, throws without emitting an `Executing:` line. Surfaces an
 * actionable error on non-zero exit.
 *
 * When `signal` is provided the command runs on the controlled path and throws a cancellation
 * error if aborted mid-command, so cancellation reaches dependency setup too.
 */
async function runPythonInstallCommand(
  executable: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal,
): Promise<void> {
  const exitCode = await runLoggedCommand(
    executable,
    args,
    cwd,
    async () => {
      const resolved = await io.which(executable, false);
      if (!resolved) {
        throw new Error(`Required executable '${executable}' is not available in PATH.`);
      }
      // Validate availability, but invoke via the logical name to preserve existing behavior.
      return executable;
    },
    { signal, taskId: `${executable}-install` },
  );
  if (exitCode !== 0) {
    const displayCmd = formatCommand(executable, args);
    throw new Error(
      `Python command "${displayCmd}" failed. Check Python environment and dependency configuration.`,
    );
  }
}

/**
 * Installs Python dependencies described by `pmInfo` (uv/pip). Standalone managers with no
 * install commands are treated as a no-op. Logs every command before running it.
 */
export async function installPythonDependencies(
  pmInfo: PythonPackageManagerInfo,
  cwd: string,
  signal?: AbortSignal,
): Promise<void> {
  validatePythonPmInfoStructure(pmInfo, 'Invalid Python environment: "pmInfo" must be an object');

  // Cancellation requested before any work: never probe PATH or report a no-op success.
  if (signal?.aborted) {
    throw new TaskCancelledError(`${pmInfo.name}-install`, "python dependency setup");
  }

  const requiredBin = pmInfo.name === "pip" ? "pip" : pmInfo.name;
  const hasPmBin = Boolean(await io.which(requiredBin, false));

  // Re-check after the async PATH lookup: cancellation may have arrived while it was in flight,
  // and the standalone / no-install branches below must not report success in that case.
  if (signal?.aborted) {
    throw new TaskCancelledError(`${pmInfo.name}-install`, "python dependency setup");
  }

  if (!hasPmBin && !pmInfo.isStandalone) {
    throw new Error(`Required Python package manager '${requiredBin}' is not available in PATH.`);
  }

  if (pmInfo.isStandalone || pmInfo.installCommands.length === 0) {
    return;
  }

  for (const { executable, args } of pmInfo.installCommands) {
    await runPythonInstallCommand(executable, args, cwd, signal);
  }
}

/**
 * Python provider lifecycle: installs Python dependencies (gated on Python setup outcomes)
 * and executes Ruff tasks (gated on the Ruff setup outcome) as independent steps.
 */
async function runPythonProvider(
  context: ProjectContext,
  tasks: ExecutionTask[],
  engine: ExecutionEngine,
): Promise<Error[]> {
  const hasSourceCode =
    context.python?.hasSource ??
    (() => {
      const ctx = findPythonProjectContext(context.cwd);
      const hasProject = hasPythonProject(context.cwd, { ctx });
      const maxScanDirs = hasProject ? DEFAULT_MAX_SCAN_DIRS : DEFAULT_NO_PROJECT_SCAN_DIRS;
      return hasPythonSource(context.cwd, undefined, maxScanDirs).found;
    })();
  const isPythonProject = context.python?.hasProject ?? hasPythonProject(context.cwd);

  const errors: Error[] = [];

  // Install Python dependencies for detected Python projects
  if (isPythonProject && !anySetupFailed(PYTHON_SETUP_OUTCOME_VARS)) {
    const pmInfo = detectPythonPackageManager(context.cwd, undefined, {
      ctx: context.python?.inspection ?? undefined,
      hasSource: hasSourceCode,
      isProject: isPythonProject,
    });
    if (pmInfo) {
      try {
        await installPythonDependencies(pmInfo, context.cwd, engine.getSignal());
      } catch (error) {
        errors.push(toError(error));
      }
    }
  } else if (isPythonProject) {
    errors.push(new Error("Python runtime or package manager setup failed."));
  }

  // Execute Ruff tasks only when Python source files are present
  if (hasSourceCode) {
    // Check Ruff setup only when source exists
    if (process.env[RUFF_SETUP_OUTCOME_VAR] === "failure") {
      errors.push(new Error("Ruff setup failed."));
      return errors;
    }

    // If dependency installation failed, don't proceed with Ruff
    if (errors.length > 0) {
      return errors;
    }

    if (tasks.length > 0) {
      errors.push(...collectErrors(await engine.executeTasks(tasks)));
    }
  }

  return errors;
}

export class PythonLanguageProvider implements LanguageProvider {
  public readonly id = "python";
  public readonly name = "Python";
  public readonly executionOrder = 1;

  private ruffAdapter = new RuffAdapter();

  public detect(context: ProjectContext): boolean {
    const py = context.python;
    if (py?.hasSource || py?.hasProject || py?.hasManifest) {
      return true;
    }
    return hasPythonProject(context.cwd);
  }

  public getAdapters(_context: ProjectContext): ToolAdapter[] {
    return [this.ruffAdapter];
  }

  public run(
    context: ProjectContext,
    tasks: ExecutionTask[],
    engine: ExecutionEngine,
  ): Promise<Error[]> {
    return runPythonProvider(context, tasks, engine);
  }
}
