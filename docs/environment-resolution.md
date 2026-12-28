# Environment Resolution

How the actions detect a repository's runtimes, package managers, and toolchains. Implemented in:

- `src/environment-resolver.ts` — orchestration and validation
- `src/javascript-env/` — JavaScript environment resolution
- `src/python-env/` — Python environment resolution
- `src/setup-plan.ts` — setup plan generation
- `tests/` — behavioral specification

These modules and their tests are the authoritative specification for exact behavior.

## Domains

JavaScript/TypeScript, Python, and Rust resolve independently. A repo may contain any combination. When none is detected, resolution logs `No JavaScript, Python, or Rust environment detected.` and succeeds.

## Resolution Flow

`run()` in `src/environment-resolver.ts` executes sequentially:

```mermaid
flowchart TD
    A[Repo files & config] --> B1[Resolve JS domain]
    A --> B2[Resolve Python domain]
    A --> B3[Resolve Rust domain]
    B1 --> C1{Validate JS signals}
    B2 --> C2{Validate Python config}
    B3 --> C3{Validate Rust config}
    C1 -- conflict --> FAIL[core.setFailed]
    C2 -- invalid --> FAIL
    C3 -- invalid --> FAIL
    C1 -- ok --> D1[Resolved JS env]
    C2 -- ok --> D2[Resolved Python env]
    C3 -- ok --> D3[Resolved Rust env]
    D1 --> E[Aggregate env]
    D2 --> E
    D3 --> E
    E --> F{validateEnvironment}
    F -- violation --> FAIL
    F -- ok --> G[createSetupPlan]
    G --> H[core.setOutput]
```

## Rules

- **Delegated version resolution** — `actions/setup-node`, `pnpm/setup`, `oven-sh/setup-bun`, `actions/setup-python`, `astral-sh/setup-uv`, and `astral-sh/ruff-action` own version selection and installation. When `pnpm` is selected, `pnpm/setup` provisions it (and the runtime) directly, so the node/bun setup steps are skipped to avoid duplicate setup.
- **Runtime precedence** — `devEngines` declarations, then version files (`.bun-version` vs `.nvmrc`/`.node-version`), then package manager (`bun`), else Node.js. Contradictory signals (e.g. bun + node config) fail validation rather than applying a silent tie-breaker.
- **Package manager precedence** — `packageManager` field, then `devEngines.packageManager`, then lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `bun.lock`), else `npm`.
- **Pages toolchain** — `vite-plus` is currently the only toolchain recognized by the Pages action for default build-command resolution.
- **Python package manager** — `pip` by default; `uv` when a valid `uv.lock` (with valid `pyproject.toml` containing `[project]`, `[build-system]`, valid `[tool.uv.workspace]`, or recognized `[tool.uv]` `dev-dependencies` array) is detected for an identified Python project. `uv` is also selected when an object-valued `[tool.uv]` table in `pyproject.toml` is detected for an identified Python project: if `requirements.txt` exists, uv runs `uv pip install -r requirements.txt`; otherwise, uv requires a valid project configuration (`[project]`, `[build-system]`, valid `[tool.uv.workspace]`, or recognized `[tool.uv]` `dev-dependencies` array) and runs `uv sync`. `uv` is also selected when a successfully parsed `uv.toml` configuration file is detected for an identified Python project: if `requirements.txt` exists, uv runs `uv pip install -r requirements.txt`; otherwise, uv requires a valid project configuration (`[project]`, `[build-system]`, valid `[tool.uv.workspace]`, or recognized `[tool.uv]` `dev-dependencies` array) and runs `uv sync`. `uv.lock` without a valid `pyproject.toml` (with `[project]`, `[build-system]`, valid `[tool.uv.workspace]`, or recognized `[tool.uv]` `dev-dependencies` array) is an error. `uv.toml` is not a project manifest but may contribute to uv detection once a Python project has been identified.
- **Pure setup plan** — `createSetupPlan(env)` is a pure transform (no filesystem access, no side effects) derived from the resolved environment, guaranteeing plan/environment consistency.

## Conflict Handling

- Valid config → explicit runtime/package-manager/toolchain outputs.
- Undetected domain → `detected: false`, no error.
- Contradictory config or invariant violation (e.g. lockfile without required manifest) → `core.setFailed` and halt.

