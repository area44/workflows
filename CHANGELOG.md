# @area44/workflows

## 11.0.0

### Major Changes

- 74109ba: feat(autofix): unify project discovery/planning, fix-only execution; breaking changes removed `ExecutionMode` and task `mode`, `plan(context)` no longer takes a mode, `planExecution(registry, context)`, check-mode selection removed; shared scanner/discovery/context builder with one context per logical project root

### Minor Changes

- ea83a99: feat(autofix): run native package-manager synchronization for JS, Python, and Rust

  - JavaScript: run the normal dependency install command (`npm install`,
    `pnpm install --no-frozen-lockfile`, `bun install`) whenever a valid
    `package.json` is present, independent of whether autofix tasks exist.
  - Python: preserve the existing `uv sync` / `pip install -r requirements.txt`
    workflows; no Poetry support added.
  - Rust: run Cargo's native dependency resolver (`cargo fetch`) to reconcile
    `Cargo.lock` with the manifest, from the workspace/project root. Runs once per
    workspace (not per member), and once per independent Cargo project in a
    monorepo. No longer runs `cargo update` or `cargo generate-lockfile`.

- 675fbae: feat(autofix): detect Rust environments

  Add a `rust-env` module that inspects Cargo projects without executing Cargo:

  - Detect `Cargo.toml`, `.rs` source, and Cargo workspaces (multi-crate) with Cargo glob
    semantics (`*`, `?`, `**`, `[...]`) and automatic path-dependency membership.
  - Read `rust-toolchain.toml` / `rust-toolchain` and detect `rustfmt.toml` / `.rustfmt.toml`
    / `clippy.toml`.
  - Scope source detection to the detected project/workspace root and reuse the result so the
    repository is not walked twice per run.
  - Extend `ProjectContext` with a Rust summary; TypeScript/Python detection is unchanged.

- 8824c0b: feat(autofix): correct Rust toolchain setup and JavaScript setup outputs

  - Detect Cargo projects located in subdirectories (not just `cwd`/ancestors) and honor the
    toolchain file declared there. The Rust setup step now passes `rust-src-dir` instead of a
    channel, so `rust-toolchain.toml` / `rust-toolchain` (channel, components, targets, profile)
    is respected, with a `stable` fallback when no toolchain file exists.
  - Pin `actions-rust-lang/setup-rust-toolchain` to a full commit SHA (`v1.17.0`).
  - Make JavaScript setup outputs reflect each part of the plan: `setup-javascript-runtime`
    now mirrors `runtime.shouldSetup` and `setup-javascript-package-manager` mirrors
    `packageManager.shouldSetup` (Node+pnpm reports runtime `false`, package manager `true`).
    The Pages action consumes the same contract as Autofix.
  - Remove the unused `setup-python-cache` output and the unused `ToolSetupPlan.version` field.
  - Add integration coverage for Rust setup (root/subdir/legacy toolchain, mixed projects).

- 6326216: feat(autofix): make Vite+ the true default lint/format fallback for JavaScript/TypeScript

  - Detection: Vite+ is now eligible as the default fallback for any format/lint
    capability no explicit tool (scripts, Biome, Oxfmt, Prettier, Oxlint, ESLint)
    covers, when JS/TS source lives in a `package.json` workspace — even before a
    `vp` binary exists. A plain project with source and an empty `package.json`
    now gets `vp fmt` and `vp lint --fix` instead of no tasks.
  - Provisioning: the three Vite+ availability states are no longer conflated.
    Declared in project dependencies (including `@voidzero-dev/vite-plus*`
    packages) it installs with the project; on `PATH` it runs directly; otherwise
    the pinned package is provisioned ephemerally via
    `npx --package vite-plus@<version> vp ...`. The misleading `action-setup`
    fallback (the Autofix action has no Vite+ setup step) is removed.
  - Source-only trees without `package.json` plan no Vite+ tasks: `vp` launched
    through npx cannot resolve a workspace there (`Package not found in
    workspace`). A `vp` already on `PATH` still covers them.

