# Architecture

Overview of repository architecture, dependencies, and data flow for the AREA44 composite actions (Pages and Autofix).

## Execution flow

The Autofix composite action executes in this order:

```
Environment Resolver → Language Providers → Planner → Generic Execution Engine
```

Each layer has distinct responsibility and communicates through structured data (not shared side effects).

| Layer                        | Responsibility                                                                                                                                                   | Input                                                                            | Output                                                                  |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **Environment Resolver**     | Determines runtime, package manager (including version), toolchain, and provisioning setup for each ecosystem (JS/Python/Rust).                                  | Repo files (`package.json`, lockfiles, Python/Rust manifests, `toolchain` input) | `ResolvedEnvironment` + `SetupPlan` (written to GitHub Actions outputs) |
| **Language Providers**       | Detect ecosystem/source and provide capabilities (dependency, format, lint, typecheck, assist, autofix). Each provider owns a domain (javascript, python, rust). | `ProjectContext` (built from the resolved environment)                           | List of `ToolAdapter`s, `detect()` result                               |
| **Planner**                  | Creates, validates, and deduplicates `ExecutionTask`s from adapters. Handles task conflict (same `id@cwd` but different executable/args/capability ⇒ throw).     | `ProjectContext` + registry providers/adapters                                   | `PlannedExecution` (tasks, selectedTools, skippedTools)                 |
| **Generic Execution Engine** | Executes tasks sequentially, handles errors (continue-on-error), process lifecycle, timeout, cancellation.                                                       | `ExecutionTask[]`                                                                | Per-task results + aggregated errors                                    |

## Pages vs Autofix

- **Shared**: both use `src/environment-resolver.ts` (environment resolution), both use `dist/` (bundled entrypoints generated from `src/` via `npm run build`), both follow the fail-closed principle.
- **Pages**: uses only resolution → setup (Node/pnpm/bun/Vite+) → runs `build-command` → uploads the Pages artifact. No planner/execution engine.
- **Autofix**: uses resolution → language providers → planner → execution engine → runs fix/format/lint tasks for each provider.

Do not put Pages inside the Autofix planner/execution pipeline. Pages is a separate flow.

## Module boundaries

```
src/
├── environment-resolver.ts     # Environment resolution (shared by Pages and Autofix)
├── javascript-env/             # JavaScript environment resolution
├── python-env/                 # Python environment resolution
├── rust-env/                   # Rust environment resolution
├── setup-plan.ts               # Setup plan generation (pure transform)
├── autofix/
│   ├── index.ts                # Autofix entry point
│   ├── planner/                # Task generation, deduplication, conflict detection
│   ├── engine.ts               # Generic execution engine
│   ├── providers/              # Language providers (javascript, python, rust)
│   ├── adapters/               # Tool adapters
│   └── types.ts                # Shared Autofix types
└── pages/
    ├── site-variables.ts       # Pages site variables
    └── build-command.ts        # Pages build command
```

## src ↔ dist relationship

`src/` is the source of truth (authoritative). `dist/` is generated from `src/` via `npm run build` (`vp pack`) and committed to the repository. CI runs a "Verify dist consistency" step in the `ci` job (in `.github/workflows/ci.yml`) to ensure zero drift. Do not edit `dist/` directly.

## Fail-closed principle

When data or configuration is invalid (unreadable/unparseable manifest, multiple conflicting lockfiles with no explicit `packageManager`, unsupported runtime/package manager, incompatible runtime-package-manager combination), the resolver throws an error and stops. It does not silently fall back to a lockfile or the npm default.

## Critical invariants

- Environment is resolved once per `run()` invocation and threaded through all downstream layers.
- Semantic deduplication must not discard behaviorally distinct tasks (different `env`, `provisioningCwd`, `resolution`, `requiredPackage`, `timeoutMs`, etc. for the same `id@cwd` is a conflict).
- Package-manager configuration conflicts must be handled deterministically.
- Resolved environment information must reach downstream setup steps via GitHub Actions outputs.
- Pages and Autofix must maintain their subsystem boundaries.
- Behaviorally distinct execution tasks cannot be silently discarded.
