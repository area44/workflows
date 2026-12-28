# Pages

Build command, environment, and site variables for the Pages composite action (`pages/action.yml`).

## Processing flow

1. **Resolve environment** (`dist/environment-resolver.mjs`): determines runtime, package manager, and toolchain (`vite-plus` when a Vite+ dependency is present).
2. **Setup runtime / package manager**: PNPM, Bun, Node.js according to resolve outputs.
3. **Setup Vite+**: when the toolchain is `vite-plus` (uses `voidzero-dev/setup-vp`).
4. **Install dependencies**: only when a JavaScript project is detected and it is not Vite+ (gated by the `install_dependencies` step in `pages/action.yml`).
5. **Set site variables** (`dist/pages/site-variables.mjs`): `SITE`, `BASE`, `BASE_URL` from `GITHUB_REPOSITORY` / `GITHUB_REPOSITORY_OWNER` (warns, does not fail, when missing).
6. **Require build command**: a non-JS project without a `build-command` fails closed (`exit 1`).
7. **Build site** (`dist/pages/build-command.mjs`): runs the build command, validates the output directory, and emits `path`.
8. **Upload site artifact** (`actions/upload-pages-artifact`).

## Constraints

- Build and autofix commands run via `@actions/exec` with an explicit binary name and argument array — no `sh -c` / `bash -c`.
- The custom `build-command` string is tokenized by a quote/escape-aware tokenizer before execution.
- `pages` does not use the Autofix planner/execution engine — it only uses the environment resolver.
- A non-JS project without a `build-command` must fail closed, not silently skip.

## Outputs

| Output                       | Source                                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `javascript-detected`        | `steps.resolve_environment.outputs.javascript-detected`                                                          |
| `javascript-runtime`         | `steps.resolve_environment.outputs.javascript-runtime`                                                           |
| `javascript-package-manager` | `steps.resolve_environment.outputs.javascript-package-manager`                                                   |
| `javascript-toolchain`       | `steps.resolve_environment.outputs.javascript-toolchain`                                                         |
| `vp-version`                 | `steps.setup_vp.outputs.version` (from the `voidzero-dev/setup-vp` GitHub Action, not from environment-resolver) |
