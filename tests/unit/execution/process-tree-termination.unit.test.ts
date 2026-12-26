/**
 * Process-tree termination tests (`src/autofix/exec.ts`).
 *
 * Verifies that terminating a controlled task on POSIX also terminates descendant
 * processes the tool spawned (the child is run in its own process group and the whole
 * group is signaled). On Windows the direct child is terminated only; complete descendant
 * cleanup would require Job Objects or `taskkill /T` and is not wired into this portable
 * path, so those cases are asserted as documented limitations rather than failures.
 *
 * Flakiness controls:
 * - The timeout is generous (2s) and the fixture writes its grandchild PID to disk before
 *   any timeout can fire, so the test does not depend on a short startup window.
 * - "gone" is determined by `waitForExitOrZombie`, which polls until the PID can no longer
 *   be reaped. Zombies are detected via /proc/<pid>/stat on Linux and `ps -o stat=` on
 *   macOS/BSD, so a zombie is never mistaken for a live process (or vice versa).
 * - `afterEach` scans every `*.pid` file the fixture wrote (not hard-coded names) and kills
 *   the whole process group plus the direct pid, so leftovers are cleaned even when an
 *   assertion fails mid-test.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import type { ExecutionTask } from "@/autofix/types";

import { ExecutionEngine } from "@/autofix/engine";
import { TaskTimeoutError } from "@/autofix/exec";

const IS_POSIX = process.platform !== "win32";

// A parent that records its pid, spawns a looping grandchild that records its pid, then
// loops forever. Both live in the parent's process group.
const TREE_SOURCE = `const { spawn } = require("node:child_process");
const fs = require("node:fs");
const gcPidFile = process.argv[2];
const parentPidFile = process.argv[3];
fs.writeFileSync(parentPidFile, String(process.pid));
const gc = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
fs.writeFileSync(gcPidFile, String(gc.pid));
setInterval(() => {}, 1000);
`;

// Same tree, but the grandchild ignores SIGTERM so it must be reached by the escalation
// SIGKILL. The parent does NOT ignore SIGTERM, so it exits when the group is signalled
// while the grandchild is still alive — the orphan race the escalation must survive.
const IGNORE_SIGTERM_TREE_SOURCE = `const { spawn } = require("node:child_process");
const fs = require("node:fs");
const gcPidFile = process.argv[2];
const parentPidFile = process.argv[3];
fs.writeFileSync(parentPidFile, String(process.pid));
const gc = spawn(
  process.execPath,
  ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
  { stdio: "ignore" },
);
fs.writeFileSync(gcPidFile, String(gc.pid));
setInterval(() => {}, 1000);
`;

/**
 * Returns the process state string (e.g. "S", "Sl", "Z") for `pid`, or undefined when it
 * cannot be determined. Linux reads /proc/<pid>/stat; macOS/BSD use `ps -o stat=`.
 * Zombies are distinguished from running processes: a zombie still passes kill(pid, 0) but
 * is not executing.
 */
const getProcessState = (pid: number): string | undefined => {
  if (process.platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      // Format: pid (comm) state ...  — state is the char after the last ')'.
      const rp = stat.lastIndexOf(")");
      if (rp === -1) return undefined;
      return stat.slice(rp + 2, rp + 3).trim();
    } catch {
      return undefined;
    }
  }
  try {
    const state = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
    }).trim();
    return state || undefined;
  } catch {
    return undefined;
  }
};

/**
 * Polls until the process is truly dead (not killable) or a zombie. Returns "gone" when the
 * process was reaped, "zombie" when it exited but not yet reaped, or "still-running" if the
 * timeout elapsed while it remained killable and non-zombie.
 */
const waitForExitOrZombie = async (
  pid: number,
  timeoutMs = 8000,
): Promise<"gone" | "zombie" | "still-running"> => {
  const start = Date.now();
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return "gone";
    }
    const state = getProcessState(pid);
    if (state?.startsWith("Z")) return "zombie";
    if (Date.now() - start > timeoutMs) return "still-running";
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

/**
 * Returns the process group id of `pid`, or undefined when it cannot be determined.
 * Linux reads /proc/<pid>/stat; macOS/BSD use `ps -o pgid=`.
 */
const getProcessGroupId = (pid: number): number | undefined => {
  if (process.platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const rp = stat.lastIndexOf(")");
      if (rp === -1) return undefined;
      const fields = stat
        .slice(rp + 2)
        .trim()
        .split(/\s+/);
      // fields[0]=state, fields[1]=ppid, fields[2]=pgrp
      const pgrp = Number(fields[2]);
      return Number.isFinite(pgrp) ? pgrp : undefined;
    } catch {
      return undefined;
    }
  }
  try {
    const pgid = Number(
      execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).trim(),
    );
    return Number.isFinite(pgid) ? pgid : undefined;
  } catch {
    return undefined;
  }
};

