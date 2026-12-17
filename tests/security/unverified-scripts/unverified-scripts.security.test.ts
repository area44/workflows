/**
 * Security tests — unverified scripts.
 *
 * Validates the fail-closed invariant at the `selectAutofixScripts` level:
 * - `fix` scripts are selected as tasks (delegation verification happens deeper
 *   in `resolveScriptTasks`, not at the selector level)
 * - Plain `lint`/`check`/`test` are selected at the selector level
 * - Shell constructs in fix scripts are NOT rejected at this level
 *
 * These are selector-level contracts. The deeper `resolveScriptTasks` path
 * (used by the autofix action) performs write-capable verification and rejects
 * unverified fix scripts — see tests/unit/classification.
 *
 * Runs locally against `src/javascript-env/script-selector.ts` and
 * `src/autofix/adapters/javascript/script-task-resolver.ts`.
 */
import { describe, expect, it } from "vitest";

import { resolveScriptTasks } from "@/autofix/adapters/javascript/script-task-resolver";
import { selectAutofixScripts } from "@/javascript-env/script-selector";

describe("selectAutofixScripts — selector-level contract", () => {
  it("selects `fix` when a fix script exists", () => {
    expect(selectAutofixScripts({ fix: "node ./scripts/fix.js" })).toEqual(["fix"]);
  });

  it("selects `fix` delegating to `npm run build` (delegation verified deeper)", () => {
    expect(selectAutofixScripts({ fix: "npm run build" })).toEqual(["fix"]);
  });

  it("selects `lint` when only lint present", () => {
    expect(selectAutofixScripts({ lint: "eslint ." })).toEqual(["lint"]);
  });

  it("selects `format` when only format present", () => {
    expect(selectAutofixScripts({ format: "prettier --write ." })).toEqual(["format"]);
  });

  it("returns empty when no recognized scripts", () => {
    expect(selectAutofixScripts({ build: "vite build", test: "vitest" })).toEqual([]);
    expect(selectAutofixScripts({})).toEqual([]);
    expect(selectAutofixScripts(undefined)).toEqual([]);
  });
});

describe("resolveScriptTasks — unverified scripts, fail-closed", () => {
  it("an unverified `fix` script produces zero tasks (not typecheck)", () => {
    expect(resolveScriptTasks({ fix: "node ./scripts/fix.js" })).toEqual([]);
  });

  it("a `fix` script delegating to `npm run build` produces zero tasks", () => {
    expect(resolveScriptTasks({ fix: "npm run build" })).toEqual([]);
  });

  it("plain `lint`/`check`/`test` produce zero tasks", () => {
    expect(resolveScriptTasks({ lint: "eslint .", check: "tsc --noEmit", test: "vitest" })).toEqual(
      [],
    );
  });

  it("shell constructs in fix scripts produce zero tasks", () => {
    expect(resolveScriptTasks({ fix: "node fix.js && rm -rf /" })).toEqual([]);
    expect(resolveScriptTasks({ fix: "node fix.js; echo pwned" })).toEqual([]);
    expect(resolveScriptTasks({ fix: "node $(echo fix.js)" })).toEqual([]);
  });

  it("only verified write-capable scripts produce tasks", () => {
    // `format:write` with prettier --write is verified write-capable.
    expect(resolveScriptTasks({ "format:write": "prettier --write ." })).toEqual([
      { capability: "format", scriptName: "format:write" },
    ]);
  });
});
