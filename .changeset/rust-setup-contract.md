---
"@area44/workflows": minor
---

feat(autofix): correct Rust toolchain setup and JavaScript setup outputs

- Detect Cargo projects located in subdirectories (not just `cwd`/ancestors) and honor the
  toolchain file declared there. The Rust setup step now passes `rust-src-dir` instead of a
  channel, so `rust-toolchain.toml` / `rust-toolchain` (channel, components, targets, profile)
  is respected, with a `stable` fallback when no toolchain file exists.
- Pin `actions-rust-lang/setup-rust-toolchain` to a full commit SHA (`v1.17.0`).
- Make JavaScript setup outputs reflect each part of the plan: `setup-javascript-runtime`
  now mirrors `runtime.shouldSetup` and `setup-javascript-package-manager` mirrors
  `packageManager.shouldSetup` (Node+pnpm reports runtime `false`, package manager `true`).
  The Pages action consumes the same contract as Autofix.
- Remove the unused `setup-python-cache` output and the unused `ToolSetupPlan.version` field.
- Add integration coverage for Rust setup (root/subdir/legacy toolchain, mixed projects).
