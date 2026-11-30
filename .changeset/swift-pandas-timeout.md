---
"@area44/workflows": patch
---

feat(autofix): add per-task timeout and AbortSignal cancellation to execution

Tasks may set an optional `timeoutMs`; the engine terminates the actual child
process (via `child_process.spawn` + `AbortSignal`) and reports a `TaskTimeoutError`
when it is exceeded. `run(cwd, { signal })` accepts an `AbortSignal` that terminates
the active process, records a `TaskCancelledError`, and stops launching subsequent
tasks and providers. Both are opt-in and distinguishable from ordinary failures;
existing workflows without timeout/cancellation are unchanged.
