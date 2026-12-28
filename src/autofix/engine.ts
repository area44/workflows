import * as io from "@actions/io";

import type { ExecutableResolution, ExecutionTask } from "@/autofix/types";

import { toError } from "@/autofix/errors";
import { formatCommand, runControlledCommand, runLoggedCommand } from "@/autofix/exec";
import {
  TaskCancelledError,
  TaskTerminationError,
  TaskTimeoutError,
  validateTaskTimeout,
} from "@/autofix/exec";
import { resolveProjectBinary, resolveProjectLocalBinary } from "@/autofix/executable-resolver";
import {
  getPackageName,
  readPackageJson,
  rootBinaryIsCompatibleWithMember,
} from "@/autofix/tool-provisioning";

export interface ExecutionResult {
  task: ExecutionTask;
  exitCode: number;
  error?: Error;
}

export interface ExecutionEngineOptions {
  /**
   * Optional cancellation signal. When aborted, the engine stops launching new tasks and
   * terminates the active task's process. Cancellation is reported as a `TaskCancelledError`
   * (never as success) and is distinguishable from timeout and ordinary failure.
   */
  signal?: AbortSignal;
}

/**
 * Wraps an exceptional execution error (executable resolution failure, process launch
 * failure, or any other thrown value) with the failing task's id and display command so the
 * surfaced message is sufficient to diagnose which task and command failed. The original
 * message is preserved verbatim as a suffix so existing actionable text (e.g. the
 * "Configured tool ... could not run" resolution error) is never lost.
 */
function withTaskContext(task: ExecutionTask, error: Error): Error {
  const displayCmd = formatCommand(task.executable, task.args);
  return new Error(`Task "${task.id}" (${displayCmd}) could not be executed: ${error.message}`);
}

/**
 * Builds the failure message for a non-zero exit. Both paths carry the task id so the failing task
 * is always identifiable; neither duplicates the command name.
 * - Default: `Task "<id>" (<command>) failed with exit code <n>.` (the command appears here).
 * - Adapter `formatFailure`: prefixed with `Task "<id>": ` and otherwise surfaced verbatim, so the
 *   adapter's tool-specific text (which already names the command) is preserved without duplication.
 */
function formatFailureMessage(task: ExecutionTask, displayCmd: string, exitCode: number): string {
  if (task.formatFailure) {
    return `Task "${task.id}": ${task.formatFailure(displayCmd, exitCode)}`;
  }
  return `Task "${task.id}" (${displayCmd}) failed with exit code ${exitCode}.`;
}

function buildEnv(task: ExecutionTask): Record<string, string> | undefined {
  if (!task.env) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries({ ...process.env, ...task.env }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  ) as Record<string, string>;
}

export class ExecutionEngine {
  private readonly signal: AbortSignal | undefined;

  constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    options: ExecutionEngineOptions = {},
  ) {
    this.signal = options.signal;
  }

  /**
   * The cancellation signal this engine was constructed with, if any. Providers use it to make
   * their own setup commands (e.g. dependency installation) cancellable, so cancellation reaches
   * work that runs outside {@link executeTasks}.
   */
  public getSignal(): AbortSignal | undefined {
    return this.signal;
  }

  /**
   * Resolves the executable path for a task at execution time (after dependencies are provisioned).
   *
   * Resolution is driven by `task.resolution` (defaults to `project-binary`) rather than by
   * inspecting specific tool ids, so adding a new adapter never requires engine changes.
   */
  public async resolveTaskExecutable(task: ExecutionTask): Promise<string> {
    const resolution: ExecutableResolution = task.resolution ?? "project-binary";

    if (resolution === "passthrough") {
      return task.executable;
    }

    if (resolution === "path") {
      const hasBin = Boolean(await io.which(task.executable, false));
      if (!hasBin) {
        throw new Error(`Required binary '${task.executable}' is not available in PATH.`);
      }
      return task.executable;
    }

    // project-binary: prefer the task's own directory (member-level binary) first,
    // then fall back to the folded workspace root (provisioningCwd). Never let a
    // root binary override a member-specific binary. PATH is consulted last so a
    // root-local binary is still preferred over a global/PATH copy.
    const local = resolveProjectLocalBinary(task.cwd, task.executable, this.platform);
    if (local) return local;
    if (task.provisioningCwd && task.provisioningCwd !== task.cwd) {
      const pkgName = getPackageName(task.toolId) ?? task.requiredPackage;
      const rootAllowed = rootBinaryIsCompatibleWithMember(
        readPackageJson(task.cwd),
        readPackageJson(task.provisioningCwd),
        pkgName,
        task.provisioningCwd,
        task.cwd,
      );
      if (rootAllowed) {
        const rooted = resolveProjectLocalBinary(
          task.provisioningCwd,
          task.executable,
          this.platform,
        );
        if (rooted) return rooted;
      }
    }
    const pathResolved = await resolveProjectBinary(task.cwd, task.executable, this.platform);
    if (pathResolved) return pathResolved;
    const toolName = task.toolName || task.toolId;
    const depName = task.requiredPackage || task.executable;
    throw new Error(
      `Configured tool "${toolName}" could not run: executable "${task.executable}" is not available in node_modules/.bin or PATH. Please install "${depName}" in project dependencies.`,
    );
  }

  /**
   * Executes tasks sequentially, capturing diagnostics and aggregating any task errors.
   *
   * Execution policy:
   * - Ordinary non-zero exits and launch/resolution failures are recorded and the loop continues
   *   (continue-on-error), preserving the existing behavior.
   * - A task timeout terminates that task's process, records a `TaskTimeoutError`, and the loop
   *   continues with the next task.
   * - Cancellation (via the engine's `AbortSignal`) terminates the active process, records a
   *   `TaskCancelledError`, and stops the loop so no subsequent task launches — regardless of any
   *   continue-on-error setting. Cancellation before a task starts prevents that task from running.
   */
  public async executeTasks(tasks: ExecutionTask[]): Promise<ExecutionResult[]> {
    const results: ExecutionResult[] = [];
    const signal = this.signal;

    for (const task of tasks) {
      const displayCmd = formatCommand(task.executable, task.args);

      // Cancellation before the task starts: record it and stop launching new tasks.
      if (signal?.aborted) {
        results.push({ task, exitCode: 1, error: new TaskCancelledError(task.id, displayCmd) });
        break;
      }

      let timeoutMs: number | undefined;
      try {
        timeoutMs = validateTaskTimeout(task.timeoutMs, task.id);
      } catch (error) {
        results.push({ task, exitCode: 1, error: toError(error) });
        continue;
      }

      try {
        const env = buildEnv(task);
        const needsControl = timeoutMs !== undefined || signal !== undefined;

        let exitCode: number;
        if (needsControl) {
          const outcome = await runControlledCommand(
            task.executable,
            task.args,
            task.cwd,
            () => this.resolveTaskExecutable(task),
            { env, timeoutMs, signal },
          );

          if (outcome.kind === "timeout") {
            results.push({
              task,
              exitCode: outcome.exitCode,
              error: new TaskTimeoutError(task.id, displayCmd, timeoutMs ?? 0),
            });
            continue;
          }
          if (outcome.kind === "cancelled") {
            results.push({
              task,
              exitCode: outcome.exitCode,
              error: new TaskCancelledError(task.id, displayCmd),
            });
            break;
          }
          if (outcome.kind === "termination-failed") {
            // The process could not be terminated and may still be running. Surface a distinct
            // error (never a clean exit). A cancellation that cannot be honored stops the loop, just
            // like a clean cancellation; a timeout that cannot be honored continues per policy.
            results.push({
              task,
              exitCode: outcome.exitCode,
              error: new TaskTerminationError(task.id, displayCmd, outcome.cause),
            });
            if (outcome.cause === "cancelled") {
              break;
            }
            continue;
          }
          exitCode = outcome.exitCode;
        } else {
          exitCode = await runLoggedCommand(
            task.executable,
            task.args,
            task.cwd,
            () => this.resolveTaskExecutable(task),
            { env },
          );
        }

        if (exitCode !== 0) {
          results.push({
            task,
            exitCode,
            error: new Error(formatFailureMessage(task, displayCmd, exitCode)),
          });
        } else {
          results.push({ task, exitCode });
        }
      } catch (error) {
        // Resolution and process-launch failures land here. Wrap with task + command context
        // so the error identifies the failing task; the original message is preserved.
        results.push({ task, exitCode: 1, error: withTaskContext(task, toError(error)) });
      }
    }

    return results;
  }
}
