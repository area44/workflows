# Agent Instructions

Reusable GitHub Actions composite actions for the AREA44 ecosystem. Source lives in `src/`; `action.yml` files (`pages/`, `autofix/`) are the public API; bundled entrypoints in `dist/` are generated from `src/` and committed.

## Workflow

1. Install: `npm ci`
2. Make changes in `src/`.
3. If `src/` changed: rebuild with `npm run build` and commit `dist/` — dist consistency check in CI fails otherwise.
4. Format/lint/typecheck: `npm run lint` and `npm run format -- --check`. Auto-fix with `npm run format` or `npm run lint -- --fix`.
5. Test: `npm run test:all` (contract + unit + integration + security). `npm test` runs all tests.

Do not hand-edit `dist/` — it is generated. Do not add runtime dependencies to published actions without a changeset.

## Commands

| Task               | Command                     |
| ------------------ | --------------------------- |
| Install            | `npm ci`                    |
| Build `dist/`      | `npm run build` (`vp pack`) |
| Unit + integration | `npm test` (`vp test`)      |
| Contract tests     | `npm run test:contract`     |
| Unit tests         | `npm run test:unit`         |
| Integration tests  | `npm run test:integration`  |
| Security tests     | `npm run test:security`     |
| All test layers    | `npm run test:all`          |
| Lint + typecheck   | `npm run lint` (`vp lint`)  |
| Format check       | `npm run format -- --check` |
| Format fix         | `npm run format`            |
| Verify all gates   | `npm run verify`            |
| Changeset          | `npm run changeset`         |

Run `npm run <script>` (or `npx vp <task>`) rather than calling `vp` directly unless it is on `PATH`.

## Test Architecture

Tests are organized into five layers around verified public behavioral contracts:

- **`tests/contract/`** — Public API contracts declared in `action.yml` files (inputs/outputs, environment detection, error behavior).
- **`tests/unit/`** — Unit tests for individual modules (environment resolvers, classification, planning, execution, providers, pages).
- **`tests/integration/`** — Integration tests against generated consumer projects (JavaScript, Python, Rust, mixed, module integration).
- **`tests/e2e/`** — End-to-end tests invoking real composite actions via `dist/`.
- **`tests/security/`** — Security tests (malformed manifests, unsafe commands, path traversal, lockfile integrity, unverified scripts, provider isolation).

Shared scenario factory: `tests/support/scenario.ts` wraps `tests/support/consumer-project.ts` as the single source of truth.

Test runner: invoke directly via `node node_modules/vite-plus/bin/vp test` (PowerShell on this host blocks `npm` scripts and `&&`/`||` shell operators).

## Completion criteria

A change is done only when:

- `npm run lint` passes with no errors.
- `npm run format -- --check` passes.
- `npm run test:all` passes (all 5 test layers: contract, unit, integration, e2e, security).
- If `src/` changed: `npm run build` was run and `dist/` changes are staged.
- CI workflows (`.github/workflows/ci.yml`, `unit-tests.yml`, `integration-tests.yml`, `action-e2e.yml`, `security-tests.yml`) are updated if test infrastructure changed.

## Documentation policy

Before changing any logic, the agent must read the relevant subsystem document and confirm which contracts and invariants are affected. Any behavior change must be reflected in the corresponding documentation in the same PR, together with regression tests for public behavior.

- Mandatory policy: [docs/guidelines.md](docs/guidelines.md)
- Subsystem documents: `docs/architecture.md`, `docs/autofix/language-providers.md`, `docs/autofix/environment-resolution.md`, `docs/autofix/planner.md`, `docs/autofix/execution-engine.md`, `docs/pages/index.md`, `docs/testing.md`
- Distribution / build sync: [docs/maintenance.md](docs/maintenance.md)
- CI documentation: [docs/ci/index.md](docs/ci/index.md)

## Where to look

- Public action API (inputs/outputs/steps): `pages/action.yml`, `autofix/action.yml`.
- Behavior details: [pages/README.md](pages/README.md), [autofix/README.md](autofix/README.md).
- Environment resolution: [docs/autofix/environment-resolution.md](docs/autofix/environment-resolution.md).
- Build/release/test architecture: [docs/maintenance.md](docs/maintenance.md), [docs/testing.md](docs/testing.md).
- CI workflows: `.github/workflows/` (ci.yml, unit-tests.yml, integration-tests.yml, action-e2e.yml, security-tests.yml).
