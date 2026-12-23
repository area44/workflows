/**
 * Focused regression tests for the Python autofix provider (`src/autofix/providers/python.ts`)
 * covering scenarios not exercised by tests/unit/providers/python/python-provider.unit.test.ts:
 *
 * - `.pyi`-only source counts as Python source → Ruff runs
 * - requirements-only project (hasProject=true, hasSource=false) → dependency installation runs,
 *   but Ruff does NOT run (no source code to lint/format)
 * - non-installable pyproject.toml (no valid [project] table, no source) → not a Python project,
 *   no installation, no Ruff
 * - uv unavailable in PATH → dependency installation fails and blocks Ruff
 *
 * Uses mocked contexts and `@actions/io`; no real Python installation or filesystem.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@actions/io");
vi.mock("@actions/exec");
import * as exec from "@actions/exec";
import * as io from "@actions/io";

import type { ExecutionEngine, ExecutionResult } from "@/autofix/engine";
import type { ExecutionTask, ProjectContext } from "@/autofix/types";

import { PythonLanguageProvider } from "@/autofix/providers/python";

function context(
  py: Omit<ProjectContext["python"], "hasWorkspace" | "capabilities">,
): ProjectContext {
  return {
    cwd: "/tmp/test",
    python: {
      hasWorkspace: false,
      capabilities: {
        dependency: { enabled: false, reason: "x" },
        format: { enabled: false, reason: "x" },
        lint: { enabled: false, reason: "x" },
      },
      ...py,
    } as ProjectContext["python"],
  } as ProjectContext;
}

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

describe("Python provider: .pyi-only source counts as Python source", () => {
  it("runs Ruff when only .pyi files exist (hasSource=true, no manifest)", async () => {
    const provider = new PythonLanguageProvider();
    const ctx = context({
      hasSource: true,
      hasProject: false,
      hasManifest: false,
      packageManager: null,
    });
    const engine = mockEngine([{ task: mockTask(), exitCode: 0, error: undefined }]);
    process.env.RUFF_SETUP_OUTCOME = "success";
    try {
      const errors = await provider.run(ctx, [mockTask()], engine);
      expect(errors).toHaveLength(0);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).toHaveBeenCalledTimes(1);
    } finally {
      delete process.env.RUFF_SETUP_OUTCOME;
    }
  });
});

describe("Python provider: requirements-only project (no source)", () => {
  it("installs dependencies but does not run Ruff when there is a project but no source", async () => {
    const provider = new PythonLanguageProvider();
    const ctx = context({
      hasSource: false,
      hasProject: true,
      hasManifest: true,
      packageManager: {
        name: "uv",
        installCommands: [{ executable: "uv", args: ["pip", "install", "-r", "requirements.txt"] }],
        execPrefix: "uv run",
        isStandalone: false,
      },
    });
    // uv is available in PATH so install succeeds. exec.exec is mocked to return 0.
    vi.spyOn(io, "which").mockResolvedValue("/usr/bin/uv");
    vi.spyOn(exec, "exec").mockResolvedValue(0);
    const engine = mockEngine([]);
    process.env.PYTHON_SETUP_OUTCOME = "success";
    try {
      const errors = await provider.run(ctx, [mockTask()], engine);
      // No source → Ruff never runs, no execution errors.
      expect(errors).toHaveLength(0);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      delete process.env.PYTHON_SETUP_OUTCOME;
    }
  });

  it("dependency installation failure blocks Ruff even for requirements-only projects", async () => {
    const provider = new PythonLanguageProvider();
    const ctx = context({
      hasSource: false,
      hasProject: true,
      hasManifest: true,
      packageManager: {
        name: "uv",
        installCommands: [{ executable: "uv", args: ["pip", "install", "-r", "requirements.txt"] }],
        execPrefix: "uv run",
        isStandalone: false,
      },
    });
    // uv NOT available in PATH → install fails.
    vi.spyOn(io, "which").mockResolvedValue("");
    const engine = mockEngine([]);
    process.env.PYTHON_SETUP_OUTCOME = "success";
    try {
      const errors = await provider.run(ctx, [mockTask()], engine);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors[0].message).toContain("uv");
      // Ruff must not run because dependency installation failed.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      delete process.env.PYTHON_SETUP_OUTCOME;
    }
  });
});

describe("Python provider: non-installable pyproject.toml", () => {
  it("does not treat a pyproject.toml without [project]/[build-system] as an installable project", async () => {
    const provider = new PythonLanguageProvider();
    // hasManifest=true but no valid installable config → hasProject=false, packageManager=null
    const ctx = context({
      hasSource: false,
      hasProject: false,
      hasManifest: true,
      packageManager: null,
    });
    const engine = mockEngine([]);
    const errors = await provider.run(ctx, [mockTask()], engine);
    // Not an installable project → no dependency installation, no Ruff.
    expect(errors).toHaveLength(0);
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(vi.mocked(engine.executeTasks)).not.toHaveBeenCalled();
  });
});
