import * as core from "@actions/core";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vite-plus/test";

import type { ExecutionTask } from "@/autofix/types";

import { ExecutionEngine } from "@/autofix/engine";
import {
  runControlledCommand,
  runLoggedCommand,
  TaskTerminationError,
  TaskTimeoutError,
} from "@/autofix/exec";

// The controlled runner is exercised with a fake child so the "forced kill could not be
// delivered" branch is deterministic: a real process almost always accepts SIGKILL, so this
// failure mode cannot be provoked portably with a real child.
vi.mock("node:child_process", () => ({
  spawn: vi.fn<(...args: unknown[]) => unknown>(() => {
    throw new Error("spawn not configured");
  }),
}));
vi.mock("@actions/core");

const mockedSpawn = vi.mocked(spawn);

interface FakeChild extends EventEmitter {
  exitCode: number | null;
  kill: Mock<() => boolean>;
}

function makeChild(overrides: Partial<FakeChild> = {}): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.exitCode = null;
  child.kill = vi.fn<() => boolean>(() => true);
  Object.assign(child, overrides);
  return child;
}

const passthrough = (): string => "node";

describe("controlled run termination failure", () => {
  beforeEach(() => {
    mockedSpawn.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports termination-failed (not a clean timeout) when the forced kill returns false", async () => {
    const child = makeChild({ kill: vi.fn<() => boolean>(() => false) });
    mockedSpawn.mockReturnValue(child as never);

    const result = await runControlledCommand("node", ["loop"], process.cwd(), passthrough, {
      timeoutMs: 20,
      terminationGraceMs: 20,
    });

    expect(result).toMatchObject({ kind: "termination-failed", cause: "timeout" });
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  });

  it("reports termination-failed when the forced kill throws", async () => {
    const child = makeChild({
      kill: vi.fn<() => boolean>(() => {
        throw new Error("EPERM");
      }),
    });
    mockedSpawn.mockReturnValue(child as never);

    const result = await runControlledCommand("node", ["loop"], process.cwd(), passthrough, {
      timeoutMs: 20,
      terminationGraceMs: 20,
    });

    expect(result.kind).toBe("termination-failed");
  });

  it("still reports a clean timeout when the forced kill is delivered and close fires", async () => {
    const child = makeChild();
    child.kill = vi.fn<() => boolean>(() => {
      setTimeout(() => child.emit("close", 1), 0);
      return true;
    });
    mockedSpawn.mockReturnValue(child as never);

    const result = await runControlledCommand("node", ["loop"], process.cwd(), passthrough, {
      timeoutMs: 20,
      terminationGraceMs: 20,
    });

    expect(result).toMatchObject({ kind: "timeout", exitCode: 1 });
  });

  it("preserves a cancellation cause when a cancelled process cannot be terminated", async () => {
    const child = makeChild({ kill: vi.fn<() => boolean>(() => false) });
    mockedSpawn.mockReturnValue(child as never);
    const controller = new AbortController();

    const promise = runControlledCommand("node", ["loop"], process.cwd(), passthrough, {
      signal: controller.signal,
      terminationGraceMs: 20,
    });
    // Let the spawn happen and the abort listener attach before cancelling.
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();

    const result = await promise;

    expect(result).toMatchObject({ kind: "termination-failed", cause: "cancelled" });
  });

  it("runLoggedCommand throws TaskTerminationError when a cancelled command cannot be terminated", async () => {
    const child = makeChild({ kill: vi.fn<() => boolean>(() => false) });
    mockedSpawn.mockReturnValue(child as never);
    const controller = new AbortController();

    const promise = runLoggedCommand("npm", ["install"], process.cwd(), passthrough, {
      signal: controller.signal,
      taskId: "npm-install",
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();

    await expect(promise).rejects.toBeInstanceOf(TaskTerminationError);
  });

  it("does not log Executing: or spawn when the signal aborts during resolution", async () => {
    const controller = new AbortController();
    const result = await runControlledCommand(
      "node",
      ["loop"],
      process.cwd(),
      () => {
        // Abort while the (async) executable resolution is in flight.
        controller.abort();
        return "node";
      },
      { signal: controller.signal },
    );

    expect(result).toMatchObject({ kind: "cancelled" });
    expect(core.info).not.toHaveBeenCalledWith(expect.stringContaining("Executing:"));
    expect(mockedSpawn).not.toHaveBeenCalled();
  });

  it("engine surfaces termination-failed as TaskTerminationError (timeout cause continues)", async () => {
    const child = makeChild({ kill: vi.fn<() => boolean>(() => false) });
    mockedSpawn.mockReturnValue(child as never);
    const engine = new ExecutionEngine("linux");
    const task: ExecutionTask = {
      id: "stuck",
      toolId: "tool",
      capability: "lint",
      executable: "node",
      args: ["loop"],
      cwd: process.cwd(),
      mode: "fix",
      resolution: "passthrough",
      timeoutMs: 20,
    };

    const results = await engine.executeTasks([task]);

    expect(results).toHaveLength(1);
    expect(results[0].error).toBeInstanceOf(TaskTerminationError);
    expect(results[0].error).not.toBeInstanceOf(TaskTimeoutError);
    expect(results[0].exitCode).not.toBe(0);
  });
});


