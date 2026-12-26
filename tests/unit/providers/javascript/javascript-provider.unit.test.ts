/**
 * Unit tests for the JavaScript autofix provider (`src/autofix/providers/javascript.ts`).
 *
 * Validates observable behavior:
 * - Provider detects projects with package.json or JS source
 * - `detect` is synchronous and reads precomputed context (no filesystem re-probe)
 * - `getAdapters` returns the full adapter set with Vite+ last as default fallback
 * - `run` lifecycle: gates on JS setup outcomes, provisions tools, installs dependencies, executes tasks
 *
 * Uses mocked contexts so no real package.json, filesystem, or process is needed.
 */
import { describe, expect, it, vi } from "vitest";

import type { ExecutionEngine, ExecutionResult } from "@/autofix/engine";
import type { ExecutionTask, ProjectContext } from "@/autofix/types";

import { runLoggedCommand } from "@/autofix/exec";
import { JavaScriptLanguageProvider } from "@/autofix/providers/javascript";

vi.mock("@/autofix/exec", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/autofix/exec")>();
  return { ...actual, runLoggedCommand: vi.fn<typeof runLoggedCommand>().mockResolvedValue(0) };
});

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

  describe("run lifecycle", () => {
    function mockEngine(executeResult: ExecutionResult[]): ExecutionEngine {
      return {
        executeTasks: vi.fn<() => Promise<ExecutionResult[]>>().mockResolvedValue(executeResult),
        getSignal: () => undefined,
      } as unknown as ExecutionEngine;
    }

    function mockTask(overrides: Partial<ExecutionTask> = {}): ExecutionTask {
      return {
        id: "test-task",
        toolId: "vite-plus",
        capability: "format",
        executable: "npx",
        args: ["vite-plus", "fmt"],
        cwd: "/tmp/test",
        resolution: "passthrough",
        ...overrides,
      };
    }

    function baseContext(packageJson: Record<string, unknown> = {}): ProjectContext {
      return {
        cwd: "/tmp/test",
        javascript: {
          env: {
            hasPackageJson: true,
            packageJson,
            packageJsonError: undefined,
            packageJsonErrorType: undefined,
            packageJsonErrorCause: undefined,
            hasBunVersionFile: false,
            hasNodeVersionFile: false,
            nodeFileVersionFile: undefined,
            hasPnpmLock: false,
            hasPackageLock: true,
            hasBunLock: false,
          },
          packageManager: "npm",
          hasSource: true,
          hasManifest: true,
          hasWorkspace: false,
          capabilities: {
            dependency: { enabled: true, reason: "" },
            format: { enabled: true, reason: "" },
            lint: { enabled: true, reason: "" },
          },
        } as ProjectContext["javascript"],
      };
    }

    it("returns setup failure error when JS_SETUP_OUTCOME= failure", async () => {
      const provider = new JavaScriptLanguageProvider();
      const ctx = baseContext();
      const engine = mockEngine([]);
      // Set env var to simulate setup failure
      process.env.JS_SETUP_OUTCOME = "failure";
      try {
        const errors = await provider.run(ctx, [mockTask()], engine);
        expect(errors).toHaveLength(1);
        expect(errors[0].message).toBe("JavaScript runtime or package manager setup failed.");
      } finally {
        delete process.env.JS_SETUP_OUTCOME;
      }
    });

    it("skips tool provisioning and dependency installation when no tasks", async () => {
      const provider = new JavaScriptLanguageProvider();
      const ctx = baseContext();
      const engine = mockEngine([]);
      const errors = await provider.run(ctx, [], engine);
      expect(errors).toHaveLength(0);
      // executeTasks should not be called
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).not.toHaveBeenCalled();
      expect(vi.mocked(runLoggedCommand)).not.toHaveBeenCalled();
    });

    it("installs project dependencies when a planned task requires them", async () => {
      const provider = new JavaScriptLanguageProvider();
      const ctx = baseContext({
        name: "with-dep",
        devDependencies: { prettier: "^3.0.0" },
      });
      const task = mockTask({
        id: "prettier-format",
        toolId: "prettier",
        executable: "prettier",
        args: ["--write", "."],
        resolution: "project-binary",
      });
      const engine = mockEngine([]);

      const errors = await provider.run(ctx, [task], engine);

      expect(errors).toHaveLength(0);
      expect(vi.mocked(runLoggedCommand)).toHaveBeenCalledWith(
        "npm",
        ["install"],
        "/tmp/test",
        expect.any(Function),
        expect.objectContaining({ taskId: "npm-install" }),
      );
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).toHaveBeenCalledTimes(1);
    });

    it("does not install when tasks resolve from npx", async () => {
      const provider = new JavaScriptLanguageProvider();
      const ctx = baseContext();
      const task = mockTask({
        id: "vite-plus-fmt",
        toolId: "vite-plus",
        executable: "npx",
        args: ["--yes", "--package", "vite-plus@1.8.0", "vp", "fmt"],
      });
      const engine = mockEngine([]);

      const errors = await provider.run(ctx, [task], engine);

      expect(errors).toHaveLength(0);
      expect(vi.mocked(runLoggedCommand)).not.toHaveBeenCalled();
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).toHaveBeenCalledTimes(1);
    });

    it("executes resolved tasks and returns execution errors", async () => {
      const provider = new JavaScriptLanguageProvider();
      const ctx = baseContext();
      const task = mockTask({ id: "task-1" });
      const execError = new Error("Task failed");
      const engine = mockEngine([{ task, exitCode: 1, error: execError }]);
      const errors = await provider.run(ctx, [task], engine);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).toHaveBeenCalledTimes(1);
      expect(errors).toHaveLength(1);
      // collectErrors returns the error as-is; formatFailureMessage is applied by the engine
      // but our mock engine returns pre-formatted errors. Just verify error exists.
      expect(errors[0]).toBeInstanceOf(Error);
    });
  });
});