### Patch Changes

- 7db91e7: fix: fail closed on invalid package managers, pages without build commands, and non-semver binary reuse

  - `sanitizePackageManager` and `resolveSupportedPackageManager` now reject invalid or malformed package manager identifiers (including bad version suffixes) instead of silently falling back to npm. Explicit `packageManager` declarations with wrong types, empty strings, or invalid versions also fail closed instead of falling through to lockfile or npm.
  - Pages action fails closed when a non-JavaScript project has no `build-command` instead of silently skipping the build and reporting success.
  - `rootBinaryIsCompatibleWithMember` no longer trusts `file:` specifiers (which may produce stale copies in node_modules) or mismatched protocols; only `link:` specifiers resolving to the same path are considered compatible.
  - Raise test timeouts to 20s to avoid flaky parallel failures.

- bbe1b30: audit: autofix and pages
- 825f7a9: Refactor utility functions
- 651a733: chores: update src and docs
- 0398a51: feat(rust): implement Clippy and Rustfmt adapters, enhance CargoAdapter functionality
- bbe1b30: fix(autofix): compare workspace root and member tool ranges with semver

  - Replace the major-only version comparison with semver range intersection so
    partial overlaps (e.g. `>=8.0.0 <10.0.0` vs `^9.0.0`) and 0.x ranges
    (`^0.3.0` vs `^0.4.0`) are decided correctly.
  - Reject the folded workspace root binary when the member declares a non-overlapping
    range and require a project install instead of silently running the root version.
  - Update the `provisioningCwd` contract comment to document member-first resolution
    and the compatible-root fallback.

## 10.1.2

### Patch Changes

- d7b3940: fix(autofix): include task id and command in execution failure messages

  Executable resolution and process launch failures now surface as
  `Task "<id>" (<command>) could not be executed: <original message>`, so the
  failing task and command are identifiable while the original actionable text is
  preserved. Adds failure-path coverage for the sequential execution engine.

- 4d95075: feat(autofix): implement new planner architecture
- 7a01bbc: refactor: improve type safety and clarity in JavaScript environment handling
- 2e33e4f: refactor: reorganize permissions and enhance artifact validation in workflows
- d7b3940: feat(autofix): add per-task timeout and AbortSignal cancellation to execution

  Tasks may set an optional `timeoutMs`; the engine terminates the actual child
  process (via `child_process.spawn` + `AbortSignal`) and reports a `TaskTimeoutError`
  when it is exceeded. `run(cwd, { signal })` accepts an `AbortSignal` that terminates
  the active process, records a `TaskCancelledError`, and stops launching subsequent
  tasks and providers; dependency installation is cancellable too. If a forced kill
  cannot be delivered, a distinct `TaskTerminationError` is reported (never a false
  success). Both timeout and cancellation are opt-in and distinguishable from ordinary
  failures; existing workflows without timeout/cancellation are unchanged.

- 752bc74: fix(autofix): reduce redundant environment detection within a single run()
- 918277f: test(tests): add new test suites and fix Windows ESM path issues

## 10.1.1

### Patch Changes

- e89afc2: chores: Refactor CodeFactor methods and clean up helpers
- 20728e9: Update all non-major dependencies
- 3be633f: Refactor autofix to a provider-owned, tool-agnostic architecture: language providers own their setup and execution lifecycle, tasks are routed by `providerId` instead of tool id, the execution engine resolves executables via declarative strategies (`passthrough`/`path`/`project-binary`), and every executed command is logged once as `Executing: <command>` with quoted arguments (removing duplicate and verbose environment-summary logs). Planning failures now surface as errors instead of silently producing empty plans; lifecycle hooks run only for detected providers; executables are resolved before logging so missing package managers never emit misleading `Executing:` lines; `executeJsWorkflow` routes only `javascript`-owned tasks; the resolved `context.jsPm` is reused; and `formatCommand` produces an unambiguous display representation without mutating process arguments.

