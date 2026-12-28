# Execution Engine

Command execution, error handling, and process lifecycle in `src/autofix/engine.ts` (see `docs/errors.md` for the error model details).

## Task execution

`ExecutionEngine.executeTasks()` runs tasks sequentially with a **continue-on-error** policy for ordinary failures: a failing task records an error but does not stop the remaining tasks. All errors are collected (in order) and reported together via `core.setFailed` after every provider has run, so one language's failure never suppresses another language's diagnostics.

## Process lifecycle

- Executable resolution happens before the `Executing:` log line — an unavailable executable never produces a misleading `Executing:` entry.
- Commands run via binary name + argument array (not `sh -c` / `bash -c`), so shell metacharacters are treated as literal argument text, not control operators.
- Timeout and cancellation are opt-in and are not applied by default, so existing workflows are unaffected.
- If a forced kill cannot be delivered, the result is a `TaskTerminationError` (not a clean timeout/cancellation) because the process may still be running.

## Key constraints

- Do not run unverified scripts.
- Do not skip errors in a command chain.
- Every failure is tagged with the failing task's id and command for easy diagnosis.
