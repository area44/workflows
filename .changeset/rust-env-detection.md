---
"@area44/workflows": minor
---

feat(autofix): detect Rust environments (Part 1)

Add a `rust-env` module that inspects Cargo projects without executing Cargo:

- Detect `Cargo.toml`, `.rs` source, and Cargo workspaces (multi-crate) with Cargo glob
  semantics (`*`, `?`, `**`, `[...]`) and automatic path-dependency membership.
- Read `rust-toolchain.toml` / `rust-toolchain` and detect `rustfmt.toml` / `.rustfmt.toml`
  / `clippy.toml`.
- Scope source detection to the detected project/workspace root and reuse the result so the
  repository is not walked twice per run.
- Extend `ProjectContext` with a Rust summary; TypeScript/Python detection is unchanged.
