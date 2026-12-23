import * as core from "@actions/core";
import * as exec from "@actions/exec";
import { spawn } from "node:child_process";

export interface ExecutionResultLike {
  error?: Error;
}

/**
 * Extracts the `Error` from each result that has one, preserving order.
 * Shared by the orchestrator and providers so failure aggregation stays consistent.
 */
export function collectErrors<T extends ExecutionResultLike>(results: readonly T[]): Error[] {
  return results.filter((r) => r.error).map((r) => r.error as Error);
}

/**
 * Formats a command and its arguments into a readable display string for logs and error
 * messages. This is a human-readable representation, NOT a guaranteed copy-pasteable shell
 * command: it quotes arguments so the boundaries are unambiguous, but does not fully escape
 * every shell metacharacter. The actual process is always invoked via `exec.exec` with the
 * original, unmodified argument array — this function never mutates or shells out.
 *
 * - Preserves argument order.
 * - Leaves simple tokens (no whitespace, quotes, or shell-sensitive characters) unquoted.
 * - Single-quotes any other token, escaping embedded single quotes as `'\''`.
 * - Never mutates the arguments passed to the process.
 */
export function formatCommand(executable: string, args: readonly string[]): string {
  const parts = [executable, ...args];
  return parts.map(formatToken).join(" ").trim();
}

// Tokens matching this set are safe to display without quoting.
const SAFE_TOKEN = /^[A-Za-z0-9_@%+=:,./-]+$/;

function formatToken(token: string): string {
  if (token.length === 0) return "''";
  if (SAFE_TOKEN.test(token)) return token;
  // Single-quote and escape any embedded single quotes for an unambiguous display.
  return `'${token.replace(/'/g, "'\\''")}'`;
}

/**
 * Logs a command with the shared `Executing:` prefix immediately before it runs.
 * Call this only after executable resolution has succeeded.
 */
function logExecuting(executable: string, args: readonly string[]): void {
  core.info(`Executing: ${formatCommand(executable, args)}`);
}

/**
 * Resolves a command's executable before logging. Implementations return the executable to
 * actually invoke (which may be an absolute resolved path) or throw when the executable is
 * unavailable. Because resolution runs before `logExecuting`, a failed resolution never emits
 * an `Executing:` line.
 */
export type ExecutableResolver = () => Promise<string> | string;

export interface RunLoggedOptions {
  env?: Record<string, string>;
  /**
   * When set, the command runs through the controlled (spawn + `AbortSignal`) path so the actual
   * process can be terminated. On cancellation or a termination failure the command throws a
   * distinguishable error instead of returning an exit code. Omit to keep the default
   * `@actions/exec` behavior (no cancellation).
   */
  signal?: AbortSignal;
  /** Identifies the command in cancellation/termination error messages (defaults to the executable). */
  taskId?: string;
}

/**
 * Runs a command after logging it, returning the exit code.
 *
 * Resolution is mandatory: `resolve` runs first, and only on success is the `Executing:` line
 * emitted and the process invoked. If `resolve` throws, the error propagates and nothing is
 * logged — so an unavailable executable never produces a misleading `Executing:` log.
 *
 * The logged command uses `displayExecutable` (the logical tool name) so logs stay readable,
 * while the process is invoked via the resolved executable (which may be an absolute path).
 *
 * When `options.signal` is provided the command runs on the controlled path and throws
 * `TaskCancelledError` / `TaskTerminationError` if it is cancelled or cannot be terminated, so
 * provider setup (dependency installation) is cancellable too. Without a signal the behavior is
 * unchanged (`@actions/exec`).
 *
 * Callers are responsible for handling non-zero exit codes.
 */
