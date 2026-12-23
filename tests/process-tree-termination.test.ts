/**
 * Process-tree termination tests (`src/autofix/exec.ts`).
 *
 * Verifies that terminating a controlled task on POSIX also terminates descendant
 * processes the tool spawned (the child is run in its own process group and the whole
 * group is signaled). On Windows the direct child is terminated only; complete descendant
 * cleanup would require Job Objects or `taskkill /T` and is not wired into this portable
 * path, so those cases are asserted as documented limitations rather than failures.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import type { ExecutionTask } from "@/autofix/types";

import { ExecutionEngine } from "@/autofix/engine";
import { TaskTimeoutError } from "@/autofix/exec";

const IS_POSIX = process.platform !== "win32";

// A parent process that records its own pid, spawns a looping grandchild that records its
// pid, then loops forever. Both live in the parent's process group.
const TREE_SOURCE = `const { spawn } = require("node:child_process");
const fs = require("node:fs");
const gcPidFile = process.argv[2];
const parentPidFile = process.argv[3];
fs.writeFileSync(parentPidFile, String(process.pid));
const gc = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
fs.writeFileSync(gcPidFile, String(gc.pid));
setInterval(() => {}, 1000);
`;

describe("process-tree termination (POSIX)", () => {
  let tempDir: string;
  const originalCwd = process.cwd();

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "process-tree-"));
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
    process.chdir(originalCwd);
  });

  const waitForExit = async (pid: number, timeoutMs = 5000): Promise<boolean> => {
    const start = Date.now();
    for (;;) {
      try {
        process.kill(pid, 0);
      } catch {
        return true;
      }
      if (Date.now() - start > timeoutMs) return false;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  it.skipIf(!IS_POSIX)(
    "terminates descendant processes when a timed-out task is killed",
    async () => {
      const gcPidFile = path.join(tempDir, "gc.pid");
      const parentPidFile = path.join(tempDir, "parent.pid");
      const fixture = path.join(tempDir, "tree.cjs");
      fs.writeFileSync(fixture, TREE_SOURCE);

      const engine = new ExecutionEngine("linux");
      const task: ExecutionTask = {
        id: "tree",
        toolId: "node",
        capability: "lint",
        executable: process.execPath,
        args: [fixture, gcPidFile, parentPidFile],
        cwd: os.tmpdir(),
        resolution: "passthrough",
        timeoutMs: 200,
      };

      const results = await engine.executeTasks([task]);

      expect(results).toHaveLength(1);
      expect(results[0].error).toBeInstanceOf(TaskTimeoutError);

      // Wait for the parent pid file, then verify the whole process group is gone.
      let parentPid: number | null = null;
      let gcPid: number | null = null;
      const start = Date.now();
      while (Date.now() - start < 3000) {
        if (fs.existsSync(parentPidFile))
          parentPid = Number(fs.readFileSync(parentPidFile, "utf8"));
        if (fs.existsSync(gcPidFile)) gcPid = Number(fs.readFileSync(gcPidFile, "utf8"));
        if (parentPid && gcPid) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      expect(parentPid).not.toBeNull();
      expect(gcPid).not.toBeNull();

      // The parent is gone.
      expect(await waitForExit(parentPid as number)).toBe(true);
      // The grandchild (a descendant in the same process group) is also gone — this is the
      // behavior that a direct-child-only termination would leave orphaned.
      expect(await waitForExit(gcPid as number)).toBe(true);
    },
  );

  it.skipIf(!IS_POSIX)("terminates descendants when a cancelled task is killed", async () => {
    const gcPidFile = path.join(tempDir, "gc2.pid");
    const parentPidFile = path.join(tempDir, "parent2.pid");
    const fixture = path.join(tempDir, "tree2.cjs");
    fs.writeFileSync(fixture, TREE_SOURCE);

    const controller = new AbortController();
    const engine = new ExecutionEngine("linux", { signal: controller.signal });
    const task: ExecutionTask = {
      id: "tree-cancel",
      toolId: "node",
      capability: "lint",
      executable: process.execPath,
      args: [fixture, gcPidFile, parentPidFile],
      cwd: os.tmpdir(),
      resolution: "passthrough",
      timeoutMs: 10000,
    };

    const runPromise = engine.executeTasks([task]);
    // Wait until the grandchild is spawned so the abort lands with the tree running.
    const start = Date.now();
    while (Date.now() - start < 3000 && !fs.existsSync(gcPidFile)) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    controller.abort();
    const results = await runPromise;

    expect(results[0].error).toBeDefined();

    let gcPid: number | null = null;
    const start2 = Date.now();
    while (Date.now() - start2 < 3000) {
      if (fs.existsSync(gcPidFile)) gcPid = Number(fs.readFileSync(gcPidFile, "utf8"));
      if (gcPid) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(gcPid).not.toBeNull();
    expect(await waitForExit(gcPid as number)).toBe(true);
  });
});