## Maintenance

When resolution behavior changes:

- Update `src/` and add or update tests in `tests/`.
- Keep this document's mermaid flow and rules in sync.
- Update the `README.md` / `pages/README.md` / `autofix/README.md` references if entrypoints change.

## Python Autofix Lifecycle

The Python Autofix provider (`src/autofix/providers/python.ts`) follows a specific lifecycle that separates **Python project detection** from **Python source detection**:

### Python Project Detection

- Determines whether the repository is a Python project based on dependency configuration **or Python source code**.
- Recognizes: `pyproject.toml` with `[project]` or `[build-system]`, `requirements.txt`, `setup.py`, `setup.cfg`, `[tool.uv]` configuration in `pyproject.toml` (when it defines a valid workspace or recognized `dev-dependencies` array).
- Also detects Python projects when `.py`/`.pyi` source files are present, even without dependency manifests.
- `uv.lock` is recognized as a project signal but requires a valid `pyproject.toml` with `[project]`, `[build-system]`, valid `[tool.uv.workspace]`, or recognized `[tool.uv]` `dev-dependencies` array for uv package-manager selection.
- `uv.toml` is not a project manifest, but may contribute to uv package-manager detection once a Python project has been identified.
- A project is detected even when no `.py`/`.pyi` source files exist.
- Used to decide whether to install/synchronize dependencies.

### Python Source Detection

- Determines whether Python source code exists (`.py`/`.pyi` files anywhere in the repo, including test directories).
- Used to decide whether to execute Ruff lint/format tasks.

#### Excluded Directories

Source detection skips known dependency, virtual environment, cache, and build directories to avoid false positives from vendored or generated code. The default excluded directories are:

```
.git
.venv, venv, env, .env, virtualenv, .virtualenv, conda-env, .conda
node_modules
site-packages
__pycache__
.tox, .nox
.pytest_cache, .mypy_cache, .ruff_cache
dist, build, *.egg-info
.next, .astro, out
vendor, .yarn
```

This ensures that `.py` files in virtual environments, `node_modules`, build outputs, and cache directories do not trigger Ruff execution.

### Execution Order

The GitHub Actions workflow executes in this order:

1. **Environment setup** — GitHub Actions provisions Python runtime and package manager (`actions/setup-python` or `astral-sh/setup-uv`).
2. **Ruff setup** — `astral-sh/ruff-action` provisions Ruff executable.
3. **Run autofix** — The autofix runner executes the Python provider lifecycle:
   - **Dependency installation** — Runs the install commands selected during environment resolution for detected Python projects with a supported dependency configuration. Standalone projects (source-only with no dependency configuration) skip installation entirely.
     - For uv projects with `uv.lock`, runs `uv sync`.
     - For uv projects without `uv.lock`, runs `uv pip install -r requirements.txt` when `requirements.txt` is present; otherwise, runs `uv sync` when a valid project or workspace configuration (`pyproject.toml` with `[project]`, `[build-system]`, valid `[tool.uv.workspace]`, or recognized `[tool.uv]` `dev-dependencies` array) is available.
     - For pip projects, installs dependencies from detected configuration (`requirements.txt`, `pyproject.toml` `[project]`, `setup.py`, `setup.cfg`). Pip does not generate or update lockfiles.
     - For uv projects: `uv sync` is used without `--locked`, `--frozen`, or `--upgrade`. This allows uv to update `uv.lock` when synchronization requires it.
   - **Ruff lint autofix** — Runs `ruff check --fix .` **only when Python source files are detected**.
   - **Ruff formatting** — Runs `ruff format .` **only when Python source files are detected**, after lint autofix.

Note: Dependency installation occurs inside the Python provider during the "Run autofix" step, not during the GitHub Actions setup steps. This ensures installation happens after the runtime and package manager are provisioned, and before Ruff executes.

### Key Behaviors

- Dependency installation is **independent of Ruff execution**. A Python project with `uv.lock` but no `.py` files will still run `uv sync`.
- If dependency installation fails, Ruff does **not** execute. The action fails with the dependency installation error.
- JavaScript-only repositories never trigger Python setup or dependency installation.
- The `python-detected` output from environment resolution indicates a Python **project or Python source code** was detected. The `python-source-detected` output indicates specifically whether Python source files (`.py`/`.pyi`) were found.

