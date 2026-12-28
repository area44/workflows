# Documentation

Entry point for the `area44/workflows` repository documentation. This repository contains reusable GitHub Actions composite actions for the AREA44 ecosystem:

| Action                        | Purpose                                                     | Entry                   |
| ----------------------------- | ----------------------------------------------------------- | ----------------------- |
| [pages](./pages/index.md)     | Build a static site and upload the GitHub Pages artifact    | `docs/pages/index.md`   |
| [autofix](./autofix/index.md) | Format and fix JavaScript/TypeScript, Python, and Rust code | `docs/autofix/index.md` |

## Documentation structure

| Document                                             | Purpose                                                                                                                                                                    |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`architecture.md`](architecture.md)                 | Repository architecture, component responsibilities, Autofix and Pages execution flows, module boundaries, critical invariants                                             |
| [`guidelines.md`](guidelines.md)                     | Contributor and AI coding agent rules: source of truth, fail-closed behavior, regression tests, documentation updates, build/dist synchronization, PR completion checklist |
| [`testing.md`](testing.md)                           | Single source of truth for testing strategy: philosophy, architecture, layers, scenario factories, consumer project fixtures, regression requirements, test commands       |
| [`maintenance.md`](maintenance.md)                   | Build, distribution generation, dist synchronization, versioning, release procedures, repository maintenance tasks                                                         |
| [`security.md`](security.md)                         | Security model: trust boundaries, script execution safety, input validation, fail-closed principles, Security Tests coverage                                               |
| [`errors.md`](errors.md)                             | Repository-wide error handling principles and error categories                                                                                                             |
| [`environment-resolver.md`](environment-resolver.md) | Shared environment resolution: project discovery, package-manager detection, lockfile handling, version resolution, conflicts                                              |
| [`ci/index.md`](ci/index.md)                         | CI documentation: workflows, responsibilities, triggers, job dependencies, quality gates, PR validation requirements                                                       |

## Subsystem documentation

| Subsystem                     | Entry point                                 |
| ----------------------------- | ------------------------------------------- |
| Autofix                       | [`docs/autofix/index.md`](autofix/index.md) |
| Pages                         | [`docs/pages/index.md`](pages/index.md)     |
| Architecture Decision Records | [`docs/adr/README.md`](adr/README.md)       |

## Navigation for new developers

1. Start with [`architecture.md`](architecture.md) to understand component boundaries and execution flows.
2. Read [`guidelines.md`](guidelines.md) before making any code changes.
3. Read [`testing.md`](testing.md) before adding or modifying tests.
4. Consult the relevant subsystem document (`docs/autofix/` or `docs/pages/`) for implementation details.
5. Check [`ci/index.md`](ci/index.md) to understand how CI validates changes.
