# Language Providers

Language detection rules, capabilities, and the provider contract for the Autofix composite action.

## Provider contract

Each provider implements the `LanguageProvider` interface:

- `id`: unique domain code (`javascript`, `python`, `rust`).
- `name`: display name.
- `executionOrder`: execution order (ascending, defaults to 0), intentionally decoupled from registration order (registration order drives plan/task order).
- `detect(context)`: returns `boolean` — whether this provider handles the project.
- `getAdapters(context)`: returns a list of `ToolAdapter`s (in priority order).
- `run?(context, tasks, engine)`: optional, provider-owned setup and execution lifecycle (the JavaScript provider implements it to install dependencies then run tasks).

## Detection and capability provision

Providers detect projects via precomputed flags in `ProjectContext` (they do not re-probe the filesystem repeatedly):

- JavaScript: `context.javascript.env.hasPackageJson` / `hasSource`.
- Python: `context.python.hasProject` / `hasSource`.
- Rust: `context.rust.hasProject` / `hasSource`.

Each capability is one of: `lint`, `format`, `typecheck`, `assist`, `autofix`, `dependency`.

Capability status (`LanguageCapabilities`) is computed independently per operation:

- `dependency`: maintain dependencies.
- `format`: format code.
- `lint`: lint code.

A complete project does **not** imply every capability is enabled; a source-only directory does **not** imply every capability is disabled. Gating is based on real evidence from adapters.

## Providers and adapters in the planner

The planner iterates providers in registration order. Each detected provider calls `getAdapters()`; each detected and eligible adapter is passed to `processCandidateTools`. Adapters that are detected but not eligible (e.g. missing executable) are recorded in `skippedTools` and **do not** claim capability coverage — coverage derives only from actually-emitted tasks.

Vite+ is the default fallback for JavaScript/TypeScript format/lint when no explicit toolchain is detected and the project has a `package.json` workspace (so npx workspace resolution does not fail).

See `docs/autofix-planner.md` for details.
