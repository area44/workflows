---
"@area44/workflows": minor
---

feat(autofix): run native package-manager synchronization for JS, Python, and Rust

- JavaScript: run the normal dependency install command (`npm install`,
  `pnpm install --no-frozen-lockfile`, `bun install`) whenever a valid
  `package.json` is present, independent of whether autofix tasks exist.
- Python: preserve the existing `uv sync` / `pip install -r requirements.txt`
  workflows; no Poetry support added.
- Rust: run Cargo's native dependency resolver (`cargo check`) to reconcile
  `Cargo.lock` with the manifest, from the workspace/project root. Runs once per
  workspace (not per member), and once per independent Cargo project in a
  monorepo. No longer runs `cargo update` or `cargo generate-lockfile`.