export async function runLoggedCommand(
  displayExecutable: string,
  args: readonly string[],
  cwd: string,
  resolve: ExecutableResolver,
  options?: RunLoggedOptions,
): Promise<number> {
  // Cancellation requested before the command starts: never resolve, log, or spawn.
  if (options?.signal?.aborted) {
    const displayCmd = formatCommand(displayExecutable, args);
    throw new TaskCancelledError(options.taskId ?? displayExecutable, displayCmd);
  }

  if (!options?.signal) {
    const resolvedExecutable = await resolve();
    logExecuting(displayExecutable, args);
    return exec.exec(resolvedExecutable, [...args], {
      cwd,
      env: options?.env,
      ignoreReturnCode: true,
    });
  }

  const result = await runControlledCommand(displayExecutable, args, cwd, resolve, {
    env: options.env,
    signal: options.signal,
  });
  if (result.kind === "exit") {
    return result.exitCode;
  }

  const displayCmd = formatCommand(displayExecutable, args);
  const taskId = options.taskId ?? displayExecutable;
  if (result.kind === "cancelled") {
    throw new TaskCancelledError(taskId, displayCmd);
  }
  if (result.kind === "termination-failed") {
    throw new TaskTerminationError(taskId, displayCmd, result.cause);
  }
  // Unreachable without a configured timeout, but keep the branch explicit and type-safe.
  throw new TaskTimeoutError(taskId, displayCmd, 0);
}

import { toError } from "@/autofix/errors";

const IS_WINDOWS = process.platform === "win32";

/**
 * Sends a signal to a process group (negative pid) on POSIX. Returns `true` when the signal
 * was delivered or the group already no longer exists (ESRCH), and `false` when the signal
 * could not be delivered for another reason (e.g. EPERM). Used to terminate a detached child's
 * entire process group so descendants spawned by the tool are not orphaned.
 */
function signalProcessGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      // The group is already gone; treat it as delivered so the caller waits for `close`.
      return true;
    }
    return false;
  }
}

/** The first termination cause wins; later signals never override it. */
type TerminationCause = "timeout" | "cancelled";

/**
 * Error raised when a task exceeds its configured `timeoutMs`. The process is terminated before
 * this error is surfaced. Distinct from an ordinary non-zero exit and from cancellation.
 */
export class TaskTimeoutError extends Error {
  public readonly taskId: string;
  public readonly command: string;
  public readonly timeoutMs: number;

