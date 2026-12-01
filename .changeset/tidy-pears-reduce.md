---
"@area44/workflows": patch
---

fix(autofix): reduce redundant environment detection within a single run()

Vite+ state (`resolveVitePlusState` / `vp` binary resolution) and the JavaScript
package manager (`resolveJsPackageManager`) were resolved multiple times within a
single autofix `run()` (once in detect, again in plan, again at execution). They are
now resolved once per plan execution in the Planner and threaded through the per-run
`ProjectContext`, so detect() and plan() share a single resolved state. No mutable
cache is kept on the shared adapter instance; state is scoped to the context of a
single `run()`.
