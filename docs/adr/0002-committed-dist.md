# ADR 0002: Committed `dist/` with Build-Time Bundling

**Status**: Accepted
**Date**: 2024-01-15

## Context

Composite actions invoke Node entrypoints. Options for producing `dist/`:

1. **Commit `dist/`** (current): `npm run build` (`vp pack`) bundles `src/` → `dist/`; commit both; CI verifies with the `Verify dist consistency` step in the `ci` job
2. **Generate in CI**: Build `dist/` during action execution (e.g., `postinstall` or action step)
3. **Publish to npm**: Build and publish `@area44/workflows` package; actions fetch from registry

## Decision

**Commit `dist/`** to the repository. `npm run build` is a mandatory step after any `src/` change. CI fails (the `Verify dist consistency` step in the `ci` job) if `dist/` diverges from `src/`.

## Consequences

### Positive

- **No runtime package installation**: Consumers execute the committed bundle directly without installing this repository's npm dependencies or compiling the action at runtime.
- **Deterministic execution**: The exact code reviewed is the code executed; no supply-chain gap between source and runtime
- **Auditability**: Consumers can `git show area44/workflows@main:dist/autofix.mjs` to verify what runs
- **No npm registry dependency for the action implementation**:
  The bundled action code is committed in `dist/`, so consumers do not
  need to download this repository's runtime package from npm.

  Runtime setup actions, toolchain provisioning, and consumer dependency
  installation may still require network access.

- **Simple mental model**: `src/` → build → `dist/` → commit → release; same as any compiled language

### Negative

- **Developer friction**: Must remember `npm run build` + commit `dist/` after every `src/` change
- **Repo size**: `dist/` adds ~200KB of bundled JS (acceptable for this scale)
- **Merge conflicts**: `dist/` changes can conflict in PRs (mitigated: the `Verify dist consistency` step fails PRs that forget to rebuild)

### Neutral

- **`vp pack`**: Uses Vite+ bundler (same toolchain as consumer projects); outputs ESM `.mjs` files
- **Verify dist consistency** (step in the `ci` job): Runs `npm run build` then `git status --porcelain dist/` — fails if non-empty

## Alternatives Rejected

- **Generate in CI**: Adds 10-30s to every action run; non-deterministic if build tools drift; defeats "zero-runtime" benefit
- **Publish to npm**: Adds publishing pipeline, version coordination, registry dependency; overkill for internal ecosystem actions

## Related

- ADR 0001: Composite actions over reusable workflows
- `docs/maintenance.md` — Build pipeline and quality gates
