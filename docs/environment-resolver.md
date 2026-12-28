# Environment Resolver

The environment resolver is shared by both Pages and Autofix. It is implemented in `src/environment-resolver.ts` and determines runtime, package manager (including version), toolchain, and provisioning setup for each ecosystem (JS/Python/Rust).

## Shared contract

The shared contract (runtime precedence, package manager precedence, fail-closed rules, version preservation, lockfile handling) is documented here. Subsystem-specific aspects are covered in the respective subsystem documents (`docs/autofix/index.md`, `docs/pages/index.md`).

## Project discovery

Both Pages and Autofix use the shared environment resolver. The Autofix action (`src/autofix/index.ts`) resolves the project environment once per `run()` invocation and threads the resolved context through every downstream layer, so environment inspection does not repeat within a single action execution:

1. **`buildProjectContexts(cwd)`** — inspects the JavaScript project (`inspectJsProjectEnvironment`), detects Python source (`hasPythonSource`), resolves the Python project context once (`findPythonProjectContext`), detects Rust/Cargo projects (`hasRustProject`), and derives the Python and Rust project flags (`hasPythonProject`, `hasRustProject`), passing the precomputed context so it does not re-walk or re-inspect.
2. **Planner** (`src/autofix/planner/index.ts`) — builds `effectiveContext` from the supplied context, carrying `python.hasSource`, `python.hasProject`, and `rust.hasProject` forward. Provider and adapter `detect()` calls read these precomputed flags instead of re-probing the filesystem.
3. **Providers** — `JavaScriptLanguageProvider.detect`, `PythonLanguageProvider.detect`, and `RustLanguageProvider.detect` read `context.javascript.env.hasPackageJson` / `context.python.hasProject` / `context.rust.hasProject`.
4. **Vite+ state** — Vite+ detection state (`resolveVitePlusState`, which includes `vp` binary resolution) is resolved once per plan execution in `Planner.plan()` and stored on `effectiveContext.javascript.vitePlusState`. `VitePlusAdapter.detect()` and `plan()` read it from the context instead of re-resolving when it is present.
5. **JavaScript package manager** — `runJsProvider` preserves `context.javascript.packageManager` (spreading `{ ...context.javascript, env: jsEnv }`) instead of replacing `javascript` with only `env`, so `installAndExecuteJsTasks` → `resolveJsPm` returns early and `resolveJsPackageManager` is not called a second time.

## Lifetime and invalidation

The resolved context is a short-lived, per-`run()` value. It is constructed from the filesystem at the start of `run()` and discarded when `run()` returns. No global, module-level, or adapter-instance cache is used, so there is no invalidation concern: a fresh inspection is performed on every `run()` call, and detection results always reflect the current on-disk project state.

## Package-manager detection

JavaScript package manager precedence:

1. `packageManager` field in `package.json` (e.g. `pnpm@9.1.0`)
2. `devEngines.packageManager` in `package.json`
3. Lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `bun.lock`)
4. Default: `npm`

When multiple lockfiles exist and there is no explicit `packageManager` / `devEngines.packageManager` declaration, resolution throws instead of auto-selecting by priority.

## Version resolution

When `packageManager` or `devEngines.packageManager` has the form `name@version` (e.g. `pnpm@9.1.0`), the version is preserved throughout resolution and setup, and exposed through the internal output `setup-javascript-package-manager-version`.

This output is consumed by `pages/action.yml` and `autofix/action.yml` to pin the package manager version in setup steps:

- **pnpm**: via `pnpm/setup` `version` input.
- **bun**: via `oven-sh/setup-bun` `bun-version` input.
- **npm**: `actions/setup-node` does not support pinning npm version via its `version` input (which controls Node.js version, not npm). npm version pinning is not supported by the current setup implementation. The `setup-javascript-package-manager-version` output is still emitted for npm but is not consumed by a setup action.

## Conflicts

- Valid config → explicit runtime/package-manager/toolchain outputs.
- Undetected domain → `detected: false`, no error.
- Contradictory config or invariant violation → `core.setFailed` and halt.

## Links

- [`docs/architecture.md`](architecture.md) — overall architecture and component responsibilities
- [`docs/autofix/planner.md`](autofix/planner.md) — task generation and deduplication
- [`docs/testing.md`](testing.md) — testing strategy and regression requirements
