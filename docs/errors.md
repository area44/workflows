# Error Handling

How errors are thrown, propagated, and reported across the composite actions and resolution modules.

## Propagation

Modules throw native `Error` instances with actionable messages. There are no custom error classes or error-wrapping utilities; `core.setFailed(message)` and `core.error(message)` report failures to the runner.

Each bundled entrypoint wraps its work in a top-level boundary:

- `dist/resolve-environment.mjs` — catches unparseable manifests and package-manager conflicts.
- `dist/pages/site-variables.mjs` — warns (does not fail) on missing or inconsistent `GITHUB_REPOSITORY` / `GITHUB_REPOSITORY_OWNER`.
- `dist/pages/build-command.mjs` — catches non-zero build exit codes and output-directory validation errors.
- `dist/autofix.mjs` — runs JavaScript and Python independently and aggregates their errors before failing the step.

## Build failure log

`runBuildCommand()` in `src/pages/build-command.ts` writes failure details to `${RUNNER_TEMP}/pages_build_error.log` (when `RUNNER_TEMP` is set) so CI can assert the reason. Messages:

- `Build command execution failed with exit code <n>.`
- `Build output validation failed: <reason>` (e.g. `Configured build output directory 'dist' does not exist.`)

`.github/workflows/test-actions.yml` asserts both the exit code and the exact log contents for negative scenarios.

## Autofix execution failures

`ExecutionEngine.executeTasks()` (`src/autofix/engine.ts`) runs tasks sequentially and applies a **continue-on-error** policy: a failing task records an error but does not stop the remaining tasks. All task errors are aggregated (in order) and reported together via `core.setFailed` after every provider has run, so one language's failure never suppresses another's diagnostics.

Each failure message identifies the failing task and command:

- Non-zero exit code: `Task "<id>" (<command>) failed with exit code <n>.` A task may override this with `formatFailure` (e.g. Ruff emits `Ruff command "<command>" failed. Check Python and Ruff configuration.`).
- Executable resolution or process launch failure: `Task "<id>" (<command>) could not be executed: <original message>`. The original actionable text is preserved verbatim as a suffix — for example `Configured tool "Prettier" could not run: executable "prettier" is not available in node_modules/.bin or PATH. Please install "prettier" in project dependencies.` or `Required binary 'ruff' is not available in PATH.`

Resolution runs before the `Executing:` log line, so an unavailable executable never produces a misleading `Executing:` entry.

### Troubleshooting

- `could not be executed: ... is not available` — the tool's executable was not found in `node_modules/.bin` or `PATH`. Install the named package in the project, or provision the binary (e.g. the Ruff action) before autofix runs.
- `failed with exit code <n>` — the command launched but returned non-zero. Inspect the task's command in the message and the streamed command output above it.
- Multiple `Task "..."` lines under `Failed to run scripts:` — each line is an independent failure; fix them in any order, then re-run.

## Invariants

- **No silent failures** — any unhandled error terminates the step non-zero.
- **Aggregated diagnostics** — in `autofix`, one language's failure does not suppress the other; all errors are logged before `setFailed`.
- **Continue-on-error within a provider** — a failing task does not abort the remaining tasks; every failure is reported with its task id and command.
