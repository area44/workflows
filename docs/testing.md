# Testing

Single source of truth for testing strategy in the `area44/workflows` repository.

## Testing philosophy

Tests are organized into five layers around verified public behavioral contracts. Source code and actual workflow behavior are authoritative — tests verify behavior, not implementation details.

Every documented public behavior change must have test coverage. Do not restore removed legacy tests. Do not restore `security-audit`. Preserve the existing Security Tests workflow. Avoid unnecessary cross-platform E2E matrices — Autofix and Pages primarily run on Linux.

## Test architecture

| Layer           | Directory            | What it verifies                                                                                                 | Runs against                |
| --------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------- |
| **Contract**    | `tests/contract/`    | Public API declared in `action.yml` files (inputs, outputs, environment detection, error behavior)               | Committed `dist/` artifacts |
| **Unit**        | `tests/unit/`        | Individual modules (environment resolvers, classification, planning, execution, providers, pages)                | `src/` directly             |
| **Integration** | `tests/integration/` | Generated consumer projects per language domain plus module integration wiring                                   | Generated consumer projects |
| **E2E**         | `tests/e2e/`         | Real composite actions invoked via `dist/` bundled entrypoints                                                   | Committed `dist/` artifacts |
| **Security**    | `tests/security/`    | Malformed manifests, unsafe commands, path traversal, lockfile integrity, unverified scripts, provider isolation | `src/` modules              |

## Test layers in detail

### Contract tests

**What it verifies:** Public API contracts declared in `action.yml` files — inputs, outputs, environment detection, error behavior. Validates that the published action interface matches the implementation.

**What it must not verify:** Internal module behavior, implementation details, or non-public outputs.

**Boundaries:** Runs against committed `dist/` artifacts. After `src/` changes, `npm run build` must run before contract tests pass.

**Dependencies:** `@actions/core` (mocked), consumer project fixtures.

**Risks covered:** Public API drift, output renames, input validation, environment detection failures.

### Unit tests

**What it verifies:** Individual modules in isolation — environment resolvers, script classification, setup planning, execution engine, language providers, Pages build command.

**What it must not verify:** Cross-module integration, end-to-end action behavior, or public API contracts.

**Boundaries:** Runs directly against `src/` (no dist build required). Uses `vite-plus/test` for vitest imports.

**Dependencies:** `@actions/core` (mocked), fs/os/path (mocked where needed).

**Risks covered:** Logic defects in individual modules, edge cases in resolution/planning/execution.

### Integration tests

**What it verifies:** Generated consumer projects per language domain (JavaScript, Python, Rust, mixed) plus module integration wiring.

