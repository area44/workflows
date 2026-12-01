---
"@area44/workflows": patch
---

feat(autofix): add per-task timeout and AbortSignal cancellation to execution

Tasks may set an optional `timeoutMs`; the engine terminates the actual child
process (via `child_process.spawn` + `AbortSignal`) and reports a `TaskTimeoutError`
when it is exceeded. `run(cwd, { signal })` accepts an `AbortSignal` that terminates
the active process, records a `TaskCancelledError`, and stops launching subsequent
tasks and providers; dependency installation is cancellable too. If a forced kill
cannot be delivered, a distinct `TaskTerminationError` is reported (never a false
success). Both timeout and cancellation are opt-in and distinguishable from ordinary
failures; existing workflows without timeout/cancellation are unchanged.
