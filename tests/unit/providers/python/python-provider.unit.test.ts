/**
 * Unit tests for the Python autofix provider (`src/autofix/providers/python.ts`).
 *
 * Validates observable behavior:
 * - Provider detects Python projects/source via precomputed context
 * - Dependency installation is gated on `isPythonProject`
 * - Ruff setup failure (`RUFF_SETUP_OUTCOME = failure`) short-circuits Ruff execution
 * - Dependency failure blocks Ruff (early return)
 * - Ruff tasks run only when Python source exists
 * - `run` lifecycle: installs dependencies, gates on setup outcomes, executes Ruff tasks
 *
 * Uses mocked contexts; no real Python installation or filesystem.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@actions/io");
import * as io from "@actions/io";

import type { ExecutionEngine, ExecutionResult } from "@/autofix/engine";
import type { ExecutionTask, ProjectContext } from "@/autofix/types";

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

  describe("run lifecycle", () => {
    function mockEngine(executeResult: ExecutionResult[]): ExecutionEngine {
      return {
        executeTasks: vi.fn<() => Promise<ExecutionResult[]>>().mockResolvedValue(executeResult),
        getSignal: () => undefined,
      } as unknown as ExecutionEngine;
    }

    function mockTask(overrides: Partial<ExecutionTask> = {}): ExecutionTask {
      return {
        id: "ruff-format",
        toolId: "ruff",
        capability: "format",
        executable: "ruff",
        args: ["format"],
        cwd: "/tmp/test",
        resolution: "passthrough",
        ...overrides,
      };
    }

    function baseContext(overrides: Partial<ProjectContext["python"]> = {}): ProjectContext {
      return {
        cwd: "/tmp/test",
        python: {
          hasSource: true,
          hasProject: true,
          hasManifest: true,
          hasWorkspace: false,
          packageManager: { name: "uv", installCommands: [], execPrefix: "" },
          capabilities: {
            dependency: { enabled: true, reason: "" },
            format: { enabled: true, reason: "" },
            lint: { enabled: true, reason: "" },
          },
          ...overrides,
        } as ProjectContext["python"],
      };
    }

    function projectContext(overrides: Partial<ProjectContext["python"]> = {}): ProjectContext {
      return baseContext({
        hasProject: true,
        hasManifest: true,
        // Use isStandalone: true to skip PATH binary check even with installCommands
        packageManager: { name: "uv", installCommands: [], execPrefix: "", isStandalone: true },
        ...overrides,
      });
    }

    function sourceOnlyContext(overrides: Partial<ProjectContext["python"]> = {}): ProjectContext {
      return baseContext({
        hasProject: false,
        hasManifest: false,
        packageManager: null,
        ...overrides,
      });
    }

    it("returns setup failure error when PYTHON_SETUP_OUTCOME= failure and is Python project", async () => {
      const provider = new PythonLanguageProvider();
      const ctx = projectContext();
      const engine = mockEngine([]);
      process.env.PYTHON_SETUP_OUTCOME = "failure";
      try {
        const errors = await provider.run(ctx, [], engine);
        expect(errors).toHaveLength(1);
        expect(errors[0].message).toBe("Python runtime or package manager setup failed.");
      } finally {
        delete process.env.PYTHON_SETUP_OUTCOME;
      }
    });

    it("returns Ruff setup failure and skips Ruff execution when RUFF_SETUP_OUTCOME= failure", async () => {
      const provider = new PythonLanguageProvider();
      // Use source-only project (no project manifest) so dependency installation is skipped
      const ctx = sourceOnlyContext({ hasSource: true });
      const engine = mockEngine([]);
      process.env.RUFF_SETUP_OUTCOME = "failure";
      try {
        const errors = await provider.run(ctx, [mockTask()], engine);
        expect(errors).toHaveLength(1);
        expect(errors[0].message).toBe("Ruff setup failed.");
        // eslint-disable-next-line @typescript-eslint/unbound-method
        expect(vi.mocked(engine.executeTasks)).not.toHaveBeenCalled();
      } finally {
        delete process.env.RUFF_SETUP_OUTCOME;
      }
    });

    it("dependency installation failure blocks Ruff execution (early return)", async () => {
      const provider = new PythonLanguageProvider();
      // Use a project with install commands that will fail
      const ctx = projectContext({
        packageManager: {
          name: "uv",
          installCommands: [{ executable: "uv", args: ["sync"] }],
          execPrefix: "",
          isStandalone: false,
        },
      });
      const engine = mockEngine([]);
      process.env.PYTHON_SETUP_OUTCOME = "success";
      // Mock io.which to simulate uv not being available in PATH
      const whichSpy = vi.spyOn(io, "which").mockResolvedValue("");
      try {
        const errors = await provider.run(ctx, [mockTask()], engine);
        // Should have dependency error and NOT execute Ruff tasks
        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].message).toContain("uv");
        // eslint-disable-next-line @typescript-eslint/unbound-method
        expect(vi.mocked(engine.executeTasks)).not.toHaveBeenCalled();
      } finally {
        whichSpy.mockRestore();
        delete process.env.PYTHON_SETUP_OUTCOME;
      }
    });

    it("does not install dependencies when no tasks are planned", async () => {
      const provider = new PythonLanguageProvider();
      const ctx = projectContext({
        packageManager: {
          name: "uv",
          installCommands: [{ executable: "uv", args: ["sync"] }],
          execPrefix: "",
          isStandalone: false,
        },
      });
      const engine = mockEngine([]);
      const whichSpy = vi.spyOn(io, "which").mockResolvedValue("");

      try {
        const errors = await provider.run(ctx, [], engine);
        expect(errors).toEqual([]);
        // eslint-disable-next-line @typescript-eslint/unbound-method
        expect(vi.mocked(engine.executeTasks)).not.toHaveBeenCalled();
        expect(whichSpy).not.toHaveBeenCalled();
      } finally {
        whichSpy.mockRestore();
      }
    });

    it("skips Ruff when no Python source code exists (hasSource=false)", async () => {
      const provider = new PythonLanguageProvider();
      const ctx = projectContext({ hasSource: false });
      const engine = mockEngine([]);
      const errors = await provider.run(ctx, [mockTask()], engine);
      // No source code -> no Ruff execution
      expect(errors).toHaveLength(0);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).not.toHaveBeenCalled();
    });

    it("executes Ruff tasks and returns execution errors when source exists and setup succeeds", async () => {
      const provider = new PythonLanguageProvider();
      // Source-only project (no project manifest) so dependency installation is skipped
      const ctx = sourceOnlyContext({ hasSource: true });
      const task = mockTask({ id: "ruff-format" });
      const execError = new Error("Ruff format failed");
      const engine = mockEngine([{ task, exitCode: 1, error: execError }]);
      process.env.RUFF_SETUP_OUTCOME = "success";
      try {
        const errors = await provider.run(ctx, [task], engine);
        // eslint-disable-next-line @typescript-eslint/unbound-method
        expect(vi.mocked(engine.executeTasks)).toHaveBeenCalledTimes(1);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toBeInstanceOf(Error);
      } finally {
        delete process.env.RUFF_SETUP_OUTCOME;
      }
    });
  });
});
