# Autofix Planner

Task identity, deduplication, planning, and conflict resolution in `src/autofix/planner/index.ts`.

## Task identity

A task is identified by the pair `id@cwd`. The planner removes a duplicate task **only** when the tasks are truly semantically identical:

- Same `id`, same `cwd`, same `executable`, same `args`, same `capability`, same `capabilities`.

Any difference in those fields for the same `id@cwd` is a genuine **conflict**, and the planner throws (fail-closed) — it never silently drops a task.

## Deduplication

`deduplicateTasks()` keeps the first occurrence of each semantically identical task and drops exact duplicates. If a conflict is detected, it throws an `Error` describing both semantics. This ensures:

- No task or per-project-member capability coverage is silently lost.
- No semantically duplicate tasks are created.
- Resolution results are always deterministic.

## Planning process

1. Build `effectiveContext` from `ProjectContext` (compute javascript/python/rust capabilities if not already present).
2. Iterate providers in registration order; each detected provider calls `getAdapters()`.
3. Each detected and eligible adapter calls `adapter.plan(context)`.
4. Filter tasks by enabled capability (`filterTasksByCapability`).
5. Vite+ fallback runs for workspace root and members independently, tracked per scope.
6. Deduplicate tasks (throwing on conflict).
7. Emit `PlannedExecution` (tasks, selectedTools, skippedTools, summary).

## Capability coverage

Coverage comes from **tasks actually emitted**, not from adapter-declared capabilities. An adapter that declares a capability but emits no task claims no coverage, so another adapter in the same scope can still provide that capability.

## Key constraints

- Never silently lose a task.
- Never lose per-project-member capability coverage.
- Never fall back silently when a fallback could hide a configuration error.
- Every planner behavior change must have a regression test in `tests/unit/planning/`.
