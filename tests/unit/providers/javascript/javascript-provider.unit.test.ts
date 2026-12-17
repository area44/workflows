/**
 * Unit tests for the JavaScript autofix provider (`src/autofix/providers/javascript.ts`).
 *
 * Validates observable behavior:
 * - Provider detects projects with package.json or JS source
 * - `detect` is synchronous and reads precomputed context (no filesystem re-probe)
 * - `getAdapters` returns the full adapter set with Vite+ last as default fallback
 *
 * Uses mocked contexts so no real package.json, filesystem, or process is needed.
 */
import { describe, expect, it } from "vitest";

import type { ProjectContext } from "@/autofix/types";

import { JavaScriptLanguageProvider } from "@/autofix/providers/javascript";

function jsEnv(
  overrides: { hasPackageJson: boolean; hasSource: boolean } = {
    hasPackageJson: false,
    hasSource: false,
  },
): ProjectContext["javascript"] {
  return {
    env: {
      hasPackageJson: overrides.hasPackageJson,
      packageJson: undefined,
      packageJsonError: undefined,
      packageJsonErrorType: undefined,
      packageJsonErrorCause: undefined,
      hasBunVersionFile: false,
      hasNodeVersionFile: false,
      nodeFileVersionFile: undefined,
      hasPnpmLock: false,
      hasPackageLock: false,
      hasBunLock: false,
    },
    packageManager: "npm",
    hasSource: overrides.hasSource,
    hasManifest: overrides.hasPackageJson,
    hasWorkspace: false,
    capabilities: {
      dependency: { enabled: false, reason: "x" },
      format: { enabled: false, reason: "x" },
      lint: { enabled: false, reason: "x" },
    },
  } as ProjectContext["javascript"];
}

function context(js: ProjectContext["javascript"]): ProjectContext {
  return { cwd: "/tmp/test", javascript: js } as ProjectContext;
}

describe("JavaScriptLanguageProvider", () => {
  it("detects when package.json exists", () => {
    const provider = new JavaScriptLanguageProvider();
    expect(provider.detect(context(jsEnv({ hasPackageJson: true, hasSource: false })))).toBe(true);
  });

  it("detects when JS source exists without package.json", () => {
    const provider = new JavaScriptLanguageProvider();
    expect(provider.detect(context(jsEnv({ hasPackageJson: false, hasSource: true })))).toBe(true);
  });

  it("does not detect when neither package.json nor source exists", () => {
    const provider = new JavaScriptLanguageProvider();
    expect(provider.detect(context(jsEnv({ hasPackageJson: false, hasSource: false })))).toBe(
      false,
    );
  });

  it("registers adapters in the expected order with Vite+ last as default fallback", () => {
    const provider = new JavaScriptLanguageProvider();
    const adapters = provider.getAdapters(
      context(jsEnv({ hasPackageJson: true, hasSource: true })),
    );
    const ids = adapters.map((a) => a.id);
    expect(ids).toContain("npm-scripts");
    expect(ids).toContain("biome");
    expect(ids).toContain("oxfmt");
    expect(ids).toContain("prettier");
    expect(ids).toContain("oxlint");
    expect(ids).toContain("eslint");
    // Vite+ is the default fallback and must be last.
    expect(ids[ids.length - 1]).toBe("vite-plus");
  });

  it("has executionOrder 0 (runs before Python and Rust)", () => {
    const provider = new JavaScriptLanguageProvider();
    expect(provider.executionOrder).toBe(0);
    expect(provider.id).toBe("javascript");
    expect(provider.name).toBe("JavaScript/TypeScript");
  });
});
