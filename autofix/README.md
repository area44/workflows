# autofix

Format and fix JavaScript/TypeScript, Python, and Rust code. Reference: `area44/workflows/autofix@main`.

## Behavior

1. **Resolve** — detects JavaScript, Python, and Rust domains independently (a repo may have one, several, or none). Emits `No JavaScript, Python, or Rust environment detected.` and succeeds when none is present.
2. **Provision** — sets up uv/Python/ruff for Python and node/bun/pnpm for JavaScript via official setup actions, based on what was detected.
3. **Execute** — plans and executes fix tasks per detected language, aggregates diagnostics, and fails the step if any task fails. Commands that run are logged as `Executing: <command>` with quoted arguments.

### JavaScript / TypeScript

- Installs project dependencies only when a planned task requires them (a tool that is
  declared in the project but not yet installed) and a valid `package.json` exists.
  Projects with no planned tasks, or whose tools resolve from `PATH`, npx, or a project
  binary, do not run an install. An invalid `package.json` fails closed without installing.
- Selects write-capable scripts from `package.json`: `fix` (or `check:fix`), `lint:fix`/`lint:write`, `format:fix`/`format:write`/`format`/`fmt`. Plain `lint`/`check`/`test` are never run as autofix tasks.
- Falls back per capability to tool-native autofix (Biome, Oxfmt, Prettier, Oxlint, ESLint, Vite+)
  when no suitable scripts exist. Format and lint are covered independently: e.g. Prettier +
  ESLint formats with Prettier and lints with ESLint, while a project with only Prettier
  configured gets Vite+ lint.
- Vite+ is the default fallback for any format/lint capability no explicit tool covers, as long
  as the project has a `package.json` workspace. Provisioning distinguishes three states: declared
  in project dependencies (installed with the project), already on `PATH`, or neither — in which
  case the pinned package runs ephemerally via `npx --package vite-plus@<version> vp ...`. There is
  no Vite+ setup step in this action. A source-only tree without `package.json` gets no npx
  fallback (npx cannot resolve a workspace without one), but an existing `vp` on `PATH` still
  covers it.

### Rust / Cargo

- Runs Cargo's native dependency resolver (`cargo fetch`) to reconcile
  `Cargo.lock` with the manifest for detected Rust/Cargo projects. Runs once
  per workspace (from the workspace root) or once per standalone project.
  Does not run `cargo update` or `cargo generate-lockfile`; Cargo's resolver
  preserves existing locked versions that still satisfy the constraints.

### Python

- Installs dependencies via `uv sync` or `uv pip install -r requirements.txt` / `pip install` as detected.
- Runs `ruff check --fix .` then `ruff format .` whenever `.py`/`.pyi` files are present.

### Architecture

The runner (`src/autofix/`) is layered: a registry of language providers (`javascript`, `python`, `rust`), a planner (`planExecution`) that detects tools and dedupes tasks, providers that own setup/install/execution, and an execution engine that resolves executables declaratively (`passthrough`/`path`/`project-binary`) and logs each run. Add a new language by registering a `LanguageProvider` with adapters in `src/autofix/registry.ts` — the orchestrator and engine need no changes.

## Inputs

None.

## Outputs

| Name                         | Description                                                 |
| ---------------------------- | ----------------------------------------------------------- |
| `javascript-detected`        | Whether a JavaScript/TypeScript project was detected        |
| `javascript-runtime`         | The resolved runtime (`node` or `bun`)                      |
| `javascript-package-manager` | The package manager used (`npm`, `pnpm`, or `bun`)          |
| `python-detected`            | Whether a Python project or Python source code was detected |
| `python-package-manager`     | The Python package manager detected (`uv` or `pip`)         |
| `rust-detected`              | Whether a Rust/Cargo project was detected                   |

The canonical output contract is [action.yml](./action.yml); this table is a convenience summary.

## Usage

```yaml
name: autofix.ci

on:
  push:
    branches: ["main"]
  pull_request:

permissions:
  contents: read

jobs:
  autofix:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: area44/workflows/autofix@main
```

When the workflow is named `autofix.ci`, the action also runs `autofix-ci/action` to commit fixes. Environment resolution details: [../docs/autofix/environment-resolution.md](../docs/autofix/environment-resolution.md). Security boundaries: [../docs/security.md](../docs/security.md).
