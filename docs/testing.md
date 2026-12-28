# Testing

Test architecture, test boundaries, and regression requirements for the AREA44 repository.

## Five test layers

| Layer       | Directory            | Purpose                                                                                                                                                |
| ----------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Contract    | `tests/contract/`    | Public API contracts declared in `action.yml` files (inputs/outputs, environment detection, error behavior). Runs against committed `dist/` artifacts. |
| Unit        | `tests/unit/`        | Tests for individual modules (environment resolvers, classification, planning, execution, providers, pages). Runs against `src/`.                      |
| Integration | `tests/integration/` | Tests against generated consumer projects (JavaScript, Python, Rust, mixed, module integration).                                                       |
| E2E         | `tests/e2e/`         | End-to-end invocation of real composite actions via `dist/` (Pages, Autofix).                                                                          |
| Security    | `tests/security/`    | Malformed manifests, unsafe commands, path traversal, lockfile integrity, unverified scripts, provider isolation.                                      |

Shared scenario factory: `tests/support/scenario.ts` wraps `tests/support/consumer-project.ts` as the single source of truth.

## Test boundaries

- Contract tests run against `dist/` — after `src/` changes, `npm run build` must run before contract/e2e tests.
- Unit tests run directly against `src/` (no dist build required).
- Security tests run directly against `src/` modules.

## Regression requirements

Every documented public behavior change must have test coverage:

- Environment resolver change → add/update tests in `tests/unit/environment-resolvers/` and `tests/security/manifests/` (if manifest-related).
- Planner change → add/update tests in `tests/unit/planning/`.
- Public API / action.yml change → update tests in `tests/contract/inputs-outputs/`.
- Lockfile/manifest handling change → update tests in `tests/security/`.

Do not restore tests that were deliberately removed; do not add a Windows/macOS test matrix (the primary runtime environment is Linux).
