# Maintenance

Sources of truth, build pipeline, quality gates, and release process for this repository.

## Sources of truth

| Domain               | Authoritative source                                             |
| -------------------- | ---------------------------------------------------------------- |
| Package version      | `package.json` `version`                                         |
| Public action APIs   | `pages/action.yml`, `autofix/action.yml`                         |
| Build entrypoints    | `vite.config.ts` `pack` array (`src/` → `dist/`)                 |
| Environment behavior | `src/environment-resolver.ts` + `src/javascript-env/` + `tests/` |

Metadata, API contracts, and version declarations each have exactly one authoritative source; other files reference rather than duplicate them.

## Structure

Each action is a root directory with an `action.yml` (inputs, outputs, step guards, steps) and a consumer `README.md`. Execution steps invoke committed artifacts in `dist/` via Node, e.g. `node "$ACTION_PATH/../dist/environment-resolver.mjs"`. The bundled entrypoints under `dist/*.mjs` run under Node.js across supported runners; the target project's runtime (`RUNTIME`) and package manager (`PACKAGE_MANAGER`) only govern how project commands (`npm run build`, `bun install`, `ruff`) execute.

## Build pipeline

`npm run build` (`vp pack`) bundles `src/` into ESM entrypoints in `dist/`:

- `src/environment-resolver.ts` → `dist/environment-resolver.mjs`
- `src/autofix/index.ts` → `dist/autofix.mjs`
- `src/pages/site-variables.ts` → `dist/pages/site-variables.mjs`
- `src/pages/build-command.ts` → `dist/pages/build-command.mjs`

`dist/` is committed and must match `src/`. The "Verify dist consistency" step in the `ci` job of `.github/workflows/ci.yml` runs `npm run build` and fails if `git status --porcelain dist/` is non-empty. It is a step inside the CI job, not a standalone CI job.

## Quality gates

| Gate              | Command / step              |
| ----------------- | --------------------------- |
| Install           | `npm ci`                    |
| Lint + typecheck  | `npm run lint` (`vp lint`)  |
| Format check      | `npm run format -- --check` |
| Build             | `npm run build` (`vp pack`) |
| Contract tests    | `npm run test:contract`     |
| Unit tests        | `npm run test:unit`         |
| Integration tests | `npm run test:integration`  |
| Security tests    | `npm run test:security`     |
| All test layers   | `npm run test:all`          |
| Verify all gates  | `npm run verify`            |
| Action CI matrix  | `.github/workflows/`        |

`CI` runs on every push to `main` and pull request via:

- `.github/workflows/ci.yml` — lint, format check, build dist, verify dist consistency
- `.github/workflows/contract-tests.yml` — `npm run test:contract`
- `.github/workflows/unit-tests.yml` — `npm run test:unit`
- `.github/workflows/integration-tests.yml` — build dist, `npm run test:integration`
- `.github/workflows/action-e2e.yml` — build dist, test Pages + Autofix composite actions
- `.github/workflows/security-tests.yml` — build dist, `npm run test:security`

## Release

Uses `@changesets/cli`. The package is `"private": true`, so it is tagged and released on GitHub but never published to npm (the field does not affect repo visibility).

1. PRs with user-facing changes include a changeset (`npm run changeset` → `.changeset/*.md`).
2. Merging changeset-bearing PRs into `main` triggers the Changesets action.
3. The action creates or updates a Version PR by running `npm run version`.
4. Merging the Version PR pushes to `main`; after CI passes, the release workflow runs the Changesets publish script (`npm run release`), creating git tags and GitHub Releases.

Release runs in a separate workflow (`.github/workflows/release.yml`) triggered by `workflow_run` when the CI workflow completes successfully on a push to `main`. It does not re-run build or tests (build and dist consistency are already verified in CI); it only runs the Changesets action to create/update the Version PR and publish the release. If CI fails, no release is created.

## Public API Compatibility

The public contract for each action is defined by its `action.yml` (`pages/action.yml`, `autofix/action.yml`). Inputs, outputs, and step conditions are versioned together with the package via changesets.

- **Stable outputs** — All outputs declared in each action's `action.yml` (`pages/action.yml`, `autofix/action.yml`) are part of the public contract and are not renamed or removed without a major version bump. This includes ecosystem-prefixed outputs (`javascript-*`, `python-*`) and `vp-version` (pages). Internal setup outputs (`setup-node`, `setup-bun`, `setup-pnpm`, `setup-node-cache`, `python-source-detected`) support composite step orchestration and may change between minor versions.
- **Inputs** — `pages` accepts `path` and `build-command`; `autofix` accepts no inputs. New inputs are additive only; removing or renaming an input is a breaking change.
- **Output renames** — Pre-10.0.0 outputs (e.g. `has-js-project`, `runtime`, `package-manager`) were replaced by ecosystem-prefixed equivalents in v10.0.0 and are no longer available.
- **Consumer requirements** — Consumers should check out their repository before using either action, typically requiring `contents: read`. The Pages action itself only builds the site and uploads the Pages artifact via `actions/upload-pages-artifact`; a separate deployment job using `actions/deploy-pages` requires `pages: write` and `id-token: write`. The Autofix action requires `contents: write` when the workflow is named `autofix.ci` so `autofix-ci/action` can commit fixes.
