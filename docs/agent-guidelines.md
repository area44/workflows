# Agent Documentation Policy

Mandatory rules for every agent (and every person) changing code in this repository. Goal: documentation is never out of sync with code.

## Core principle

> **If code changes behavior, the documentation describing that behavior must be reviewed and updated in the same PR.**

Documentation is not an after-the-fact reference — it is the contract the code must implement. If code and docs diverge, code is the temporary source of truth, but a PR is not complete until docs are updated to match.

## Required before changing logic

1. **Read the relevant subsystem document.** Before changing a module, the agent must read the documentation for that subsystem (table below) to understand its contract, invariants, and responsibility boundaries.
2. **Identify the contracts and invariants affected.** Every behavior change must list the related contracts/invariants and confirm they still hold after the change — or update the docs if the contract changes.
3. **Update docs in the same PR.** When behavior changes, the agent must update the corresponding documentation in the same PR. Do not leave docs outdated after a PR merges.
4. **Do not change shared Autofix/Pages behavior without regression tests.** Every documented public behavior must have test coverage.

## When docs must be updated

| Type of change                                              | Document to review/update                     |
| ----------------------------------------------------------- | --------------------------------------------- |
| Architecture, dependencies, overall data flow               | `docs/architecture.md`                        |
| Language detection rules, capability, provider contract     | `docs/language-providers.md`                  |
| Runtime, package manager, lockfile, version, fail-closed    | `docs/environment-resolution.md`              |
| Task identity, deduplication, planning, conflict            | `docs/autofix-planner.md`                     |
| Command execution, error handling, process lifecycle        | `docs/errors.md` + `docs/execution-engine.md` |
| Build command, environment, site variables (Pages)          | `docs/pages.md`                               |
| Test architecture, test boundaries, regression requirements | `docs/testing.md`                             |
| Scripts, workflows, build, distribution (src ↔ dist)        | `docs/maintenance.md`                         |
| Handling of invalid manifests / package-manager identifiers | `docs/security.md`                            |
| Mandatory doc review when changing logic                    | `docs/agent-guidelines.md`                    |

## When NOT to update docs

If logic does not change and docs are still accurate, the agent **must not** edit docs just to create cosmetic churn (no-op doc changes).

## Required in every PR

A PR must explain:

- which documents were updated, or
- why no document needed updating (logic does not change any documented behavior).

If a PR changes a public API, provider contract, planner contract, or execution flow, it must update `docs/architecture.md` and the related subsystem docs.

## Subsystem → document map

```
Language Providers → Planner → Generic Execution Engine → Environment Resolver
```

| Subsystem            | Primary document                 | Content                                                     |
| -------------------- | -------------------------------- | ----------------------------------------------------------- |
| Overall architecture | `docs/architecture.md`           | Dependencies, data flow, boundaries between the four layers |
| Language Providers   | `docs/language-providers.md`     | Detection rules, capability, provider contract              |
| Environment Resolver | `docs/environment-resolution.md` | Runtime, package manager, lockfile, version, fail-closed    |
| Autofix Planner      | `docs/autofix-planner.md`        | Task identity, deduplication, conflict                      |
| Execution Engine     | `docs/execution-engine.md`       | Command execution, errors, process lifecycle                |
| Pages                | `docs/pages.md`                  | Build command, environment, site variables                  |
| Testing              | `docs/testing.md`                | Test architecture, boundaries, regression                   |
| Distribution         | `docs/maintenance.md`            | src ↔ dist relationship, check-dist, build process          |

Each important rule has **one** official definition source. Do not create duplicate documentation or copies of source code.
