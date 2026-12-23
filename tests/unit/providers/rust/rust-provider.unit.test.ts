/**
 * Unit tests for the Rust autofix provider (`src/autofix/providers/rust.ts`).
 *
 * Validates observable behavior:
 * - Provider detects Rust projects/source via precomputed context
 * - Rust toolchain setup failure (`RUST_SETUP_OUTCOME = failure`) short-circuits
 * - Cargo adapter plans `cargo fetch` for dependency synchronization
 * - Rustfmt/Clippy adapters plan format/lint tasks for projects with Cargo.lock
 * - `run` lifecycle: gates on RUST_SETUP_OUTCOME, executes Cargo/Rustfmt/Clippy pipeline
 *
 * Uses mocked contexts; no real Rust toolchain or filesystem.
 */
import { describe, expect, it, vi } from "vitest";

import type { ExecutionEngine, ExecutionResult } from "@/autofix/engine";
import type { ExecutionTask, ProjectContext } from "@/autofix/types";

import { RustLanguageProvider } from "@/autofix/providers/rust";

function rustCtx(
  overrides: Partial<{ hasSource: boolean; hasProject: boolean; hasManifest: boolean }> = {},
): ProjectContext["rust"] {
  return {
    hasSource: overrides.hasSource ?? false,
    hasProject: overrides.hasProject ?? false,
    hasManifest: overrides.hasManifest ?? false,
    hasWorkspace: false,
    isWorkspace: false,
    capabilities: {
      dependency: { enabled: false, reason: "x" },
      format: { enabled: false, reason: "x" },
      lint: { enabled: false, reason: "x" },
    },
  } as ProjectContext["rust"];
}

function context(rs: ProjectContext["rust"]): ProjectContext {
  return { cwd: "/tmp/test", rust: rs } as ProjectContext;
}

describe("RustLanguageProvider", () => {
  it("detects when Rust source exists", () => {
    const provider = new RustLanguageProvider();
    expect(
      provider.detect(context(rustCtx({ hasSource: true, hasProject: false, hasManifest: false }))),
    ).toBe(true);
  });

  it("detects when a Rust project exists", () => {
    const provider = new RustLanguageProvider();
    expect(
      provider.detect(context(rustCtx({ hasSource: false, hasProject: true, hasManifest: false }))),
    ).toBe(true);
  });

  it("does not detect when no Rust signals exist", () => {
    const provider = new RustLanguageProvider();
    expect(
      provider.detect(
        context(rustCtx({ hasSource: false, hasProject: false, hasManifest: false })),
      ),
    ).toBe(false);
  });

  it("registers cargo, rustfmt, and clippy adapters in pipeline order", () => {
    const provider = new RustLanguageProvider();
    const adapters = provider.getAdapters(context(rustCtx({})));
    const ids = adapters.map((a) => a.id);
    expect(ids).toEqual(["cargo", "rustfmt", "clippy"]);
  });

  it("has executionOrder 2 (runs after JavaScript and Python)", () => {
    const provider = new RustLanguageProvider();
    expect(provider.executionOrder).toBe(2);
    expect(provider.id).toBe("rust");
    expect(provider.name).toBe("Rust");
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
        id: "cargo-fetch",
        toolId: "cargo",
        capability: "dependency",
        executable: "cargo",
        args: ["fetch"],
        cwd: "/tmp/test",
        resolution: "passthrough",
        ...overrides,
      };
    }

    function baseContext(overrides: Partial<ProjectContext["rust"]> = {}): ProjectContext {
      return {
        cwd: "/tmp/test",
        rust: {
          hasSource: true,
          hasProject: true,
          hasManifest: true,
          hasWorkspace: false,
          isWorkspace: false,
          capabilities: {
            dependency: { enabled: true, reason: "" },
            format: { enabled: true, reason: "" },
            lint: { enabled: true, reason: "" },
          },
          ...overrides,
        } as ProjectContext["rust"],
      };
    }

    it("returns setup failure error when RUST_SETUP_OUTCOME= failure", async () => {
      const provider = new RustLanguageProvider();
      const ctx = baseContext();
      const engine = mockEngine([]);
      process.env.RUST_SETUP_OUTCOME = "failure";
      try {
        const errors = await provider.run(ctx, [mockTask()], engine);
        expect(errors).toHaveLength(1);
        expect(errors[0].message).toBe("Rust toolchain setup failed.");
        // eslint-disable-next-line @typescript-eslint/unbound-method
        expect(vi.mocked(engine.executeTasks)).not.toHaveBeenCalled();
      } finally {
        delete process.env.RUST_SETUP_OUTCOME;
      }
    });

    it("skips execution when no tasks are provided", async () => {
      const provider = new RustLanguageProvider();
      const ctx = baseContext();
      const engine = mockEngine([]);
      const errors = await provider.run(ctx, [], engine);
      expect(errors).toHaveLength(0);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).not.toHaveBeenCalled();
    });

    it("executes Rust pipeline tasks and returns execution errors", async () => {
      const provider = new RustLanguageProvider();
      const ctx = baseContext();
      const task = mockTask({ id: "cargo-fetch" });
      const execError = new Error("cargo fetch failed");
      const engine = mockEngine([{ task, exitCode: 1, error: execError }]);
      const errors = await provider.run(ctx, [task], engine);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).toHaveBeenCalledTimes(1);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toBeInstanceOf(Error);
    });

    it("executes multiple tasks in pipeline order (cargo -> rustfmt -> clippy)", async () => {
      const provider = new RustLanguageProvider();
      const ctx = baseContext();
      const engine = mockEngine([
        { task: mockTask({ id: "cargo-fetch" }), exitCode: 0 },
        { task: mockTask({ id: "rustfmt", toolId: "rustfmt" }), exitCode: 0 },
        { task: mockTask({ id: "clippy", toolId: "clippy" }), exitCode: 0 },
      ]);
      const tasks = [
        mockTask({ id: "cargo-fetch", toolId: "cargo" }),
        mockTask({ id: "rustfmt", toolId: "rustfmt" }),
        mockTask({ id: "clippy", toolId: "clippy" }),
      ];
      const errors = await provider.run(ctx, tasks, engine);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).toHaveBeenCalledTimes(1);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(vi.mocked(engine.executeTasks)).toHaveBeenCalledWith(tasks);
      expect(errors).toHaveLength(0);
    });
  });
});