describe("process-tree termination (POSIX)", () => {
  let tempDir = "";
  const originalCwd = process.cwd();

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "process-tree-"));
  });

  afterEach(() => {
    // Cleanup: kill any leftover process group members from a failed assertion. The
    // fixture writes `*.pid` files for the tree root and the grandchild; scan all of
    // them instead of hard-coding names so cleanup works regardless of what the test
    // created before it failed. Only the group leader (pgid == pid) gets a group kill;
    // every pid is also signalled directly as a fallback.
    if (tempDir && fs.existsSync(tempDir)) {
      const pidFiles = fs
        .readdirSync(tempDir)
        .filter((file) => file.endsWith(".pid"))
        .map((file) => path.join(tempDir, file));
      const pids = pidFiles
        .map((pidFile) => Number(fs.readFileSync(pidFile, "utf8").trim()))
        .filter((pid) => Number.isFinite(pid) && pid > 0);
      const groupLeaders = pids.filter((pid) => getProcessGroupId(pid) === pid);
      for (const leader of groupLeaders) {
        try {
          process.kill(-leader, "SIGKILL");
        } catch {
          // Group already gone.
        }
      }
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Process already gone.
        }
      }
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
    process.chdir(originalCwd);
  });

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
        // Generous timeout: the fixture writes gcPidFile almost immediately, and a short
        // timeout would risk firing before the grandchild is spawned on slow runners.
        timeoutMs: 2000,
      };

      const results = await engine.executeTasks([task]);

      expect(results).toHaveLength(1);
      expect(results[0].error).toBeInstanceOf(TaskTimeoutError);

      // Wait for the parent and grandchild PIDs (fixture ready), then verify the whole
      // process group is gone.
      let parentPid: number | null = null;
      let gcPid: number | null = null;
      const start = Date.now();
      while (Date.now() - start < 5000) {
        if (fs.existsSync(parentPidFile))
          parentPid = Number(fs.readFileSync(parentPidFile, "utf8"));
        if (fs.existsSync(gcPidFile)) gcPid = Number(fs.readFileSync(gcPidFile, "utf8"));
        if (parentPid && gcPid) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      expect(parentPid).not.toBeNull();
      expect(gcPid).not.toBeNull();

      // The parent is gone (or at least reaped/zombie-free).
      expect(await waitForExitOrZombie(parentPid as number)).not.toBe("still-running");
      // The grandchild (a descendant in the same process group) is also gone — this is the
      // behavior that a direct-child-only termination would leave orphaned.
      expect(await waitForExitOrZombie(gcPid as number)).not.toBe("still-running");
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
    // Wait until the grandchild is spawned (fixture ready) so the abort lands with the tree running.
    const start = Date.now();
    while (Date.now() - start < 5000 && !fs.existsSync(gcPidFile)) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    controller.abort();
    const results = await runPromise;

    expect(results[0].error).toBeDefined();

    let gcPid: number | null = null;
    const start2 = Date.now();
    while (Date.now() - start2 < 5000) {
      if (fs.existsSync(gcPidFile)) gcPid = Number(fs.readFileSync(gcPidFile, "utf8"));
      if (gcPid) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(gcPid).not.toBeNull();
    expect(await waitForExitOrZombie(gcPid as number)).not.toBe("still-running");
  });

  it.skipIf(!IS_POSIX)("SIGKILLs a grandchild that ignores SIGTERM after escalation", async () => {
    const gcPidFile = path.join(tempDir, "gc-ignore.pid");
    const parentPidFile = path.join(tempDir, "parent-ignore.pid");
    const fixture = path.join(tempDir, "ignore-sigterm.cjs");
    fs.writeFileSync(fixture, IGNORE_SIGTERM_TREE_SOURCE);

    const engine = new ExecutionEngine("linux");
    const task: ExecutionTask = {
      id: "ignore-sigterm",
      toolId: "node",
      capability: "lint",
      executable: process.execPath,
      args: [fixture, gcPidFile, parentPidFile],
      cwd: os.tmpdir(),
      resolution: "passthrough",
      // Short timeout; the engine's default grace then escalates to SIGKILL for the whole
      // group. The parent exits on SIGTERM while the grandchild ignores it, which is the
      // orphan race: the direct child's close must not settle the task early.
      timeoutMs: 1500,
    };

    const results = await engine.executeTasks([task]);

    expect(results).toHaveLength(1);
    expect(results[0].error).toBeInstanceOf(TaskTimeoutError);

    let gcPid: number | null = null;
    const start = Date.now();
    while (Date.now() - start < 5000) {
      if (fs.existsSync(gcPidFile)) gcPid = Number(fs.readFileSync(gcPidFile, "utf8"));
      if (gcPid) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(gcPid).not.toBeNull();
    // With the fix the engine only settles after the process group is gone, so this is
    // already true. Without the fix the grandchild would still be running here and this
    // would time out, reproducing the reported orphan.
    expect(await waitForExitOrZombie(gcPid as number, 5000)).not.toBe("still-running");
  });
});
