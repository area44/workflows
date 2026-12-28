# area44/workflows

Reusable **GitHub Actions composite actions** for the AREA44 ecosystem: static-site deployment to GitHub Pages and automated code formatting/fixing.

## Actions

| Action                         | Reference                       | Purpose                                                |
| ------------------------------ | ------------------------------- | ------------------------------------------------------ |
| [pages](./pages/README.md)     | `area44/workflows/pages@main`   | Build a static site and upload the Pages artifact      |
| [autofix](./autofix/README.md) | `area44/workflows/autofix@main` | Format and fix JavaScript/TypeScript, Python, and Rust |

Each action's `action.yml` is the source of truth for its public inputs and outputs. The per-action READMEs document purpose, behavior, and usage.

## Usage

### Pages

```yaml
name: GitHub Pages

on:
  push:
    branches: ["main"]
  pull_request:

permissions:
  contents: read

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: area44/workflows/pages@main

  deploy:
    needs: build
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    permissions:
      pages: write
      id-token: write
    steps:
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v5
```

### Autofix

```yaml
name: autofix.ci

on:
  push:
    branches: ["main"]
  pull_request:

permissions:
  contents: read

jobs:
  autofix:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: area44/workflows/autofix@main
```

## Development

Requires Node.js (this repo builds with Vite+ / `vp`).

```bash
npm ci            # install locked dependencies
npm run build     # bundle src/ -> dist/ (vp pack)
npm test          # run all Vitest tests (vp test)
npm run test:contract   # contract layer (public API contracts)
npm run test:unit       # unit layer (modules against src/)
npm run test:integration  # integration layer (consumer projects via scenario factory)
npm run test:security   # security layer (fail-closed, unsafe inputs, traversal, lockfiles)
npm run test:all        # all local test layers
npm run lint            # lint (vp lint)
npm run format -- --check   # formatting check (vp fmt --check)
npm run verify          # lint + format check + all test layers
```

The committed `dist/` must match `src/`. CI fails the build if `npm run build` produces any diff under `dist/`, so run `npm run build` and commit the result whenever you change `src/`.

## Test Architecture

Tests are organized into five layers around verified public behavioral contracts:

| Layer       | Directory                                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------------------------- |
| Contract    | `tests/contract/{inputs-outputs,environment-detection,errors,security}`                                         |
| Unit        | `tests/unit/{environment-resolvers,classification,planning,execution,providers/{javascript,python,rust},pages}` |
| Integration | `tests/integration/{consumer-projects/{javascript,python,rust,mixed},module-integration}`                       |
| E2E         | `tests/e2e/{pages,autofix}`                                                                                     |
| Security    | `tests/security/{manifests,commands,path-traversal,lockfiles,unverified-scripts,provider-isolation}`            |

Shared scenario factory: `tests/support/scenario.ts` wraps `tests/support/consumer-project.ts` as the single source of truth for consumer project generation.

## Documentation

- [docs/index.md](./docs/index.md) — documentation entry point and navigation.
- [pages/README.md](./pages/README.md) — pages action behavior and API.
- [autofix/README.md](./autofix/README.md) — autofix architecture and behavior.
- [docs/architecture.md](./docs/architecture.md) — repository architecture, component responsibilities, execution flows.
- [docs/autofix/environment-resolution.md](./docs/autofix/environment-resolution.md) — how runtimes, package managers, lockfiles, versions, and toolchains are detected.
- [docs/maintenance.md](./docs/maintenance.md) — sources of truth, build pipeline, quality gates, release process.
- [docs/testing.md](./docs/testing.md) — test architecture, layers, scenario factories, regression requirements.
- [docs/guidelines.md](./docs/guidelines.md) — contributor and AI coding agent rules.
- [docs/ci/index.md](./docs/ci/index.md) — CI workflows, job dependencies, quality gates.
- [docs/errors.md](./docs/errors.md) — error handling and failure reporting.
- [docs/security.md](./docs/security.md) — trust boundaries and command execution safety.
- [AGENTS.md](./AGENTS.md) — repository-level instructions for coding agents.

## License

[MIT](./LICENSE).
