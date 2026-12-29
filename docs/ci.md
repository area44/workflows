# CI

CI documentation entry point. Explains when and how CI executes quality checks.

This document is distinct from [`docs/testing.md`](./testing.md), which explains what and how to test. This document explains when and how CI executes those checks.

## Existing workflows

| Workflow                                  | Trigger                                            | What it runs                                                                                    |
| ----------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `.github/workflows/ci.yml`                | push/PR to `main`                                  | lint, format check, build dist, verify dist consistency, all 5 test layers (`npm run test:all`) |
| `.github/workflows/contract-tests.yml`    | push/PR to `main`                                  | `npm run test:contract`                                                                         |
| `.github/workflows/unit-tests.yml`        | push/PR to `main`                                  | `npm run test:unit`                                                                             |
| `.github/workflows/integration-tests.yml` | push/PR to `main`                                  | build dist, `npm run test:integration`                                                          |
| `.github/workflows/action-e2e.yml`        | push/PR to `main`                                  | build dist, test Pages + Autofix composite actions via `dist/`                                  |
| `.github/workflows/security-tests.yml`    | push/PR to `main`                                  | build dist, `npm run test:security`                                                             |
| `.github/workflows/release.yml`           | `workflow_run` after CI succeeds on push to `main` | runs changesets only (build and dist consistency already verified in CI, no test re-run)        |

All workflows use pinned action versions and fail closed. Workflows other than `release.yml` run on push to `main` and pull requests; `release.yml` runs via `workflow_run` after CI succeeds on a push to `main`.

## Job dependencies and execution order

The `ci` job in `.github/workflows/ci.yml` is the primary quality gate. It executes:

1. Checkout repository
2. Setup Node.js (v26.15.1)
3. Install dependencies (`npm ci`)
4. Install uv and Ruff (for Python/Rust test support)
5. Setup Rust toolchain
6. **Lint** (`npm run lint`) — ESLint + TypeScript typecheck
7. **Format check** (`npm run format -- --check`) — Prettier
8. **Build** (`npm run build` = `vp pack`) — generates `dist/` from `src/`
9. **Verify dist consistency** — fails if `git status --porcelain dist/` is non-empty
10. **Test** (`npm run test:all`) — all 5 test layers

This is a single `ci` job with sequential steps, not separate CI jobs. The "Verify dist consistency" step is inside the `ci` job, not a standalone CI job.

The dedicated layer workflows (`contract-tests.yml`, `unit-tests.yml`, `integration-tests.yml`, `action-e2e.yml`, `security-tests.yml`) run individual test layers on the same push/PR events, alongside the combined `ci` job. As a result, some layers execute more than once per event — once in the combined `ci` job and again in their dedicated workflow. The combined job is the aggregate gate; the dedicated workflows provide per-layer visibility and isolation. `action-e2e.yml` builds `dist/` and invokes the real composite actions, while `ci.yml` also builds and runs `npm run test:all`.

## Quality gates

| Gate              | Command                        | Failure condition                       |
| ----------------- | ------------------------------ | --------------------------------------- |
| Lint              | `npm run lint`                 | ESLint errors or TypeScript type errors |
| Format            | `npm run format -- --check`    | Unformatted files                       |
| Build             | `npm run build`                | Build failure or `dist/` not generated  |
| Dist consistency  | `git status --porcelain dist/` | `dist/` drifted from `src/`             |
| Contract tests    | `npm run test:contract`        | Any contract test failure               |
| Unit tests        | `npm run test:unit`            | Any unit test failure                   |
| Integration tests | `npm run test:integration`     | Any integration test failure            |
| E2E tests         | `npm run test:e2e`             | Any E2E test failure                    |
| Security tests    | `npm run test:security`        | Any security test failure               |

## PR validation requirements

A PR must pass all CI checks before merging:

- `npm run lint` passes with no errors
- `npm run format -- --check` passes
- `npm run test:all` passes (all 5 test layers)
- If `src/` changed: `npm run build` was run and `dist/` changes are staged
- Docs updated for any behavior change (see [`docs/guidelines.md`](./guidelines.md))

## Release

`.github/workflows/release.yml` is triggered by `workflow_run` when the CI workflow completes successfully on a push to `main`. It checks out the exact commit that passed CI and runs only the Changesets action (create/update the Version PR and publish the release). It does not rebuild or re-verify `dist/` (build and dist consistency are already verified in CI) and does not re-run lint/tests; those gates are enforced by CI. If CI fails, no release is created.

## Failure diagnosis

- Lint failures: run `npm run lint -- --fix` to auto-fix, then `npm run lint` to verify
- Format failures: run `npm run format` to auto-fix, then `npm run format -- --check` to verify
- Dist consistency failures: run `npm run build` and commit the regenerated `dist/`
- Test failures: run the specific test layer (e.g. `npm run test:unit`) to isolate
