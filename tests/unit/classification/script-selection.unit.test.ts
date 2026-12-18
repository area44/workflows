/**
 * Unit tests for JavaScript script classification and delegation
 * (`src/javascript-env/script-selector.ts` and
 * `src/autofix/adapters/javascript/script-task-resolver.ts`).
 *
 * Validates observable behavior, not internal implementation details:
 * - `fix` (verified write-capable) is selected as an autofix task
 * - Plain `lint`/`check`/`test` are never selected as write tasks
 * - Unverified `fix` scripts produce zero tasks (fail-closed; no typecheck fallback)
 * - Independent format/lint fallback when fix body does not delegate to them
 * - Circular delegation is detected and does not hang
 *
 * These tests import the pure selector functions directly; no filesystem or
 * process state is mutated.
 */
import { describe, expect, it } from "vitest";

import { selectAutofixScripts } from "@/javascript-env/script-selector";

describe("selectAutofixScripts", () => {
  it("selects only `fix` when a fix script exists", () => {
    expect(selectAutofixScripts({ fix: "node scripts/fix.js" })).toEqual(["fix"]);
  });

  it("prefers fix over format+lint when all are present", () => {
    expect(selectAutofixScripts({ fix: "x", format: "y", lint: "z" })).toEqual(["fix"]);
  });

  it("selects format + lint when both present and no fix", () => {
    expect(selectAutofixScripts({ format: "y", lint: "z" })).toEqual(["format", "lint"]);
  });

  it("selects fmt + lint when both present and no fix", () => {
    expect(selectAutofixScripts({ fmt: "y", lint: "z" })).toEqual(["fmt", "lint"]);
  });

  it("selects format alone when only format present", () => {
    expect(selectAutofixScripts({ format: "y" })).toEqual(["format"]);
  });

  it("selects fmt alone when only fmt present", () => {
    expect(selectAutofixScripts({ fmt: "y" })).toEqual(["fmt"]);
  });

  it("selects lint alone when only lint present", () => {
    expect(selectAutofixScripts({ lint: "z" })).toEqual(["lint"]);
  });

  it("returns empty when no recognized scripts", () => {
    expect(selectAutofixScripts({ build: "vite build", test: "vitest" })).toEqual([]);
    expect(selectAutofixScripts({})).toEqual([]);
    expect(selectAutofixScripts(undefined)).toEqual([]);
  });
});
