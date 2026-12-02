---
"@area44/workflows": minor
---

feat(autofix): add Rust Cargo dependency synchronization

- Add a `Cargo` tool adapter and `Rust` language provider so Autofix syncs Cargo
  lockfiles for detected Rust/Cargo projects.
- Generate `Cargo.lock` when missing (`cargo generate-lockfile`) or run
  `cargo update` (scoped to changed packages when a manifest diff is readable
  from git) when a lockfile already exists.
- Wire the provider into the default autofix registry (execution order after
  JavaScript and Python).
