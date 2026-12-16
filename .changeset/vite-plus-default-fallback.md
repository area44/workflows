---
"@area44/workflows": minor
---

feat(autofix): make Vite+ the true default lint/format fallback for JavaScript/TypeScript

- Detection: Vite+ is now eligible as the default fallback for any format/lint
  capability no explicit tool (scripts, Biome, Oxfmt, Prettier, Oxlint, ESLint)
  covers, when JS/TS source lives in a `package.json` workspace — even before a
  `vp` binary exists. A plain project with source and an empty `package.json`
  now gets `vp fmt` and `vp lint --fix` instead of no tasks.
- Provisioning: the three Vite+ availability states are no longer conflated.
  Declared in project dependencies (including `@voidzero-dev/vite-plus*`
  packages) it installs with the project; on `PATH` it runs directly; otherwise
  the pinned package is provisioned ephemerally via
  `npx --package vite-plus@<version> vp ...`. The misleading `action-setup`
  fallback (the Autofix action has no Vite+ setup step) is removed.
- Source-only trees without `package.json` plan no Vite+ tasks: `vp` launched
  through npx cannot resolve a workspace there (`Package not found in
  workspace`). A `vp` already on `PATH` still covers them.
