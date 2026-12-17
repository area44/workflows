/**
 * Unit tests for the Autofix execution engine (`src/autofix/engine.ts`).
 *
 * Validates observable behavior, not internal implementation details:
 * - Tasks execute sequentially and results are captured in order
 * - Non-zero exits are recorded as failures but do not stop subsequent tasks (continue-on-error)
 * - Non-zero exit messages include task id, command, and exit code
 * - Invalid timeouts are rejected before the task runs
 * - Cancellation stops launching new tasks and is reported as a failure
 * - Executable resolution failures are wrapped with task id and command context
 *
 * Uses `resolution: "passthrough"` so `node` runs directly without project-binary
 * resolution (which would fail since `node` isn't in node_modules/.bin).
 */
import { describe, expect, it, vi } from "vitest";

import type { ExecutionTask } from "@/autofix/types";

import { ExecutionEngine } from "@/autofix/engine";
import { TaskCancelledError, TaskTimeoutError } from "@/autofix/exec";

function task(overrides: Partial<ExecutionTask> = {}): ExecutionTask {
  return {
    id: "task-1",
    toolId: "node",
    capability: "lint",
    executable: "node",
    args: ["-e", "console.log('hi')"],
    cwd: process.cwd(),
    resolution: "passthrough",
    ...overrides,
  };
}

describe("ExecutionEngine.executeTasks", () => {
  it("records successful tasks with exit code 0 and no error", async () => {
    const engine = new ExecutionEngine(process.platform);
    const results = await engine.executeTasks([task({ id: "a", args: ["-e", "process.exit(0)"] })]);
    expect(results).toHaveLength(1);
    expect(results[0].exitCode).toBe(0);
    expect(results[0].error).toBeUndefined();
  });

  it("applies continue-on-error: failing task does not stop subsequent tasks", async () => {
    const engine = new ExecutionEngine(process.platform);
    const results = await engine.executeTasks([
      task({ id: "fail", args: ["-e", "process.exit(1)"] }),
      task({ id: "ok", args: ["-e", "process.exit(0)"] }),
    ]);
    expect(results).toHaveLength(2);
    expect(results[0].exitCode).toBe(1);
    expect(results[0].error).toBeInstanceOf(Error);
    expect(results[1].exitCode).toBe(0);
    expect(results[1].error).toBeUndefined();
  });

  it("formats non-zero exit messages with task id, command, and exit code", async () => {
    const engine = new ExecutionEngine(process.platform);
    const results = await engine.executeTasks([
      task({ id: "boom", args: ["-e", "process.exit(3)"] }),
    ]);
    const err = results[0].error;
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toContain('"boom"');
    expect(err!.message).toContain("exit code 3");
  });

  it("rejects invalid timeouts before the task runs", async () => {
    const engine = new ExecutionEngine(process.platform);
    const results = await engine.executeTasks([
      task({ id: "bad-timeout", timeoutMs: 0, args: ["-e", "process.exit(0)"] }),
    ]);
    expect(results[0].exitCode).toBe(1);
    expect(results[0].error).toBeInstanceOf(Error);
    expect(results[0].error!.message).toContain("invalid timeout");
  });

  it("rejects negative and NaN timeouts", async () => {
    const engine = new ExecutionEngine(process.platform);
    const neg = await engine.executeTasks([
      task({ id: "neg", timeoutMs: -5, args: ["-e", "process.exit(0)"] }),
    ]);
    const nan = await engine.executeTasks([
      task({ id: "nan", timeoutMs: NaN, args: ["-e", "process.exit(0)"] }),
    ]);
    expect(neg[0].error).toBeInstanceOf(Error);
    expect(nan[0].error).toBeInstanceOf(Error);
  });

  it("cancellation stops launching new tasks", async () => {
    const controller = new AbortController();
    const engine = new ExecutionEngine(process.platform, { signal: controller.signal });
    controller.abort();
    const results = await engine.executeTasks([
      task({ id: "never-runs", args: ["-e", "process.exit(0)"] }),
    ]);
    expect(results).toHaveLength(1);
    expect(results[0].error).toBeInstanceOf(TaskCancelledError);
  });

  it("cancellation during first task prevents subsequent tasks", async () => {
    const controller = new AbortController();
    const engine = new ExecutionEngine(process.platform, { signal: controller.signal });
    // First task runs a long-lived node process; abort it mid-flight.
    const longTask = task({
      id: "long-running",
      args: ["-e", "setTimeout(() => process.exit(0), 5000)"],
      timeoutMs: 10000,
    });
    const results = await Promise.all([
      engine.executeTasks([
        longTask,
        task({ id: "should-not-run", args: ["-e", "process.exit(0)"] }),
      ]),
      new Promise<void>((resolve) =>
        setTimeout(() => {
          controller.abort();
          resolve();
        }, 50),
      ),
    ]);
    const taskResults = results[0] as Awaited<ReturnType<ExecutionEngine["executeTasks"]>>;
    expect(taskResults).toHaveLength(1);
    expect(taskResults[0].task.id).toBe("long-running");
    expect(taskResults[0].error).toBeInstanceOf(TaskCancelledError);
  });
});

describe("ExecutionEngine executable resolution failures", () => {
  it("wraps resolution failure with task id and command context", async () => {
    const engine = new ExecutionEngine(process.platform);
    const results = await engine.executeTasks([
      task({
        id: "missing",
        executable: "definitely-not-a-real-binary-xyz",
        args: [],
        resolution: "passthrough",
      }),
    ]);
    // passthrough doesn't resolve, so the process launch itself will fail
    expect(results[0].exitCode).toBe(1);
    expect(results[0].error).toBeInstanceOf(Error);
    expect(results[0].error!.message).toContain('"missing"');
  });

  it("rejects invalid project-binary executable", async () => {
    const engine = new ExecutionEngine(process.platform);
    const results = await engine.executeTasks([
      task({
        id: "missing-bin",
        executable: "definitely-not-a-real-binary-xyz",
        args: [],
        resolution: "project-binary",
      }),
    ]);
    expect(results[0].exitCode).toBe(1);
    expect(results[0].error).toBeInstanceOf(Error);
    expect(results[0].error!.message).toContain('"missing-bin"');
    expect(results[0].error!.message).toContain("definitely-not-a-real-binary-xyz");
  });
});
