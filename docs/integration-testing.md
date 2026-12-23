# Integration Testing

How composite action behavior (`pages`, `autofix`) and environment resolution are verified against generated consumer projects.

## Test layers

Tests are organized into five layers around verified public behavioral contracts:

| Layer           | Directory                                                                                                       | What it covers                                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Contract**    | `tests/contract/{inputs-outputs,environment-detection,errors,security}`                                         | Public API declared in `action.yml` files (inputs, outputs, environment detection, error behavior)                                           |
| **Unit**        | `tests/unit/{environment-resolvers,classification,planning,execution,providers/{javascript,python,rust},pages}` | Individual modules (environment resolvers, script classification, setup planning, execution engine, language providers, Pages build command) |
| **Integration** | `tests/integration/{consumer-projects/{javascript,python,rust,mixed},module-integration}`                       | Generated consumer projects per language domain plus module integration wiring                                                               |
| **E2E**         | `tests/e2e/{pages,autofix}`                                                                                     | Real composite actions invoked via `dist/` bundled entrypoints                                                                               |
| **Security**    | `tests/security/{manifests,commands,path-traversal,lockfiles,unverified-scripts,provider-isolation}`            | Malformed manifests, unsafe commands, path traversal, lockfile integrity, unverified scripts, provider isolation                             |

## Scenario factory

Consumer projects are generated dynamically — there are no static fixture directories.

- `tests/helpers/consumer-project/generate-consumer-project.ts` — the single source of truth for templates, manifests, lockfiles, CLI parsing, directory checks, and overwrite protection.
- `tests/helpers/scenario/index.ts` — shared scenario factory wrapper around `generate-consumer-project.ts`. All test layers must use this factory; no duplicated fixture logic.

Factory dimensions (options): `action` (`pages`/`autofix`), `runtime` (`node`/`bun`), `pm`/`packageManager` (`npm`/`pnpm`/`bun`/version string), `toolchain` (`vite-plus`/`none`), `type` (`basic`, `minimal`, `vite`, `vite-plus`, `consumer-integration`, `python-uv`, `python-pip`, `python-conflicting`, `python-none`, `mixed`, `mixed-bun`), `hasPythonSource`, `pythonPm`, `pythonVersion`, `ruffVersion`, `markerContent`. Generation refuses to run without an explicit target; `--allow-non-empty` permits a non-empty dir without collisions, `--overwrite` permits overwriting colliding files.

## Commands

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

## CI workflows

| Workflow                                  | Trigger           | What it runs                                                   |
| ----------------------------------------- | ----------------- | -------------------------------------------------------------- |
| `.github/workflows/ci.yml`                | push/PR to `main` | lint, format check, build dist, verify dist consistency        |
| `.github/workflows/contract-tests.yml`    | push/PR to `main` | `npm run test:contract`                                        |
| `.github/workflows/unit-tests.yml`        | push/PR to `main` | `npm run test:unit`                                            |
| `.github/workflows/integration-tests.yml` | push/PR to `main` | build dist, `npm run test:integration`                         |
| `.github/workflows/action-e2e.yml`        | push/PR to `main` | build dist, test Pages + Autofix composite actions             |
| `.github/workflows/vitest-e2e.yml`        | push/PR to `main` | install uv/Ruff/Rust toolchain, build dist, `npm run test:e2e` |
| `.github/workflows/security-tests.yml`    | push/PR to `main` | build dist, `npm run test:security`                            |

All workflows use pinned action versions, run on push to `main` and pull requests, and fail closed.

## Adding a scenario

1. Pass options to `createScenario(presets.X())` or `createConsumerProject(targetDir, options)`.
2. If new templates/dimensions are needed, extend `tests/helpers/consumer-project/generate-consumer-project.ts`.
3. Add assertions in the appropriate test layer directory.
4. Update CI workflows if new test infrastructure is added.
