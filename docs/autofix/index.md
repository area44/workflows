# Autofix

Format and fix JavaScript/TypeScript, Python, and Rust code. Reference: `area44/workflows/autofix@main`.

## Complete lifecycle

1. **Resolve** — `src/environment-resolver.ts` detects JavaScript, Python, and Rust domains independently. Emits `No JavaScript, Python, or Rust environment detected.` and succeeds when none is present.
2. **Provision** — sets up uv/Python/ruff for Python and node/bun/pnpm for JavaScript via official setup actions, based on what was detected.
3. **Plan** — `src/autofix/planner/index.ts` generates, validates, and deduplicates `ExecutionTask`s from language providers.
4. **Execute** — `src/autofix/engine.ts` executes tasks sequentially with continue-on-error, aggregating diagnostics and failing the step if any task fails.

## Entry points

- `autofix/action.yml` — public composite action definition (inputs, outputs, steps)
- `src/autofix/index.ts` — Autofix action entry point

## Outputs

| Output                       | Description                                                 |
| ---------------------------- | ----------------------------------------------------------- |
| `javascript-detected`        | Whether a JavaScript/TypeScript project was detected        |
| `javascript-runtime`         | The JavaScript runtime used (node or bun)                   |
| `javascript-package-manager` | The JavaScript package manager used (npm, pnpm, or bun)     |
| `python-detected`            | Whether a Python project or Python source code was detected |
| `python-package-manager`     | The Python package manager detected (uv or pip)             |
| `rust-detected`              | Whether a Rust/Cargo project was detected                   |

## Detailed documents

| Document                                                | Purpose                                                                                                                                              |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`environment-resolver.md`](../environment-resolver.md) | Environment resolution (shared by Autofix and Pages): project discovery, package-manager detection, lockfile handling, version resolution, conflicts |
| [`language-providers.md`](language-providers.md)        | Provider responsibilities, supported languages and capabilities, discovery, workspace handling, provider selection                                   |
| [`planner.md`](planner.md)                              | Task generation, normalization, semantic identity, deduplication, conflict handling, ownership and attribution                                       |
| [`execution-engine.md`](execution-engine.md)            | Task lifecycle, execution, working directory, environment, timeouts, failure propagation, results                                                    |

## Behavior

1. **Resolve** — detects JavaScript, Python, and Rust domains independently (a repo may have one, several, or none). Emits `No JavaScript, Python, or Rust environment detected.` and succeeds when none is present.
2. **Provision** — sets up uv/Python/ruff for Python and node/bun/pnpm for JavaScript via official setup actions, based on what was detected.
3. **Execute** — plans and executes fix tasks per detected language, aggregates diagnostics, and fails the step if any task fails. Commands that run are logged as `Executing: <command>` with quoted arguments.

## JavaScript / TypeScript

- Installs project dependencies only when a planned task requires them and a valid `package.json` exists. Projects with no planned tasks, or whose tools resolve from `PATH`, npx, or a project binary, do not run an install. An invalid `package.json` fails closed without installing.
- Selects write-capable scripts from `package.json` (`fix`, `format`, `lint`, `fmt`, `check`) in priority order. `check` scripts are never selected.
- Vite+ is the default fallback for format/lint when no explicit toolchain is detected and the project has a `package.json` workspace.

## Python

- Detects Python projects based on dependency configuration (`pyproject.toml`, `requirements.txt`, `setup.py`, `setup.cfg`, `[tool.uv]`) or Python source code (`.py`/`.pyi` files).
- Selects `uv` when a valid `uv.lock` with valid `pyproject.toml` is detected; otherwise `pip`.
- Runs `uv sync` or `uv pip install -r requirements.txt` for dependency installation.
- Runs `ruff check --fix .` and `ruff format .` only when Python source files are detected.

## Rust

- Detects Rust/Cargo projects based on `Cargo.toml` presence.
- Runs `cargo fetch` from the workspace/project root to reconcile `Cargo.lock` with the manifest.
- Does not auto-create missing lockfiles, does not run `cargo update`, does not pass `--locked`/`--frozen`/`--offline` by default.

## Links

- [`docs/architecture.md`](../architecture.md) — overall architecture and component responsibilities
- [`docs/testing.md`](../testing.md) — testing strategy and regression requirements
- [`docs/security.md`](../security.md) — security model and fail-closed principles
- [`docs/errors.md`](../errors.md) — error handling principles
