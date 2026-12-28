# Contributor and AI Agent Guidelines

Mandatory rules for every contributor and AI coding agent changing code in this repository. Goal: documentation is never out of sync with code.

## Core principle

> **If code changes behavior, the documentation describing that behavior must be reviewed and updated in the same PR.**

Documentation is not an after-the-fact reference — it is the contract the code must implement. If code and docs diverge, code is the temporary source of truth, but a PR is not complete until docs are updated to match.

## Required before changing logic

1. **Read the relevant subsystem document.** Before changing a module, read the documentation for that subsystem (table below) to understand its contract, invariants, and responsibility boundaries.
2. **Inspect the source code.** Source code and actual workflow behavior are authoritative. Never assume docs accurately represent the implementation — verify against `src/`.
3. **Identify the contracts and invariants affected.** Every behavior change must list the related contracts/invariants and confirm they still hold after the change — or update the docs if the contract changes.
4. **Update docs in the same PR.** When behavior changes, update the corresponding documentation in the same PR. Do not leave docs outdated after a PR merges.
5. **Do not change shared Autofix/Pages behavior without regression tests.** Every documented public behavior must have test coverage.

## When docs must be updated

| Type of change                                              | Document to review/update                             |
| ----------------------------------------------------------- | ----------------------------------------------------- |
| Architecture, dependencies, overall data flow               | `docs/architecture.md`                                |
| Language detection rules, capability, provider contract     | `docs/autofix/language-providers.md`                  |
| Runtime, package manager, lockfile, version, fail-closed    | `docs/environment-resolver.md`                        |
| Task identity, deduplication, planning, conflict            | `docs/autofix/planner.md`                             |
| Command execution, error handling, process lifecycle        | `docs/errors.md` + `docs/autofix/execution-engine.md` |
| Build command, environment, site variables (Pages)          | `docs/pages.md`                                       |
| Test architecture, test boundaries, regression requirements | `docs/testing.md`                                     |
| Scripts, workflows, build, distribution (src ↔ dist)        | `docs/maintenance.md`                                 |
| Handling of invalid manifests / package-manager identifiers | `docs/security.md`                                    |
| Mandatory doc review when changing logic                    | `docs/guidelines.md`                                  |

## Documentation traceability for logic-changing PRs

Every PR that changes behavior must explain:

| Area               | Required explanation                             |
| ------------------ | ------------------------------------------------ |
| Changed behavior   | What changed?                                    |
| Affected contracts | Which invariants are affected?                   |
| Tests              | Which tests verify the behavior?                 |
| Documentation      | Which documents were updated?                    |
| Compatibility      | Does this affect existing behavior or contracts? |

## When NOT to update docs

If logic does not change and docs are still accurate, **do not** edit docs just to create cosmetic churn (no-op doc changes).

## Required in every PR

A PR must explain which documents were updated, or why no document needed updating (logic does not change any documented behavior). If a PR changes a public API, provider contract, planner contract, or execution flow, it must update `docs/architecture.md` and the related subsystem docs.

## Source-of-truth rules

- `src/` is the source of truth. `dist/` is generated from `src/` via `npm run build` (`vp pack`) and committed to the repository. Do not edit `dist/` directly.
- `action.yml` files (`pages/action.yml`, `autofix/action.yml`) are the public API.
- Each important rule has **one** official definition source. Do not create duplicate documentation or copies of source code.

## Fail-closed behavior

When data or configuration is invalid (unreadable/unparseable manifest, multiple conflicting lockfiles with no explicit `packageManager`, unsupported runtime/package manager), the resolver throws an error and stops. It does not silently fall back to a lockfile or the npm default.

## Error handling

- Modules throw native JavaScript `Error` instances with actionable messages.
- Commands run via binary name + argument array (not `sh -c` / `bash -c`).
- Unverified scripts must not run.
- Command chains must not bypass failure checks.

## Build and dist synchronization

- Install: `npm ci`
- Build `dist/`: `npm run build` (`vp pack`)
- Format/lint/typecheck: `npm run lint` and `npm run format -- --check`
- Test: `npm run test:all` (contract + unit + integration + e2e + security)
- If `src/` changed: rebuild with `npm run build` and commit `dist/` — dist consistency check in CI fails otherwise.

## PR completion checklist

- `npm run lint` passes with no errors
- `npm run format -- --check` passes
- `npm run test:all` passes (all 5 test layers)
- If `src/` changed: `npm run build` was run and `dist/` changes are staged
- Docs updated for any behavior change
- Regression tests added for any behavior change