## 10.1.0

### Minor Changes

- f121338: Refactor autofix architecture with capability-aware tool adapters, default Python Ruff toolchain, execution-time binary resolution lifecycle (allowing planning before dependency installation), strict script selection in fix mode, reliable delegation parsing, and aggregated error reporting across independent tasks.

### Patch Changes

- 413042e: Update all non-major dependencies
- 3348cd6: Refactor autofix execution and environment resolution
- 2a7188c: Update dependency node to v26
- f121338: Fix autofix script delegation and classification issues (nested delegation, sequential delegation, and dry-run/write-option classification).
- f121338: Handle environment wrappers consistently in script delegation and command verification to prevent duplicate autofix task execution.
- f121338: Fix provider capability isolation in multi-language monorepos and support wrapped Vite+ command detection.
- f409155: Prioritize fix script in autofix workflow
- 5a0004c: Rename test directory from __tests/ to tests/

## 10.0.0

### Major Changes

- f94e20e: Delegate runtime and tool version resolution to official setup actions (`actions/setup-node`, `pnpm/setup`, `oven-sh/setup-bun`, `actions/setup-python`, `astral-sh/ruff-action`). Remove redundant TypeScript version parsing and intermediate version setup outputs.
- 4920323: Refactor resolved environment architecture to use ecosystem-owned models (`ResolvedJavaScriptEnvironment` and `ResolvedPythonEnvironment`) under a unified `ResolvedEnvironment` aggregate contract.

  ### Public Action Output Renames (Breaking Change)

  The public GitHub Actions outputs for `pages` and `autofix` actions have been standardized with ecosystem prefixes:

  #### JavaScript Outputs:
  - `javascript-detected` (replaces legacy `has-js-project`)
  - `javascript-runtime` (replaces generic `runtime`)
  - `javascript-runtime-version` (replaces `node-version` / `bun-version` in public outputs)
  - `javascript-package-manager` (replaces `package-manager`)
  - `javascript-package-manager-version` (replaces `package-manager-version`)
  - `javascript-toolchain` (replaces `toolchain`)

  #### Python Outputs:
  - `python-detected` (replaces legacy `has-python-source`)
  - `python-version`
  - `python-package-manager`
  - `ruff-version`

  Internal setup outputs (`node-version`, `bun-version`, `setup-node`, `setup-bun`, `setup-pnpm`, `setup-python`) remain retained internally for step orchestration in composite actions.

- 33a5510: Remove public `runtime` input from `pages` and `autofix` actions. Project runtime selection is now automatically derived from project configuration files (`package.json`, `.nvmrc`, `.node-version`, `.bun-version`, lockfiles) and established defaults. The `runtime` output remains available to report the detected runtime.

### Patch Changes

- d212a8d: docs: document repository environment resolution algorithm
- 723cca8: Improve Environment Detection and Resolution Logs
- 3af5d8c: Fix CI release workflow execution
- 39add49: refactor(resolve-env): detect JS/TS and Python independently and fix Bun version logging
- 173542d: refactor: introduce setup plan architecture and remove adapters

## 9.0.0

### Major Changes

- c399566: refactor: remove custom errors, process-utils, and sanitize modules

  - Deleted `src/errors.ts`, `src/process-utils.ts`, and `src/sanitize.ts`.
  - Removed `WorkflowError`, `WorkflowErrorCode`, `WorkflowErrorContext`, `isWorkflowError`, `isExecutableAvailable`, `sanitizeCommandString`, and `sanitizeCause` exports and utility abstractions.
  - Switched executable availability checks to `@actions/io.which()`.
  - Migrated all error reporting to standard native JavaScript `Error` classes and `@actions/core.setFailed()`.