### uv Lockfile Behavior

- For uv projects without `uv.lock`, `uv pip install -r requirements.txt` is used whenever a `requirements.txt` file is present. Otherwise, `uv sync` is used when a valid project or workspace configuration (`pyproject.toml` with `[project]`, `[build-system]`, valid `[tool.uv.workspace]`, or recognized `[tool.uv]` `dev-dependencies` array) is available.
- `uv sync` automatically updates `uv.lock` when the lockfile is missing or outdated relative to `pyproject.toml`.
- No separate `uv lock` command is run.
- No `--locked`, `--frozen`, or `--upgrade` flags are used by default.

### pip Behavior

- Installs from detected configuration files.
- Does not generate or update lockfiles.
- Standalone projects (no dependency configuration) skip installation entirely.

### Rust / Cargo Autofix Lifecycle

The Rust Autofix provider (`src/autofix/providers/rust.ts`) synchronizes dependencies using Cargo's native resolver.

#### Cargo Project Detection

- Determines whether the repository is a Rust/Cargo project based on the presence of a `Cargo.toml` (or workspace membership).
- Detects nested Cargo projects and Cargo workspaces; for a workspace, synchronization runs once from the workspace root rather than once per member.
- `Cargo.lock` is recognized but is not required for detection.

#### Dependency Synchronization

- Runs `cargo fetch` from the workspace/project root (`workspaceRootDir ?? cargoTomlDir ?? cwd`) to let Cargo's native resolver reconcile an existing `Cargo.lock` with the manifest.
- Only projects that already use a `Cargo.lock` are synchronized. Autofix does not auto-create a missing lockfile (respecting projects, e.g. library crates, that intentionally do not commit one).
- Existing locked versions that still satisfy the constraints are preserved; no proactive dependency upgrade is performed.
- Does not run `cargo update`, `cargo update -p <package>`, or `cargo generate-lockfile`.
- Does not pass `--locked`, `--frozen`, or `--offline` by default, so Cargo can update the lockfile and access registry information as needed.
- Does not manually modify `Cargo.lock` and does not delete it as an automatic recovery mechanism.

#### Key Behaviors

- Dependency synchronization is independent of Rust source formatting or linting (no rustfmt/clippy tasks are required).
- Runs after the JavaScript and Python providers (execution order: JavaScript → Python → Rust).
- Fails fast when `RUST_SETUP_OUTCOME=failure` (Rust toolchain setup failed).
- Dependency resolution failures (invalid `Cargo.toml`, version conflicts, missing dependencies, registry/network failure, unsupported toolchain) are surfaced as Autofix failures.
- JavaScript- or Python-only repositories never trigger Rust setup or Cargo synchronization.

## Autofix Detection Context

The Autofix action (`src/autofix/index.ts`) resolves the project environment once per
`run()` invocation and threads the resolved context through every downstream layer, so
environment inspection does not repeat within a single action execution:

1. **`buildProjectContexts(cwd)`** — inspects the JavaScript project (`inspectJsProjectEnvironment`),
   detects Python source (`hasPythonSource`), resolves the Python project context once
   (`findPythonProjectContext`), detects Rust/Cargo projects (`hasRustProject`), and derives
   the Python and Rust project flags (`hasPythonProject`, `hasRustProject`), passed the
   precomputed context so it does not re-walk or re-inspect.
2. **Planner** (`src/autofix/planner/index.ts`) — builds `effectiveContext` from the supplied
   context, carrying `python.hasSource`, `python.hasProject`, and `rust.hasProject` forward.
   Provider and adapter `detect()` calls read these precomputed flags instead of re-probing
   the filesystem.
3. **Providers** — `JavaScriptLanguageProvider.detect`, `PythonLanguageProvider.detect`, and
   `RustLanguageProvider.detect` read `context.javascript.env.hasPackageJson` /
   `context.python.hasProject` / `context.rust.hasProject`; `runPythonProvider` passes the
   precomputed `ctx`/`hasSource`/`isProject` to `detectPythonPackageManager`, so
   `findPythonProjectContext` is not invoked a second time.
