# Error Handling

How errors are thrown, propagated, and reported across the composite actions and resolution modules.

## Propagation

Modules throw native JavaScript `Error` instances with actionable messages; `core.setFailed(message)` and `core.error(message)` report failures to the runner.

The project does **not** use a custom error-class hierarchy. Ordinary failures are plain `Error` instances. Three narrow, purpose-built `Error` subclasses exist only to carry execution-control semantics that the orchestrator must distinguish (see [Timeout and cancellation](#timeout-and-cancellation)):

- `TaskTimeoutError` — a task exceeded its `timeoutMs` and its process was terminated.
- `TaskCancelledError` — execution was cancelled via an `AbortSignal` and the active process was terminated.
- `TaskTerminationError` — a timeout or cancellation was requested but the process **could not** be terminated and may still be running. It preserves the original cause on `cause` (`"timeout"` or `"cancelled"`); callers must not assume the process is gone.

A helper, `withTaskContext()` in `src/autofix/engine.ts`, **wraps** an exceptional execution error (executable-resolution or process-launch failure) with the failing task's id and display command: `Task "<id>" (<command>) could not be executed: <original message>`. The original message is preserved verbatim as a suffix, so no diagnostic information is lost. This is error _enrichment_, not a class hierarchy — the wrapper is a plain `Error`.

Each bundled entrypoint wraps its work in a top-level boundary:

- `dist/environment-resolver.mjs` — catches unparseable manifests and package-manager conflicts.
- `dist/pages/site-variables.mjs` — warns (does not fail) on missing or inconsistent `GITHUB_REPOSITORY` / `GITHUB_REPOSITORY_OWNER`.
- `dist/pages/build-command.mjs` — catches non-zero build exit codes and output-directory validation errors.
- `dist/autofix.mjs` — runs JavaScript, Python, and Rust providers in execution order, independently, and aggregates their errors before failing the step. Ordinary task failures do not stop remaining tasks or providers; cancellation stops the run and prevents subsequent providers from starting.

## Build failure log

`runBuildCommand()` in `src/pages/build-command.ts` writes failure details to `${RUNNER_TEMP}/pages_build_error.log` (when `RUNNER_TEMP` is set) so CI can assert the reason. Messages:

- `Build command execution failed with exit code <n>.`
- `Build output validation failed: <reason>` (e.g. `Configured build output directory 'dist' does not exist.`)

The Pages E2E suite (tests/e2e/pages/pages-e2e.test.ts) asserts both the exit code and the exact log contents for negative scenarios.

## Autofix execution failures

`ExecutionEngine.executeTasks()` (`src/autofix/engine.ts`) runs tasks sequentially and applies a **continue-on-error** policy for ordinary failures: a failing task records an error but does not stop the remaining tasks. All task errors are aggregated (in order) and reported together via `core.setFailed` after every provider has run, so any language's failure never suppresses another's diagnostics. Ordinary task failures do not stop remaining tasks or providers; cancellation stops the run and prevents subsequent providers from starting.

### Non-zero exit formatting

Two paths produce a non-zero-exit error, and they differ intentionally:

- **Default formatting** (no `formatFailure`): `Task "<id>" (<command>) failed with exit code <n>.` — includes the task id, the command, and the exit code.
- **Adapter-provided `task.formatFailure`**: prefixed with `Task "<id>": ` and otherwise surfaced verbatim, so the adapter can emit richer, tool-specific diagnostics while the failing task stays identifiable. The prefix intentionally does not repeat the command (the adapter message already names it). Examples: `Task "ruff-lint-fix": Ruff command "ruff check --fix ." failed. Check Python and Ruff configuration.`; `Task "script-fix": Script "fix" failed while executing "npm run fix".`.

### Resolution and launch failures

Executable resolution or process launch failure: `Task "<id>" (<command>) could not be executed: <original message>`. The original actionable text is preserved verbatim as a suffix — for example `Configured tool "Prettier" could not run: executable "prettier" is not available in node_modules/.bin or PATH. Please install "prettier" in project dependencies.` or `Required binary 'ruff' is not available in PATH.`

Resolution runs before the `Executing:` log line, so an unavailable executable never produces a misleading `Executing:` entry.

### Timeout and cancellation

Both are opt-in and never applied by default, so existing workflows are unaffected.

- **Per-task timeout** — set `timeoutMs` (a positive, finite number of milliseconds) on an `ExecutionTask`. Invalid values (`0`, negative, `NaN`, non-finite) are rejected before the task runs. When a task exceeds its timeout, the engine terminates the actual child process, waits for it to exit, records a `TaskTimeoutError` (`Task "<id>" (<command>) timed out after <n>ms.`), and continues with the next task (continue-on-error still applies). A timed-out task is never reported as successful.
- **Cancellation** — pass an `AbortSignal` to `run(cwd, { signal })` (or construct `ExecutionEngine` with `{ signal }`). When aborted, the engine terminates the active process, records a `TaskCancelledError` (`Task "<id>" (<command>) was cancelled.`), and **stops launching new tasks** — subsequent tasks and providers do not start, regardless of continue-on-error. Cancellation before a task starts prevents that task from launching; cancellation after a process already exited is a no-op. Cancellation is reported as a failure (never as success) and is distinguishable from both timeout and ordinary failure via `instanceof TaskCancelledError` / `TaskTimeoutError` (or `isCancellation()`).
- **Provider setup is cancellable too** — dependency installation (`installJsDependencies`, `installPythonDependencies`) runs on the controlled path when a signal is present, so an abort mid-install terminates the install process and surfaces a `TaskCancelledError` rather than silently completing setup. `run()` also re-checks the signal before each provider lifecycle, so a cancellation requested between providers is honored and reported.

If a forced kill cannot be delivered (the escalation `kill` throws or reports failure), the outcome is a `TaskTerminationError` — **not** a clean timeout/cancellation — because the process may still be running. A cancellation that cannot be honored stops the run (like a clean cancellation); a timeout that cannot be honored continues per continue-on-error.

| Outcome            | Trigger                        | Process terminated | Continues to next task    | Error type             |
| ------------------ | ------------------------------ | ------------------ | ------------------------- | ---------------------- |
| Ordinary           | Non-zero exit / launch failure | n/a                | Yes (continue-on-error)   | `Error`                |
| Timeout            | `timeoutMs` exceeded           | Yes                | Yes                       | `TaskTimeoutError`     |
| Cancelled          | `AbortSignal` aborted          | Yes                | No (stops the run)        | `TaskCancelledError`   |
| Termination failed | Forced kill could not be sent  | No (may persist)   | Timeout: yes / Cancel: no | `TaskTerminationError` |

### Process termination and limitations

Process termination uses Node's `child_process.spawn` with an `AbortSignal` (the default path uses `@actions/exec`, which has no termination API). On timeout or cancellation the child first receives the platform termination signal; if it does not exit within an internal grace period (default 1s) it is force-killed (`SIGKILL` on POSIX, `TerminateProcess` on Windows). A forced kill is only treated as successful once the child `close` event confirms it was reaped; if the kill cannot be delivered, the run reports a `TaskTerminationError` instead of a false success. The engine settles **only on the child `close` event** — never on the abort-induced `error` event — so a timed-out/cancelled process is fully reaped before the next task starts, and no orphaned process is left behind by the task itself. The first termination cause (timeout vs cancellation) is locked, so a race resolves deterministically. Only the **direct** child is terminated; if a tool spawns its own subprocesses that do not die with the parent, those descendants may outlive the task. Portable, safe process-tree termination is intentionally out of scope. Cancelling before `run()` starts any provider (a pre-aborted signal) skips provider detection and lifecycle entirely and reports the cancellation.

### Troubleshooting

- `could not be executed: ... is not available` — the tool's executable was not found in `node_modules/.bin` or `PATH`. Install the named package in the project, or provision the binary (e.g. the Ruff action) before autofix runs.
- `failed with exit code <n>` — the command launched but returned non-zero. Inspect the task's command in the message and the streamed command output above it.
- `timed out after <n>ms` — the task exceeded its configured `timeoutMs` and was terminated. Raise `timeoutMs` for that task or investigate why the command hangs.
- `was cancelled` — an `AbortSignal` was aborted. The run stopped intentionally; no further tasks or providers were started. Dependency installation is cancellable too, so this may surface during setup.
- `could not be terminated and may still be running` — a forced kill could not be delivered after a timeout/cancellation. The process may persist; inspect the runner for orphaned processes. This is a `TaskTerminationError`, distinct from a clean timeout/cancellation.
- Multiple `Task "..."` lines under `Failed to run scripts:` — each line is an independent failure; fix them in any order, then re-run.

## Pages Troubleshooting

- `Build command execution failed with exit code <n>.` — the configured or default build command returned non-zero. Inspect the streamed build output above the error for the underlying failure. For Vite+ projects, ensure `vp` (or `vpr`) is installed and the build succeeds locally.
- `Build output validation failed: Configured build output directory '<path>' does not exist.` — the `path` input directory was not produced by the build. Verify the build command writes to the expected directory and that `path` matches it (default `dist`).
- `Build output validation failed: Configured build output path '<path>' is not a directory.` — `path` resolves to a file, not a directory. Correct the `path` input to point at a directory.
- `Build output validation failed: Configured build output directory '<path>' is empty.` — the output directory exists but contains no files. The build may have produced no artifacts; check the build command and configuration.
- `Failed to resolve build command: Primary Vite+ executable "vp" and fallback executable "vpr" are both unavailable in PATH.` — Vite+ is detected but neither `vp` nor `vpr` is installed. Install Vite+ in the project or use a custom `build-command` input.
- `GITHUB_REPOSITORY or GITHUB_REPOSITORY_OWNER not set. Skipping site variables.` — site variables (`SITE`, `BASE`, `BASE_URL`) are only resolved when GitHub repository metadata is available. This warning is expected outside GitHub Actions or in custom environments where these variables are unavailable; the build and upload still proceed.
- `Invalid GITHUB_REPOSITORY format '...'. Expected 'owner/repo'. Skipping site variables.` — repository metadata is malformed. Site variables are skipped; build and upload are unaffected.
- `Inconsistent repository owner metadata: ... Skipping site variables.` — `GITHUB_REPOSITORY` owner does not match `GITHUB_REPOSITORY_OWNER`. Site variables are skipped; build and upload are unaffected.

## Invariants

- **No silent failures** — any unhandled error terminates the step non-zero.
- **Aggregated diagnostics** — in `autofix`, any language's failure does not suppress another; all errors are logged before `setFailed`.
- **Continue-on-error within a provider** — an ordinary failing task does not abort the remaining tasks; every failure is reported with its task id and command.
- **Explicit cancellation stops the run** — cancellation terminates the active process and prevents subsequent tasks and providers from starting, regardless of continue-on-error.
- **Deterministic aggregation** — errors are collected in task order; timeout and cancellation are distinct, typed outcomes that are never reported as success.
