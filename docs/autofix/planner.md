# Autofix Planner

Task identity, deduplication, planning, and conflict resolution in `src/autofix/planner/index.ts`.

## Task identity

A task is identified by the pair `id@cwd`. The planner removes a duplicate task **only** when the tasks are truly semantically identical — every field that affects execution behavior must match:

- `id`, `cwd` — task identity pair
- `toolId` — owning tool
- `toolName` — owning tool display name (used by the execution engine in "executable not found" diagnostics)
- `providerId` — owning provider (used by the orchestrator to route tasks to the correct provider)
- `executable`, `args`, `capability`, `capabilities` — what runs and what it provides
- `env` — environment variables passed to the process (serialized deterministically with sorted keys)
- `provisioningCwd` — directory used to resolve the executable
- `resolution` — executable resolution strategy
- `requiredPackage` — package that must be installed for the task
- `timeoutMs` — per-task timeout
- `formatFailure` — compared by reference identity (`===`); a different callback reference is a conflict

Fields intentionally excluded:

- `description` — human-readable only, does not affect execution.

Any difference in the included fields for the same `id@cwd` is a genuine **conflict**, and the planner throws (fail-closed) — it never silently drops a task.

### `providerId`

`providerId` is assigned by the planner during task creation (in `scope-resolver.ts`) and identifies which language provider owns the task. The orchestrator uses `providerId` to group tasks and route them to the correct provider for execution. Two tasks with the same `id@cwd` but different `providerId` are a **conflict**: the planner throws and fails closed rather than keeping both as independent tasks.

### `toolName`

`toolName` is the display name recorded on the task and is used by the execution engine when an executable cannot be found (`task.toolName || task.toolId`). It is part of the semantic key so two tasks with the same `id@cwd` and executable but different tool names fail closed instead of silently dropping the second task and losing its diagnostic name.

### `formatFailure`

`formatFailure` is a function callback that the execution engine calls to produce diagnostic messages when a task fails. Because function identity cannot be serialized, it is compared by reference (`===`). Two tasks with different `formatFailure` references are a genuine conflict, not duplicates, because they may produce different error diagnostics.

## Deduplication

`deduplicateTasks()` keeps the first occurrence of each semantically identical task and drops exact duplicates. If a conflict is detected, it throws an `Error` describing both semantics. This ensures:

- No task or per-project-member capability coverage is silently lost.
- No semantically duplicate tasks are created.
- Resolution results are always deterministic.

## Planning process

1. Build `effectiveContext` from `ProjectContext` (compute javascript/python/rust capabilities if not already present).
2. Iterate providers in registration order; each detected provider calls `getAdapters()`.
3. Each detected and eligible adapter calls `adapter.plan(context)` — the planner sets `providerId` on each emitted task.
4. Filter tasks by enabled capability (`filterTasksByCapability`).
5. Vite+ fallback runs for workspace root and members independently, tracked per scope.
6. Deduplicate tasks (throwing on conflict, including `providerId` and `formatFailure` differences).
7. Emit `PlannedExecution` (tasks, selectedTools, skippedTools, summary).

## Provider interaction

The planner does not just receive tasks — it actively interacts with providers:

- The planner calls `provider.detect(context)` to determine if a provider applies.
- The planner calls `provider.getAdapters(context)` to discover tool adapters.
- Each adapter's `plan(context)` returns `ExecutionTask[]` with `providerId` set to the owning provider's id.
- After planning, the orchestrator groups tasks by `providerId` and routes each group to the corresponding provider.
- Providers may implement `run(context, tasks, engine)` for provider-owned lifecycle (provisioning, setup-outcome gating, execution). Providers without `run()` delegate to the generic execution engine.

## Capability coverage

Coverage comes from **tasks actually emitted**, not from adapter-declared capabilities. An adapter that declares a capability but emits no task claims no coverage, so another adapter in the same scope can still provide that capability.

## Key constraints

- Never silently lose a task.
- Never lose per-project-member capability coverage.
- Never fall back silently when a fallback could hide a configuration error.
- Every planner behavior change must have a regression test in `tests/unit/planning/`.