4. **Vite+ state** (`src/autofix/adapters/javascript/tools.ts`, `src/autofix/planner/index.ts`) —
   Vite+ detection state (`resolveVitePlusState`, which includes the `vp` binary resolution) is
   resolved once per plan execution in `Planner.plan()` and stored on
   `effectiveContext.javascript.vitePlusState`. `VitePlusAdapter.detect()` and `plan()` read it
   from the context instead of re-resolving when it is present. When a caller invokes an adapter
   method directly on a context that lacks `vitePlusState`, each method independently falls back
   to its own `resolveVitePlusState(context)` call (detect() and plan() do not share state with
   each other); there is no mutable cache kept on the singleton adapter instance, so stale state
   never leaks across `run()` calls. Within the normal `run()` flow the Planner always pre-resolves
   Vite+ state once, so detect() and plan() share a single resolved state.
5. **JavaScript package manager** (`src/autofix/providers/javascript.ts`) — `runJsProvider`
   preserves `context.javascript.packageManager` (spreading `{ ...context.javascript, env: jsEnv }`)
   instead of replacing `javascript` with only `env`, so `installAndExecuteJsTasks` →
   `resolveJsPm` returns early and `resolveJsPackageManager` is not called a second time.

### Lifetime and invalidation

The resolved context is a short-lived, per-`run()` value. It is constructed from the
filesystem at the start of `run()` and discarded when `run()` returns. No global, module-level,
or adapter-instance cache is used, so there is no invalidation concern: a fresh inspection is
performed on every `run()` call, and detection results always reflect the current on-disk project
state. Vite+ state and package-manager resolution are therefore scoped to a single `run()` via
the context they are stored on, not via a long-lived adapter or module field.

### Vite+ Default Fallback and Provisioning

Explicit tools keep priority per capability (Biome, Oxfmt, Prettier, Oxlint, ESLint, in that
order); the planner skips only the capabilities an earlier tool already covers. Vite+ is the
default fallback for any uncovered format/lint capability: `vitePlusDetect`
(`src/autofix/adapters/javascript/tools.ts`) marks it eligible for JavaScript/TypeScript source
inside a package workspace (`hasSource && hasPackageJson`) even when no `vp` binary exists yet.
Execution (`src/autofix/tool-provisioning.ts`) then distinguishes the three availability states
instead of treating them as equivalent:

- **Declared in the project** (`vite-plus` or a `@voidzero-dev/vite-plus*` dependency): the binary
  is expected from `node_modules/.bin` after the normal project dependency install.
- **On `PATH`**: resolved directly (project binary first, then `PATH`).
- **Neither**: the pinned package is provisioned ephemerally as
  `npx --yes --package vite-plus@<version> vp <args>` (the `--package` form is required because the
  package ships `vp`/`vpr`/`vpx` binaries and none is named `vite-plus`). The Autofix action has no
  Vite+ setup step, so no task may claim an `action-setup` source for Vite+.

A `package.json` workspace is required for the fallback: `vp` launched through npx fails workspace
resolution (`Package not found in workspace`) in a tree without one, so source-only trees without
`package.json` plan no Vite+ tasks (a `vp` already on `PATH` still covers them).

### Results

Within a single `run()`, each of the following is performed at most once:

- `hasPythonSource(cwd)` (directory walk)
- `hasPythonProject(cwd)` (manifest discovery)
- `findPythonProjectContext(cwd)` (project-context inspection)
- `inspectJsProjectEnvironment(cwd)` (JavaScript project inspection)
- `resolveVitePlusState(context)` / `resolveProjectBinary(context.cwd, "vp")` (Vite+ detection)
- `resolveJsPackageManager(...)` (JavaScript package manager resolution)

Package manager resolution runs once on the success path (in `buildProjectContexts()`). If
`resolveJsPm()` throws there, the error is swallowed, `packageManager` is left `undefined`, and
the JavaScript provider may attempt resolution again during execution to surface a proper error.
The "at most once" claim therefore covers the normal success path; a failed initial resolution
can trigger one retry at execution time.

This was verified by manually instrumenting the code paths: before the fix, Vite+ state was
resolved multiple times per `run()` (once in detect, again in plan, again at execution), and the
JavaScript package manager was resolved twice per `run()` (once in buildProjectContexts, again in
installAndExecuteJsTasks). After the fix, each runs exactly once per `run()` on the success path.