- a625e71: Remove legacy string-based Python installCommand property and resolvePythonInstallCommands fallback interpreter in favor of canonical structured installCommands arrays.

  BREAKING CHANGE: The legacy `installCommand` string property on Python environment metadata is removed. Python package manager detection, validation, and autofix dependency execution strictly enforce structured `installCommands` argument arrays.

- f903787: Consolidate deployment functionality into a single unified `pages` action for GitHub Pages deployments with automatic Vite+ detection and build output validation.

  BREAKING CHANGE: Removed previously public deployment action entry points (`astro`, `vite-plus`) in favor of the single unified `pages` action.

### Patch Changes

- b253c28: Complete uv environment detection including uv.toml support, repository-bounded parent directory context discovery for workspace members and nested packages, and refined uv project table classification.
- 1f031cc: Consolidate internal environment resolution onto canonical APIs and remove obsolete legacy wrappers, aliases, and overloads.

  - Removed legacy functions and aliases: `parseRuntimeInput`, `detectProjectEnvironment`, `detectRuntime`, `detectPackageManager`, `detectNodeVersion`, `detectBunVersion`, `detectEnv`, `getPnpmRuntime`, and `getDefaultPackageManagerVersion`.
  - Simplified `writeOutput` signature to strictly accept `writeOutput(env: ResolvedEnvironment): void`.
  - Refactored `resolvePnpmSetupRuntime` to accept `Pick<ResolvedEnvironment, "bunVersion" | "nodeVersion">`.
  - Updated internal callers and test suites to exercise canonical environment resolution APIs directly.

- 4d08049: fix(pages): normalize build output path and validate repository metadata
- aac61f4: Refactor Environment Resolution into Language-Specific Modules
- 2886f12: fix(autofix): include tests/ and **tests**/ directories in Python source detection
- 1141d72: Fix TOML parsing and preserve Python project detection behavior.
- 854a026: Harden Autofix action workflow isolation and lockfile synchronization so JavaScript and Python workflows run independently with error aggregation.
- 8c943ba: refactor(pages): consolidate BASE and BASE_URL log output
- 20366d2: Refactor GitHub Actions CI and Testing — Simplify Workspace Isolation and Validate Published Artifacts
- 41e0cf0: test: strengthen pages and autofix action unit tests
- 70d2540: refactor: separate Autofix domain source files into src/autofix/
- abe919f: test: validate area44/workflows with temporary consumer project
- dec2993: refactor(pages): automatically resolve SITE, BASE, and BASE_URL from GitHub context

  - Automatically resolve `SITE`, `BASE`, and `BASE_URL` environment variables from GitHub repository context (`GITHUB_REPOSITORY` and `GITHUB_REPOSITORY_OWNER`).
  - Removed external user input configuration, URL validation, and normalization logic for `SITE`, `BASE`, and `BASE_URL`.
  - Hardened build output directory validation and error reporting.
  - Updated Pages action documentation and tests to reflect automatic site variable resolution.

- 86bff7e: Audit and remove unused test fixtures
- 3d81e6b: refactor: simplify environment detection logic
- ef0f6f3: refactor(environment): fix devEngines parsing and whitespace normalization
- 1a354fc: test: audit and complete python autofix integration test matrix
- e04ae46: refactor: unify action bootstrap runtime across all composite actions

  - Standardize Node.js as the common action bootstrap runtime for executing internal bundled `.mjs` entrypoints across all composite actions.
  - Remove conditional executable selection for internal action entrypoints based on `RUNTIME`.
  - Preserve distinct canonical project outputs `RUNTIME` and `PACKAGE_MANAGER` for executing project dependency installation and build scripts.
  - Hardened step outcome conditions across composite action steps in `pages/action.yml` and `autofix/action.yml`.

- c5ef03e: refactor: dynamic consumer projects and fixture consolidation
- 3f9fe3f: Refactor Autofix action to use GitHub Actions Toolkit APIs
