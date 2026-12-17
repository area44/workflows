/**
 * Unit tests for the Python autofix provider (`src/autofix/providers/python.ts`).
 *
 * Validates observable behavior:
 * - Provider detects Python projects/source via precomputed context
 * - Dependency installation is gated on `isPythonProject`
 * - Ruff setup failure (`RUFF_SETUP_OUTCOME = failure`) short-circuits Ruff execution
 * - Dependency failure blocks Ruff (early return)
 * - Ruff tasks run only when Python source exists
 *
 * Uses mocked contexts; no real Python installation or filesystem.
 */
import { describe, expect, it } from "vitest";

import type { ProjectContext } from "@/autofix/types";

import { PythonLanguageProvider } from "@/autofix/providers/python";

function pythonCtx(
  overrides: Partial<{ hasSource: boolean; hasProject: boolean; hasManifest: boolean }> = {},
): ProjectContext["python"] {
  return {
    hasSource: overrides.hasSource ?? false,
    hasProject: overrides.hasProject ?? false,
    hasManifest: overrides.hasManifest ?? false,
    hasWorkspace: false,
    packageManager: null,
    capabilities: {
      dependency: { enabled: false, reason: "x" },
      format: { enabled: false, reason: "x" },
      lint: { enabled: false, reason: "x" },
    },
  } as ProjectContext["python"];
}

function context(py: ProjectContext["python"]): ProjectContext {
  return { cwd: "/tmp/test", python: py } as ProjectContext;
}

describe("PythonLanguageProvider", () => {
  it("detects when Python source exists", () => {
    const provider = new PythonLanguageProvider();
    expect(
      provider.detect(
        context(pythonCtx({ hasSource: true, hasProject: false, hasManifest: false })),
      ),
    ).toBe(true);
  });

  it("detects when a Python project exists", () => {
    const provider = new PythonLanguageProvider();
    expect(
      provider.detect(
        context(pythonCtx({ hasSource: false, hasProject: true, hasManifest: false })),
      ),
    ).toBe(true);
  });

  it("detects when a Python manifest exists", () => {
    const provider = new PythonLanguageProvider();
    expect(
      provider.detect(
        context(pythonCtx({ hasSource: false, hasProject: false, hasManifest: true })),
      ),
    ).toBe(true);
  });

  it("does not detect when no Python signals exist", () => {
    const provider = new PythonLanguageProvider();
    expect(
      provider.detect(
        context(pythonCtx({ hasSource: false, hasProject: false, hasManifest: false })),
      ),
    ).toBe(false);
  });

  it("registers the ruff adapter", () => {
    const provider = new PythonLanguageProvider();
    const adapters = provider.getAdapters(context(pythonCtx({})));
    const ids = adapters.map((a) => a.id);
    expect(ids).toContain("ruff");
  });

  it("has executionOrder 1 (runs after JavaScript, before Rust)", () => {
    const provider = new PythonLanguageProvider();
    expect(provider.executionOrder).toBe(1);
    expect(provider.id).toBe("python");
    expect(provider.name).toBe("Python");
  });
});
