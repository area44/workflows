---
"@area44/workflows": patch
---

fix(autofix): include task id and command in execution failure messages

Executable resolution and process launch failures now surface as
`Task "<id>" (<command>) could not be executed: <original message>`, so the
failing task and command are identifiable while the original actionable text is
preserved. Adds failure-path coverage for the sequential execution engine.