  constructor(taskId: string, command: string, timeoutMs: number) {
    super(`Task "${taskId}" (${command}) timed out after ${timeoutMs}ms.`);
    this.name = "TaskTimeoutError";
    this.taskId = taskId;
    this.command = command;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Error raised when execution is cancelled via an `AbortSignal` while a task is running or before
 * it starts. The active process is terminated. Distinct from an ordinary non-zero exit and from a
 * timeout. Orchestration uses {@link isCancellation} to stop launching further work.
 */
export class TaskCancelledError extends Error {
  public readonly taskId: string;
  public readonly command: string;

  constructor(taskId: string, command: string) {
    super(`Task "${taskId}" (${command}) was cancelled.`);
    this.name = "TaskCancelledError";
    this.taskId = taskId;
    this.command = command;
  }
}

/** Type guard identifying a cancellation error so orchestration can stop intentionally. */
export function isCancellation(error: unknown): error is TaskCancelledError {
  return error instanceof TaskCancelledError;
}

/**
 * Type guard identifying an error that represents a cancellation the orchestrator must honor by
 * stopping the run — either a clean {@link TaskCancelledError} or a {@link TaskTerminationError}
 * whose original cause was cancellation (the process could not be terminated, but the user asked to
 * cancel). A `TaskTerminationError` with `cause === "timeout"` is deliberately excluded: it must
 * follow the timeout policy (continue-on-error), not the cancellation policy.
 */
export function isCancellationOutcome(
  error: unknown,
): error is TaskCancelledError | TaskTerminationError {
  if (error instanceof TaskCancelledError) {
    return true;
  }
  return error instanceof TaskTerminationError && error.cause === "cancelled";
}

/**
 * Error raised when a task's process could not be terminated after a timeout or cancellation and
 * may still be running. Distinct from a clean timeout/cancellation: the caller must not assume the
 * process is gone, so the original termination cause is preserved on `cause`.
 */
export class TaskTerminationError extends Error {
  public readonly taskId: string;
  public readonly command: string;
  public readonly cause: TerminationCause;

  constructor(taskId: string, command: string, cause: TerminationCause) {
    const reason = cause === "timeout" ? "timed out" : "was cancelled";
    super(
      `Task "${taskId}" (${command}) ${reason} but the process could not be terminated and may still be running.`,
    );
    this.name = "TaskTerminationError";
    this.taskId = taskId;
    this.command = command;
    this.cause = cause;
  }
}

/**
 * Validates a task's optional timeout. Returns the value unchanged when it is `undefined` (no
 * timeout). Rejects zero, negative, `NaN`, and non-finite values, which can never represent a
 * usable duration.
 */
export function validateTaskTimeout(
  timeoutMs: number | undefined,
  taskId: string,
): number | undefined {
  if (timeoutMs === undefined) {
    return undefined;
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(
      `Task "${taskId}" has an invalid timeout of ${timeoutMs}. Timeout must be a positive, finite number of milliseconds.`,
    );
  }
  return timeoutMs;
}

function isCmdFile(toolPath: string): boolean {
  const upper = toolPath.toUpperCase();
  return upper.endsWith(".CMD") || upper.endsWith(".BAT");
}

/**
 * Quotes a single argument for the Windows `cmd.exe` command-line parser (used only when the
 * resolved executable is a `.cmd`/`.bat` shim). Ported from `@actions/exec`'s ToolRunner so the
 * controlled spawn path matches the quoting the default path already relies on. This is verbatim
 * argument construction (no shell re-parsing of user input), not unsafe shell string building.
 */
function quoteCmdArg(arg: string): string {
  if (arg.length === 0) {
    return '""';
  }
  const cmdSpecialChars = [
    " ",
    "\t",
    "&",
    "(",
    ")",
    "[",
    "]",
    "{",
    "}",
    "^",
    "=",
    ";",
    "!",
    "'",
    "+",
    ",",
    "`",
    "~",
    "|",
    "<",
    ">",
    '"',
  ];
  let needsQuotes = false;
  for (const char of arg) {
    if (cmdSpecialChars.includes(char)) {
      needsQuotes = true;
      break;
    }
  }
  if (!needsQuotes) {
    return arg;
  }
  let reverse = '"';
  let quoteHit = true;
  for (let i = arg.length; i > 0; i--) {
    reverse += arg[i - 1];
    if (quoteHit && arg[i - 1] === "\\") {
      reverse += "\\";
    } else if (arg[i - 1] === '"') {
      quoteHit = true;
      reverse += '"';
    } else {
      quoteHit = false;
    }
  }
  reverse += '"';
  return reverse.split("").reverse().join("");
}

interface SpawnTarget {
  file: string;
  args: string[];
  verbatim: boolean;
}

/**
 * Computes the actual executable and arguments to hand to `child_process.spawn`. On Windows a
 * `.cmd`/`.bat` shim cannot be spawned directly, so it is launched through `%COMSPEC%`
 * (`cmd.exe /D /S /C`) with verbatim arguments — mirroring `@actions/exec`. Other platforms and
 * `.exe` files are spawned directly and Node applies its own argument quoting.
 */
function getSpawnTarget(executable: string, args: readonly string[]): SpawnTarget {
  if (IS_WINDOWS && isCmdFile(executable)) {
    const comspec = process.env.COMSPEC || "cmd.exe";
    let argline = `/D /S /C "${quoteCmdArg(executable)}`;
    for (const arg of args) {
      argline += ` ${quoteCmdArg(arg)}`;
    }
    argline += '"';
    return { file: comspec, args: [argline], verbatim: true };
  }
  return { file: executable, args: [...args], verbatim: false };
}

export interface ControlledRunOptions {
  env?: Record<string, string>;
  /** Positive, finite duration in milliseconds. Omit for no timeout. */
  timeoutMs?: number;
  /** External cancellation signal. When aborted, the child process is terminated. */
  signal?: AbortSignal;
  /**
   * Internal grace period (ms) between the initial termination signal and a forced kill, used when
   * a process ignores the initial signal. Defaults to {@link DEFAULT_TERMINATION_GRACE_MS}.
   */
  terminationGraceMs?: number;
}

/** Default grace period before escalating a termination to a forced kill. */
export const DEFAULT_TERMINATION_GRACE_MS = 1000;

/**
 * How long to wait for a process group to disappear after SIGKILL before reporting
 * `termination-failed`. SIGKILL cannot be caught, but a process in uninterruptible sleep
 * (or an unreaped zombie) can remain observable briefly; bounded waiting prevents a hung
 * task while still failing closed if the group truly cannot be reaped.
 */
const FINAL_TERMINATION_WAIT_MS = 1000;
const GROUP_POLL_INTERVAL_MS = 25;

/**
 * Discriminated outcome of a controlled run. `timeout`, `cancelled`, and `termination-failed` are
 * control-flow outcomes (the process was terminated, or termination was attempted but failed), not
 * ordinary exit codes, so callers can apply the correct policy.
 */
export type ControlledRunResult =
  | { kind: "exit"; exitCode: number }
  | { kind: "timeout"; exitCode: number }
  | { kind: "cancelled"; exitCode: number }
  | { kind: "termination-failed"; exitCode: number; cause: TerminationCause };

/**
 * Runs a command with optional timeout and cancellation, terminating the actual child process
 * (not merely abandoning the awaited promise) via `child_process.spawn`'s `AbortSignal` support.
 *
 * Lifecycle and cleanup guarantees:
 * - Resolution runs first; a resolution failure throws before any `Executing:` line is logged.
 * - The promise settles **only on the child `close` event** (or a handled termination failure),
 *   never on the abort-induced `error` event — `close` fires once the process is actually reaped,
 *   so sequential execution never advances while a prior process is still terminating.
 * - The first termination cause (timeout vs cancellation) is locked; later signals do not
 *   overwrite it, so races resolve deterministically.
 * - On timeout/cancellation the child first receives the platform termination signal (via the
 *   `AbortSignal`). If it does not exit within `terminationGraceMs`, it is force-killed
 *   (`SIGKILL` on POSIX; `TerminateProcess` on Windows). On POSIX the escalation waits for the
 *   whole process group to disappear — not just the direct child's `close` — so a descendant
 *   that ignored the initial signal cannot be orphaned; the escalation timer is always cleared.
 *   On Windows the direct child is terminated only (documented limitation).
 * - A forced kill that cannot be delivered (throws or returns `false`) settles as
 *   `termination-failed` rather than a clean `timeout`/`cancelled`, preserving the original cause:
 *   the caller must not assume the process is gone. A delivered kill waits for the group (POSIX)
 *   or the direct child (Windows) to disappear; if the group remains observable after SIGKILL
 *   past a bounded wait, it also settles as `termination-failed` rather than hanging.
 * - The timeout timer, escalation timer, and external abort listener are always removed on every
 *   settle path. A process that has already exited is never terminated.
 * - Launch failures (e.g. `ENOENT`, where no process starts and no `close` fires) reject with the
 *   original error so callers keep the useful diagnostic.
 *
 * - On POSIX, the child is spawned detached (its own process group) and termination signals the
 *   entire group, so descendant processes the tool spawns are terminated too. On Windows the
 *   direct child is terminated only; complete descendant cleanup there would require Job Objects
 *   or `taskkill /T`, which is intentionally not wired into this portable path. Documented
 *   limitation: on Windows, descendants of a terminated tool may outlive the task.
 */
export function runControlledCommand(
  displayExecutable: string,
  args: readonly string[],
  cwd: string,
  resolve: ExecutableResolver,
  options: ControlledRunOptions,
): Promise<ControlledRunResult> {
  return Promise.resolve(resolve()).then((resolvedExecutable) => {
    const { env, timeoutMs, signal } = options;
    const graceMs = options.terminationGraceMs ?? DEFAULT_TERMINATION_GRACE_MS;

    // Cancellation requested while resolution was in flight: return before logging or spawning, so
    // no misleading `Executing:` line is emitted for a command that never started.
    if (signal?.aborted) {
      return Promise.resolve<ControlledRunResult>({ kind: "cancelled", exitCode: 1 });
    }

    logExecuting(displayExecutable, args);

    return new Promise<ControlledRunResult>((resolveResult, reject) => {
      const controller = new AbortController();
      let child: ReturnType<typeof spawn> | undefined;
      /**
       * Process-group id of a detached POSIX child (== its pid). When set, termination signals
       * the entire group so descendant processes are not orphaned. Undefined for Windows
       * (uses the direct-child `child.kill()` path) or for non-detached/fake children.
       */
      let groupPid: number | undefined;
      let cause: TerminationCause | undefined;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let finalTimer: ReturnType<typeof setTimeout> | undefined;

      /**
       * Returns true when the direct child's process group still has at least one member.
       * On POSIX the group id equals the detached child's pid; on Windows/non-detached
       * there is no group, so this returns false and callers fall back to the direct child.
       * ESRCH means the group is gone; EPERM/other errors mean it exists but is not
       * signalable, which must be treated as alive rather than silently cleaned up.
       */
      const groupAlive = (): boolean => {
        if (groupPid === undefined) return false;
        try {
          process.kill(-groupPid, 0);
          return true;
        } catch (error) {
          return (error as NodeJS.ErrnoException).code !== "ESRCH";
        }
      };

      /**
       * Waits for the whole process group to disappear after a forced kill. The direct
       * child's `close` may already have fired (or may never fire again if it exited
       * before escalation), so the group — not the direct child — is the liveness signal.
       * Settles cleanly when the group is gone, or as `termination-failed` if it remains
       * observable past the bounded wait.
       */
      const awaitGroupExit = (lockedCause: TerminationCause): void => {
        if (settled) return;
        if (finalTimer !== undefined) return;
        const started = Date.now();
        const poll = (): void => {
          if (settled) return;
          if (groupPid === undefined || !groupAlive()) {
            settle({ kind: lockedCause, exitCode: 1 });
            return;
          }
          if (Date.now() - started > FINAL_TERMINATION_WAIT_MS) {
            settle({ kind: "termination-failed", exitCode: 1, cause: lockedCause });
            return;
          }
          finalTimer = setTimeout(poll, GROUP_POLL_INTERVAL_MS);
        };
        poll();
      };

      const cleanup = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        if (killTimer !== undefined) {
          clearTimeout(killTimer);
          killTimer = undefined;
        }
        if (finalTimer !== undefined) {
          clearTimeout(finalTimer);
          finalTimer = undefined;
        }
        signal?.removeEventListener("abort", onExternalAbort);
      };
      const settle = (result: ControlledRunResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolveResult(result);
      };
      const fail = (error: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(error);
      };
      // Records the first termination cause and triggers termination. Idempotent: a second cause
      // (e.g. a timeout arriving after cancellation) never overrides the first.
      const terminate = (next: TerminationCause): void => {
        if (settled || cause !== undefined) {
          return;
        }
        cause = next;
        controller.abort();
        // POSIX: also terminate the detached child's entire process group so descendants the
        // tool spawned are not orphaned. The direct child receives SIGTERM via the spawn signal
        // too; the group signal is a best-effort superset. A no-op here leaves escalation as the
        // enforcement path.
        if (groupPid !== undefined) {
          signalProcessGroup(groupPid, "SIGTERM");
        }
        // Escalate to a forced kill if the process ignores the initial termination signal.
        // This must not depend on the direct child still being alive: the child may have
        // exited on SIGTERM while a descendant ignored it, in which case `close` would
        // otherwise settle the task and cancel this timer, orphaning the descendant.
        if (killTimer === undefined) {
          killTimer = setTimeout(() => {
            killTimer = undefined;
            if (settled) return;
            const lockedCause = cause ?? "cancelled";
            if (groupPid !== undefined) {
              const killed = signalProcessGroup(groupPid, "SIGKILL");
              if (!killed) {
                // The forced kill could not be delivered. Do not report a clean termination:
                // the process may still be running. Surface a distinct failure that preserves
                // the original cause so the caller reacts and the log stays honest about it.
                if (groupAlive()) {
                  settle({ kind: "termination-failed", exitCode: 1, cause: lockedCause });
                } else {
                  settle({ kind: lockedCause, exitCode: 1 });
                }
                return;
              }
              // The direct child may already be gone; wait for the GROUP to disappear rather
              // than its `close`, so descendants are not left running.
              awaitGroupExit(lockedCause);
              return;
            }
            // No process group (Windows/non-detached): terminate the direct child only,
            // matching the documented Windows limitation. `signalCode` is undefined on
            // minimal/fake child objects, so only an actual signal code counts as exited.
            const childExited =
              child !== undefined &&
              (child.exitCode !== null ||
                (child.signalCode !== undefined && child.signalCode !== null));
            if (!child || childExited) {
              settle({ kind: lockedCause, exitCode: 1 });
              return;
            }
            let killed = false;
            try {
              killed = child.kill("SIGKILL");
            } catch {
              killed = false;
            }
            if (!killed) {
              settle({ kind: "termination-failed", exitCode: 1, cause: lockedCause });
              return;
            }
            // The signal was delivered; wait for the direct child's `close` to confirm it was
            // actually reaped before settling.
          }, graceMs);
        }
      };
      const onExternalAbort = (): void => {
        terminate("cancelled");
      };

      signal?.addEventListener("abort", onExternalAbort, { once: true });
      // Close the race where the signal aborted between the pre-check and the listener.
      if (signal?.aborted) {
        onExternalAbort();
      }

      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          // The process already exited; let the close handler settle as a normal exit.
          if (settled || (child && child.exitCode !== null)) {
            return;
          }
          terminate("timeout");
        }, timeoutMs);
      }

      const target = getSpawnTarget(resolvedExecutable, args);
      try {
        child = spawn(target.file, target.args, {
          cwd,
          env,
          signal: controller.signal,
          // POSIX: put the child in its own process group so termination can signal the entire
          // tree. Windows uses the direct-child path (see terminate/escalation). Mocked or
          // non-detached children simply report no group pid.
          detached: !IS_WINDOWS,
          // Inherit stdout/stderr so command output streams to the runner log; ignore stdin so a
          // tool cannot block reading the parent's input.
          stdio: ["ignore", "inherit", "inherit"],
          windowsHide: true,
          windowsVerbatimArguments: target.verbatim,
          ...(target.verbatim ? { argv0: `"${resolvedExecutable}"` } : {}),
        });
        if (!IS_WINDOWS && typeof child.pid === "number") {
          groupPid = child.pid;
        }
      } catch (error) {
        fail(toError(error));
        return;
      }

      child.on("error", (error) => {
        // An abort-induced error is the expected consequence of termination; the process is still
        // terminating, so wait for `close` instead of settling early. Genuine launch failures
        // (no process started, no `close` will follow) reject immediately.
        if (controller.signal.aborted) {
          return;
        }
        fail(toError(error));
      });

      child.on("close", (code) => {
        if (cause === undefined) {
          settle({ kind: "exit", exitCode: code ?? 0 });
          return;
        }
        // A termination is in progress. If the process group still has members (for example
        // a descendant that ignored SIGTERM), keep waiting for the escalation timer/poller
        // instead of settling on the direct child's close — that would orphan the descendant.
        if (groupPid === undefined || !groupAlive()) {
          settle({ kind: cause, exitCode: code ?? 1 });
        }
      });
    });
  });
}