**What it must not verify:** Real composite action invocation via `dist/` (that's E2E).

**Boundaries:** Uses the scenario factory (`tests/support/scenario.ts`) wrapping `tests/support/consumer-project.ts`. Consumer projects are generated dynamically — no static fixture directories.

**Dependencies:** Scenario factory, consumer project templates.

**Risks covered:** Cross-module behavior in realistic project structures, language-specific resolution edge cases.

### E2E tests

**What it verifies:** Real composite actions (`pages`, `autofix`) invoked via `dist/` bundled entrypoints against generated consumer projects.

**What it must not verify:** Internal module behavior (that's unit/contract).

**Boundaries:** Runs against `dist/` artifacts. Requires `npm run build` before execution.

**Dependencies:** `dist/` bundles, consumer project fixtures, GitHub Actions runtime simulation.

**Risks covered:** Action-level integration, output emission, setup step consumption, artifact upload.

### Security tests

**What it verifies:** Malformed manifests, unsafe commands, path traversal, lockfile integrity, unverified scripts, provider isolation.

**What it must not verify:** General business logic or feature behavior.

**Boundaries:** Runs directly against `src/` modules.

**Dependencies:** fs/os/path for temporary directory fixtures.

**Risks covered:** Fail-closed behavior on invalid manifests, lockfile conflict detection, command injection prevention, path traversal prevention.

## Scenario factories

Consumer projects are generated dynamically — there are no static fixture directories.

- `tests/support/consumer-project.ts` — single source of truth for templates, manifests, lockfiles, CLI parsing, directory checks, and overwrite protection.
- `tests/support/scenario.ts` — shared scenario factory wrapper around `consumer-project.ts`. Used by the integration and E2E layers for consumer project fixtures; unit, contract, and security tests may create isolated temporary directories or fixtures directly when a consumer project is not needed.

Factory dimensions (options): `action` (`pages`/`autofix`), `runtime` (`node`/`bun`), `pm`/`packageManager` (`npm`/`pnpm`/`bun`/version string), `toolchain` (`vite-plus`/`none`), `type` (`basic`, `minimal`, `vite`, `vite-plus`, `consumer-integration`, `python-uv`, `python-pip`, `python-conflicting`, `python-none`, `mixed`, `mixed-bun`), `hasPythonSource`, `pythonPm`, `pythonVersion`, `ruffVersion`, `markerContent`. Generation refuses to run without an explicit target; `--allow-non-empty` permits a non-empty dir without collisions, `--overwrite` permits overwriting colliding files.

## Regression requirements

Every documented public behavior change must have test coverage:

| Change type                       | Required test location                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------- |
| Environment resolver change       | `tests/unit/environment-resolvers/` + `tests/security/manifests/` (if manifest-related)   |
| Planner change                    | `tests/unit/planning/`                                                                    |
| Public API / action.yml change    | `tests/contract/inputs-outputs/`                                                          |
| Lockfile/manifest handling change | `tests/security/`                                                                         |
| Pages build command change        | `tests/unit/pages/` + `tests/contract/inputs-outputs/pages-action.contract.test.ts`       |
| Autofix execution change          | `tests/unit/execution/` + `tests/contract/inputs-outputs/autofix-action.contract.test.ts` |

Do not restore tests that were deliberately removed.

## Test commands

```bash
npm run test:contract          # contract layer (inputs/outputs against dist/)
npm run test:unit              # unit layer (modules against src/)
npm run test:integration       # integration layer (consumer projects via scenario factory)
npm run test:e2e               # E2E layer (real composite actions via dist/)
npm run test:security          # security layer (fail-closed, unsafe inputs, traversal, lockfiles)
npm run test:all               # all five test layers (contract + unit + integration + e2e + security)
npm run verify                 # lint + format check + all test layers
npm test                       # full Vitest suite (vp test)
```

Test runner: `node node_modules/vite-plus/bin/vp test <paths>` (PowerShell on this host blocks `npm` scripts and `&&`/`||` shell operators).

## Test isolation and determinism

- Tests that touch the filesystem, current working directory, or process environment must create their own isolated temporary directory and restore `process.cwd()` and `process.env` in `afterEach`. Pure logic tests that do not touch these resources need no such setup.
- `createSetupPlan` is a pure function — no filesystem access, no side effects, deterministic output for identical input.
- Environment resolution is resolved once per `run()` invocation; no global/module-level/adapter-instance cache is used.
- Vite+ state and package-manager resolution are scoped to a single `run()` via the context they are stored on.

## How to test new language providers

1. Add unit tests in `tests/unit/providers/<language>/` covering detection, capability provision, and adapter planning.
2. Add integration tests in `tests/integration/` for consumer projects using the new language.
3. Update `docs/autofix/language-providers.md` if the provider contract changes.
4. Do not add Cartesian-product test matrices — test representative cases per capability.

## How to test Autofix and Pages changes

- Autofix: test through `tests/unit/planning/`, `tests/unit/execution/`, `tests/contract/inputs-outputs/autofix-action.contract.test.ts`, and `tests/e2e/autofix/`.
- Pages: test through `tests/unit/pages/`, `tests/contract/inputs-outputs/pages-action.contract.test.ts`, and `tests/e2e/pages/`.

## Avoiding redundant coverage

Each topic must have one authoritative document and one authoritative test location. Do not duplicate test coverage across layers for the same behavior. If unit tests cover a behavior, contract tests should not re-test the same module logic — they should test the public API contract instead.
