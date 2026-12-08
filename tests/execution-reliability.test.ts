import * as core from "@actions/core";
import * as exec from "@actions/exec";
import * as io from "@actions/io";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ExecutionTask, LanguageProvider } from "@/autofix/types";

import { disabledCapabilities } from "@/autofix/capabilities";
import { ExecutionEngine } from "@/autofix/engine";
import {
  collectErrors,
  DEFAULT_TERMINATION_GRACE_MS,
  isCancellation,
  isCancellationOutcome,
  runControlledCommand,
  TaskCancelledError,
  TaskTerminationError,
  TaskTimeoutError,
  validateTaskTimeout,
} from "@/autofix/exec";
import { run } from "@/autofix/index";
import {
  installAndExecuteJsTasks,
  JavaScriptLanguageProvider,
} from "@/autofix/providers/javascript";
import { installPythonDependencies, PythonLanguageProvider } from "@/autofix/providers/python";
import { defaultRegistry } from "@/autofix/registry";
import { inspectJsProjectEnvironment } from "@/javascript-env";

vi.mock("@actions/core");
vi.mock("@actions/exec");
vi.mock("@actions/io");

/**
 * Failure-path and execution reliability coverage for the sequential execution
 * engine. These tests pin the intended execution policy (sequential, continue-on-error,
 * aggregate at the end) and assert that every failure path produces an error message with
 * enough context to identify the failing task and command.
 */
describe("ExecutionEngine failure-path reliability", () => {
  let tempDir: string;

  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.mocked(exec.exec).mockReset();
    vi.mocked(exec.exec).mockResolvedValue(0);
    // Default: nothing is on PATH and no local bin exists, so resolution fails unless a test
    // opts in. Individual tests override io.which as needed.
    vi.spyOn(io, "which").mockResolvedValue("");
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "exec-reliability-"));
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    if (fs.existsSync(tempDir)) {
      // maxRetries handles transient Windows locks (e.g. handle release lag after a child exits).
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  function makeTask(overrides: Partial<ExecutionTask> = {}): ExecutionTask {
    return {
      id: "task-1",
      toolId: "tool",
      capability: "lint",
      executable: "tool",
      args: ["fix", "."],
      cwd: tempDir,
      mode: "fix",
      resolution: "passthrough",
      ...overrides,
    };
  }

  describe("executable resolution failures", () => {
    it("wraps a project-binary resolution failure with task id, command, and the original message", async () => {
      const engine = new ExecutionEngine("linux");
      const task = makeTask({
        id: "prettier-format",
        toolId: "prettier",
        toolName: "Prettier",
        requiredPackage: "prettier",
        executable: "prettier",
        args: ["--write", "."],
        resolution: "project-binary",
      });

      const results = await engine.executeTasks([task]);

      expect(results).toHaveLength(1);
      expect(results[0].exitCode).toBe(1);
      expect(results[0].error).toBeInstanceOf(Error);
      // Task + command context is present, and the actionable resolution text is preserved.
      expect(results[0].error?.message).toMatch(
        /^Task "prettier-format" \(prettier --write \.\) could not be executed: Configured tool "Prettier" could not run: executable "prettier" is not available in node_modules\/\.bin or PATH\. Please install "prettier" in project dependencies\.$/,
      );
      // Resolution failed before logging, so no misleading "Executing:" line is emitted.
      expect(core.info).not.toHaveBeenCalledWith(expect.stringContaining("Executing:"));
      expect(exec.exec).not.toHaveBeenCalled();
    });

    it("wraps a path-resolution failure with task id, command, and the original message", async () => {
      const engine = new ExecutionEngine("linux");
      const task = makeTask({
        id: "ruff-lint-fix",
        toolId: "ruff",
        executable: "ruff",
        args: ["check", "--fix", "."],
        resolution: "path",
      });

      const results = await engine.executeTasks([task]);

      expect(results[0].exitCode).toBe(1);
      expect(results[0].error?.message).toMatch(
        /^Task "ruff-lint-fix" \(ruff check --fix \.\) could not be executed: Required binary 'ruff' is not available in PATH\.$/,
      );
      expect(exec.exec).not.toHaveBeenCalled();
    });

    it("quotes arguments containing whitespace in the wrapped resolution error", async () => {
      const engine = new ExecutionEngine("linux");
      const task = makeTask({
        id: "fmt",
        executable: "tool",
        args: ["a b"],
        resolution: "path",
      });

      const results = await engine.executeTasks([task]);

      expect(results[0].error?.message).toContain(
        "Task \"fmt\" (tool 'a b') could not be executed: Required binary 'tool' is not available in PATH.",
      );
    });
  });

  describe("non-zero process exit codes", () => {
    it("reports the default failure message with task id, command, and exit code", async () => {
      vi.mocked(exec.exec).mockResolvedValue(2);
      const engine = new ExecutionEngine("linux");
      const task = makeTask({ id: "lint", executable: "eslint", args: ["--fix", "."] });

      const results = await engine.executeTasks([task]);

      expect(results).toHaveLength(1);
      expect(results[0].exitCode).toBe(2);
      expect(results[0].error?.message).toBe(
        'Task "lint" (eslint --fix .) failed with exit code 2.',
      );
      // A non-zero exit is a normal completion (the process launched), so Executing: is logged.
      expect(core.info).toHaveBeenCalledWith("Executing: eslint --fix .");
    });

    it("prefixes a task's custom formatFailure message with the task id", async () => {
      vi.mocked(exec.exec).mockResolvedValue(1);
      const engine = new ExecutionEngine("linux");
      const task = makeTask({
        id: "ruff-format",
        toolId: "ruff",
        executable: "ruff",
        args: ["format", "."],
        resolution: "path",
        formatFailure: (displayCmd) =>
          `Ruff command "${displayCmd}" failed. Check Python and Ruff configuration.`,
      });
      vi.mocked(io.which).mockResolvedValue("/usr/bin/ruff");

      const results = await engine.executeTasks([task]);

      expect(results[0].exitCode).toBe(1);
      // Task id is present for context; the adapter's actionable text is preserved and the
      // command is not duplicated.
      expect(results[0].error?.message).toBe(
        'Task "ruff-format": Ruff command "ruff format ." failed. Check Python and Ruff configuration.',
      );
      expect(results[0].error?.message.match(/ruff format/g)).toHaveLength(1);
    });

    it("records exit code 0 with no error on success", async () => {
      vi.mocked(exec.exec).mockResolvedValue(0);
      const engine = new ExecutionEngine("linux");
      const task = makeTask();

      const results = await engine.executeTasks([task]);

      expect(results).toHaveLength(1);
      expect(results[0].exitCode).toBe(0);
      expect(results[0].error).toBeUndefined();
      expect(collectErrors(results)).toEqual([]);
    });
  });

  describe("process launch failures", () => {
    it("wraps a launch rejection with task id, command, and the original error", async () => {
      vi.mocked(exec.exec).mockRejectedValue(new Error("Unable to locate executable file: tool"));
      const engine = new ExecutionEngine("linux");
      const task = makeTask({ id: "assist", executable: "custom-tool", args: ["--run"] });

      const results = await engine.executeTasks([task]);

      expect(results[0].exitCode).toBe(1);
      expect(results[0].error?.message).toBe(
        'Task "assist" (custom-tool --run) could not be executed: Unable to locate executable file: tool',
      );
      // Resolution succeeded (passthrough), so the command was attempted and logged.
      expect(core.info).toHaveBeenCalledWith("Executing: custom-tool --run");
    });

    it("normalizes a non-Error rejection value into an Error with task context", async () => {
      vi.mocked(exec.exec).mockRejectedValue("boom");
      const engine = new ExecutionEngine("linux");
      const task = makeTask({ id: "weird", executable: "tool", args: [] });

      const results = await engine.executeTasks([task]);

      expect(results[0].error).toBeInstanceOf(Error);
      expect(results[0].error?.message).toBe('Task "weird" (tool) could not be executed: boom');
    });
  });

  describe("multiple task failures and execution policy", () => {
    it("aggregates every failure in order without losing error information", async () => {
      vi.mocked(exec.exec)
        .mockResolvedValueOnce(1) // task-1: non-zero exit
        .mockResolvedValueOnce(0) // task-2: success
        .mockRejectedValueOnce(new Error("spawn failed")); // task-3: launch failure
      const engine = new ExecutionEngine("linux");

      const tasks = [
        makeTask({ id: "task-1", executable: "a", args: ["run"] }),
        makeTask({ id: "task-2", executable: "b", args: ["run"] }),
        makeTask({ id: "task-3", executable: "c", args: ["run"] }),
      ];

      const results = await engine.executeTasks(tasks);
      const errors = collectErrors(results);

      expect(results).toHaveLength(3);
      expect(errors).toHaveLength(2);
      expect(errors[0].message).toBe('Task "task-1" (a run) failed with exit code 1.');
      expect(errors[1].message).toBe('Task "task-3" (c run) could not be executed: spawn failed');
    });

    it("continues executing subsequent tasks after a task fails (continue-on-error policy)", async () => {
      vi.mocked(exec.exec)
        .mockResolvedValueOnce(1) // task-1 fails
        .mockResolvedValueOnce(0) // task-2 still runs
        .mockResolvedValueOnce(0); // task-3 still runs
      const engine = new ExecutionEngine("linux");

      const tasks = [
        makeTask({ id: "task-1", executable: "a", args: ["run"] }),
        makeTask({ id: "task-2", executable: "b", args: ["run"] }),
        makeTask({ id: "task-3", executable: "c", args: ["run"] }),
      ];

      const results = await engine.executeTasks(tasks);

      // Every task executed exactly once, in order, despite the first one failing.
      expect(exec.exec).toHaveBeenCalledTimes(3);
      expect(exec.exec).toHaveBeenNthCalledWith(
        1,
        "a",
        ["run"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenNthCalledWith(
        2,
        "b",
        ["run"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenNthCalledWith(
        3,
        "c",
        ["run"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(results.map((r) => r.exitCode)).toEqual([1, 0, 0]);
      expect(collectErrors(results)).toHaveLength(1);
    });

    it("continues executing subsequent tasks after a resolution failure", async () => {
      vi.spyOn(io, "which").mockResolvedValue("");
      const engine = new ExecutionEngine("linux");

      const tasks = [
        makeTask({ id: "missing", executable: "missing", args: ["x"], resolution: "path" }),
        makeTask({ id: "present", executable: "present", args: ["y"], resolution: "passthrough" }),
      ];

      const results = await engine.executeTasks(tasks);

      // The second task still ran even though the first could not resolve.
      expect(exec.exec).toHaveBeenCalledTimes(1);
      expect(exec.exec).toHaveBeenCalledWith(
        "present",
        ["y"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(results.map((r) => r.exitCode)).toEqual([1, 0]);
      expect(collectErrors(results)).toHaveLength(1);
    });

    it("returns an empty result set for an empty task list", async () => {
      const engine = new ExecutionEngine("linux");
      const results = await engine.executeTasks([]);
      expect(results).toEqual([]);
      expect(exec.exec).not.toHaveBeenCalled();
    });
  });

  // --- Timeout & cancellation fixtures -------------------------------------------------------
  // A real child process (node running a tiny CJS script) so tests assert actual process
  // termination rather than only that a promise rejected. The script writes its PID to a file
  // on start and then either loops forever, exits with a code, or sleeps then exits.
  const FIXTURE_SOURCE = `const fs = require("node:fs");
const mode = process.argv[2] || "exit:0";
const out = process.argv[3];
const events = process.argv[4];
const mark = (m) => { if (events) { try { fs.appendFileSync(events, m + "\\n"); } catch {} } };
if (out) { try { fs.writeFileSync(out, String(process.pid)); } catch {} }
mark(mode + ":start");
if (mode === "loop") { setInterval(() => {}, 1000); return; }
if (mode === "ignore-term") { process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); return; }
if (mode === "slow-die") { process.on("SIGTERM", () => { setTimeout(() => { mark("slow-die:term"); process.exit(1); }, 150); }); setInterval(() => {}, 1000); return; }
if (mode.startsWith("exit:")) { setTimeout(() => process.exit(Number(mode.slice(5)) || 0), 15); return; }
if (mode.startsWith("sleep:")) { setTimeout(() => process.exit(0), Number(mode.slice(6)) || 0); return; }
process.exit(0);
`;

  const writeFixture = (): string => {
    const fixturePath = path.join(tempDir, "fixture.cjs");
    fs.writeFileSync(fixturePath, FIXTURE_SOURCE);
    return fixturePath;
  };

  const procTask = (
    mode: string,
    pidFile: string,
    overrides: Partial<ExecutionTask> = {},
  ): ExecutionTask =>
    makeTask({
      id: "proc",
      executable: process.execPath,
      args: [writeFixture(), mode, pidFile],
      // Run in a stable directory (not the per-test temp dir) so the child's cwd never locks
      // the directory the test removes in afterEach on Windows.
      cwd: os.tmpdir(),
      ...overrides,
    });

  const readPid = (pidFile: string): number | null => {
    if (!fs.existsSync(pidFile)) {
      return null;
    }
    const value = Number.parseInt(fs.readFileSync(pidFile, "utf8").trim(), 10);
    return Number.isNaN(value) ? null : value;
  };

  // Resolves once the child has written its PID (i.e. it has actually started), so a subsequent
  // abort is guaranteed to land while the process is running rather than racing node startup.
  const waitForPid = async (pidFile: string, timeoutMs = 3000): Promise<number> => {
    const start = Date.now();
    for (;;) {
      const pid = readPid(pidFile);
      if (pid !== null) {
        return pid;
      }
      if (Date.now() - start > timeoutMs) {
        throw new Error("child process did not write its pid in time");
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  // Polls until the process is gone (process.kill(pid, 0) throws ESRCH once reaped).
  const waitForExit = async (pid: number, timeoutMs = 3000): Promise<boolean> => {
    const start = Date.now();
    for (;;) {
      try {
        process.kill(pid, 0);
      } catch {
        return true;
      }
      if (Date.now() - start > timeoutMs) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  describe("per-task timeout", () => {
    it("terminates a task that exceeds its timeout and reports a TaskTimeoutError", async () => {
      const pidFile = path.join(tempDir, "pid-timeout.txt");
      const engine = new ExecutionEngine("linux");
      const task = procTask("loop", pidFile, { id: "looper", timeoutMs: 300 });

      const results = await engine.executeTasks([task]);

      expect(results).toHaveLength(1);
      expect(results[0].error).toBeInstanceOf(TaskTimeoutError);
      expect(results[0].error?.message).toContain('Task "looper"');
      expect(results[0].error?.message).toContain("timed out after 300ms.");
      // The actual child process must be gone, not merely abandoned.
      const pid = readPid(pidFile);
      expect(pid).not.toBeNull();
      expect(await waitForExit(pid as number)).toBe(true);
      // The timed-out task is never reported as successful.
      expect(results[0].exitCode).not.toBe(0);
    });

    it("succeeds when the task completes before its timeout", async () => {
      const pidFile = path.join(tempDir, "pid-fast.txt");
      const engine = new ExecutionEngine("linux");
      const task = procTask("exit:0", pidFile, { id: "fast", timeoutMs: 5000 });

      const results = await engine.executeTasks([task]);

      expect(results[0].error).toBeUndefined();
      expect(results[0].exitCode).toBe(0);
      expect(collectErrors(results)).toEqual([]);
    });

    it("runs a task without a timeout to completion via the controlled path", async () => {
      const pidFile = path.join(tempDir, "pid-notimeout.txt");
      // A signal forces the controlled path; absence of timeoutMs must not impose one.
      const engine = new ExecutionEngine("linux", { signal: new AbortController().signal });
      const task = procTask("exit:0", pidFile, { id: "no-timeout" });

      const results = await engine.executeTasks([task]);

      expect(results[0].error).toBeUndefined();
      expect(results[0].exitCode).toBe(0);
    });

    it("preserves the default (exec.exec) path when no timeout or signal is configured", async () => {
      const pidFile = path.join(tempDir, "pid-default.txt");
      const engine = new ExecutionEngine("linux");
      const task = procTask("loop", pidFile, { id: "default-path" });

      const results = await engine.executeTasks([task]);

      // The mocked exec.exec resolves 0; the real fixture is never spawned.
      expect(results[0].exitCode).toBe(0);
      expect(exec.exec).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(pidFile)).toBe(false);
    });

    it("continues with subsequent tasks after a timeout (continue-on-error)", async () => {
      const pidFile = path.join(tempDir, "pid-timeout-then-next.txt");
      vi.mocked(exec.exec).mockReset();
      vi.mocked(exec.exec).mockResolvedValue(0);
      const engine = new ExecutionEngine("linux");
      const tasks = [
        procTask("loop", pidFile, { id: "slow", timeoutMs: 150 }),
        makeTask({ id: "next", executable: "next-tool", args: ["run"] }),
      ];

      const results = await engine.executeTasks(tasks);

      expect(results).toHaveLength(2);
      expect(results[0].error).toBeInstanceOf(TaskTimeoutError);
      // The second task still ran through the default path.
      expect(results[1].error).toBeUndefined();
      expect(exec.exec).toHaveBeenCalledWith(
        "next-tool",
        ["run"],
        expect.objectContaining({ cwd: tempDir }),
      );
    });

    it("rejects invalid timeout values without launching the task", async () => {
      const engine = new ExecutionEngine("linux");
      for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const pidFile = path.join(tempDir, `pid-invalid-${String(bad)}.txt`);
        const task = procTask("loop", pidFile, { id: "bad", timeoutMs: bad });
        // Reset the exec mock so we can assert it is never called for this task.
        vi.mocked(exec.exec).mockClear();

        const results = await engine.executeTasks([task]);

        expect(results[0].error?.message).toContain("invalid timeout");
        expect(exec.exec).not.toHaveBeenCalled();
        expect(fs.existsSync(pidFile)).toBe(false);
      }
    });

    it("validateTaskTimeout accepts undefined and positive finite values", () => {
      expect(validateTaskTimeout(undefined, "t")).toBeUndefined();
      expect(validateTaskTimeout(1, "t")).toBe(1);
      expect(validateTaskTimeout(1234, "t")).toBe(1234);
    });

    it("clears the timeout timer after a successful run (no lingering timer)", async () => {
      vi.useFakeTimers();
      try {
        const pidFile = path.join(tempDir, "pid-cleanup.txt");
        const engine = new ExecutionEngine("linux", { signal: new AbortController().signal });
        const task = procTask("exit:0", pidFile, { id: "cleanup", timeoutMs: 100000 });

        const results = await engine.executeTasks([task]);

        expect(results[0].error).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it.skipIf(process.platform === "win32")(
      "force-kills a process that ignores SIGTERM after the grace period",
      async () => {
        const pidFile = path.join(tempDir, "pid-stubborn.txt");
        const fixture = writeFixture();
        const result = await runControlledCommand(
          "node",
          [fixture, "ignore-term", pidFile],
          os.tmpdir(),
          () => process.execPath,
          { timeoutMs: 100, terminationGraceMs: 100 },
        );

        expect(result.kind).toBe("timeout");
        const pid = readPid(pidFile);
        expect(pid).not.toBeNull();
        // The stubborn process is actually gone (SIGKILL escalation worked), not still running.
        expect(await waitForExit(pid as number)).toBe(true);
        // The default grace constant is a positive, finite duration.
        expect(Number.isFinite(DEFAULT_TERMINATION_GRACE_MS)).toBe(true);
        expect(DEFAULT_TERMINATION_GRACE_MS).toBeGreaterThan(0);
      },
    );
  });

  describe("cancellation", () => {
    it("isCancellation identifies cancellation errors only", () => {
      expect(isCancellation(new TaskCancelledError("t", "cmd"))).toBe(true);
      expect(isCancellation(new TaskTimeoutError("t", "cmd", 1))).toBe(false);
      expect(isCancellation(new Error("boom"))).toBe(false);
      expect(isCancellation(undefined)).toBe(false);
    });

    it("prevents process launch when cancelled before execution starts", async () => {
      const pidFile = path.join(tempDir, "pid-precancel.txt");
      const controller = new AbortController();
      controller.abort();
      const engine = new ExecutionEngine("linux", { signal: controller.signal });
      const task = procTask("loop", pidFile, { id: "pre" });

      const results = await engine.executeTasks([task]);

      expect(results[0].error).toBeInstanceOf(TaskCancelledError);
      expect(results[0].error).not.toBeInstanceOf(TaskTimeoutError);
      expect(exec.exec).not.toHaveBeenCalled();
      expect(fs.existsSync(pidFile)).toBe(false);
    });

    it("terminates the running process when cancelled during execution", async () => {
      const pidFile = path.join(tempDir, "pid-during.txt");
      const controller = new AbortController();
      const engine = new ExecutionEngine("linux", { signal: controller.signal });
      const task = procTask("loop", pidFile, { id: "during", timeoutMs: 10000 });

      const runPromise = engine.executeTasks([task]);
      const pid = await waitForPid(pidFile); // ensure the child is actually running
      controller.abort();
      const results = await runPromise;

      expect(results[0].error).toBeInstanceOf(TaskCancelledError);
      expect(results[0].exitCode).not.toBe(0);
      expect(await waitForExit(pid)).toBe(true);
    });

    it("prevents the next task from starting once cancelled between sequential tasks", async () => {
      const firstPid = path.join(tempDir, "pid-between-1.txt");
      const secondPid = path.join(tempDir, "pid-between-2.txt");
      const controller = new AbortController();
      const engine = new ExecutionEngine("linux", { signal: controller.signal });

      // First task runs and completes while the signal is not yet aborted.
      const first = await engine.executeTasks([procTask("exit:0", firstPid, { id: "first" })]);
      expect(first[0].error).toBeUndefined();

      // Cancellation requested between tasks.
      controller.abort();

      const second = await engine.executeTasks([procTask("loop", secondPid, { id: "second" })]);

      expect(second[0].error).toBeInstanceOf(TaskCancelledError);
      // The second task never launched.
      expect(fs.existsSync(secondPid)).toBe(false);
    });

    it("does not convert a completed task into a cancellation when aborted afterwards", async () => {
      const pidFile = path.join(tempDir, "pid-late.txt");
      const controller = new AbortController();
      const engine = new ExecutionEngine("linux", { signal: controller.signal });
      const task = procTask("exit:0", pidFile, { id: "late", timeoutMs: 5000 });

      const results = await engine.executeTasks([task]);
      // Abort only after the process already exited.
      controller.abort();

      expect(results[0].error).toBeUndefined();
      expect(results[0].exitCode).toBe(0);
    });

    it("is distinguishable from a timeout", async () => {
      const cancelPid = path.join(tempDir, "pid-dist-cancel.txt");
      const timeoutPid = path.join(tempDir, "pid-dist-timeout.txt");

      const cancelController = new AbortController();
      const cancelEngine = new ExecutionEngine("linux", { signal: cancelController.signal });
      const cancelRun = cancelEngine.executeTasks([
        procTask("loop", cancelPid, { id: "c", timeoutMs: 10000 }),
      ]);
      await waitForPid(cancelPid);
      cancelController.abort();
      const cancelResults = await cancelRun;

      const timeoutEngine = new ExecutionEngine("linux");
      const timeoutResults = await timeoutEngine.executeTasks([
        procTask("loop", timeoutPid, { id: "t", timeoutMs: 120 }),
      ]);

      expect(cancelResults[0].error).toBeInstanceOf(TaskCancelledError);
      expect(cancelResults[0].error).not.toBeInstanceOf(TaskTimeoutError);
      expect(timeoutResults[0].error).toBeInstanceOf(TaskTimeoutError);
      expect(timeoutResults[0].error).not.toBeInstanceOf(TaskCancelledError);
    });

    it("resolves a timeout-vs-cancel race deterministically to whichever fires first", async () => {
      // Timeout fires first.
      const timeoutFirst = new ExecutionEngine("linux");
      const timeoutFirstResults = await timeoutFirst.executeTasks([
        procTask("loop", path.join(tempDir, "pid-race1.txt"), { id: "tf", timeoutMs: 60 }),
      ]);
      expect(timeoutFirstResults[0].error).toBeInstanceOf(TaskTimeoutError);
      expect(timeoutFirstResults[0].error).not.toBeInstanceOf(TaskCancelledError);

      // Cancellation fires first.
      const cancelPid = path.join(tempDir, "pid-race2.txt");
      const cancelController = new AbortController();
      const cancelFirst = new ExecutionEngine("linux", { signal: cancelController.signal });
      const cancelRun = cancelFirst.executeTasks([
        procTask("loop", cancelPid, { id: "cf", timeoutMs: 10000 }),
      ]);
      await waitForPid(cancelPid);
      cancelController.abort();
      const cancelFirstResults = await cancelRun;
      expect(cancelFirstResults[0].error).toBeInstanceOf(TaskCancelledError);
      expect(cancelFirstResults[0].error).not.toBeInstanceOf(TaskTimeoutError);
      // Exactly one result is produced.
      expect(cancelFirstResults).toHaveLength(1);
    });

    it("preserves launch-failure diagnostics and does not spawn when pre-cancelled", async () => {
      // Launch failure (nonexistent executable) without cancellation. A signal forces the
      // controlled (real spawn) path so the missing binary actually fails to launch.
      const engine = new ExecutionEngine("linux", { signal: new AbortController().signal });
      const missing = makeTask({
        id: "missing-launch",
        executable: "definitely-not-a-real-binary-xyz",
        args: [],
      });
      const results = await engine.executeTasks([missing]);
      expect(results[0].error?.message).toContain("could not be executed");
      expect(results[0].error).not.toBeInstanceOf(TaskCancelledError);

      // Pre-cancelled: the missing executable is never launched, reported as cancelled.
      const controller = new AbortController();
      controller.abort();
      const cancelledEngine = new ExecutionEngine("linux", { signal: controller.signal });
      const cancelled = await cancelledEngine.executeTasks([missing]);
      expect(cancelled[0].error).toBeInstanceOf(TaskCancelledError);
    });

    it("cleans up the abort listener after completion", async () => {
      const controller = new AbortController();
      const removeSpy = vi.spyOn(controller.signal, "removeEventListener");
      const engine = new ExecutionEngine("linux", { signal: controller.signal });
      const task = procTask("exit:0", path.join(tempDir, "pid-listener.txt"), { id: "listener" });

      await engine.executeTasks([task]);

      expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function));
    });

    it.skipIf(process.platform === "win32")(
      "keeps the first termination cause when cancellation and timeout race",
      async () => {
        const pidFile = path.join(tempDir, "pid-cause.txt");
        const fixture = writeFixture();
        const controller = new AbortController();
        // Cancellation fires first (~40ms); the timeout (~100ms) arrives while the process is
        // still terminating (it ignores SIGTERM). The locked cause must remain "cancelled".
        setTimeout(() => controller.abort(), 40);
        const result = await runControlledCommand(
          "node",
          [fixture, "ignore-term", pidFile],
          os.tmpdir(),
          () => process.execPath,
          { timeoutMs: 100, signal: controller.signal, terminationGraceMs: 120 },
        );

        expect(result.kind).toBe("cancelled");
        const pid = readPid(pidFile);
        expect(await waitForExit(pid as number)).toBe(true);
      },
    );
  });

  it.skipIf(process.platform === "win32")(
    "does not start the next task before the previous process has closed",
    async () => {
      const eventsFile = path.join(tempDir, "events.log");
      const fixture = writeFixture();
      // A signal forces the controlled path for both tasks; the first times out (its SIGTERM
      // handler writes a marker, then it exits after a short delay), the second records its start.
      const engine = new ExecutionEngine("linux", { signal: new AbortController().signal });
      const tasks = [
        makeTask({
          id: "slow",
          executable: process.execPath,
          args: [fixture, "slow-die", "", eventsFile],
          cwd: os.tmpdir(),
          timeoutMs: 100,
        }),
        makeTask({
          id: "next",
          executable: process.execPath,
          args: [fixture, "exit:0", "", eventsFile],
          cwd: os.tmpdir(),
        }),
      ];

      await engine.executeTasks(tasks);

      const events = fs.readFileSync(eventsFile, "utf8");
      const termIdx = events.indexOf("slow-die:term");
      const nextIdx = events.indexOf("exit:0:start");
      expect(termIdx).toBeGreaterThanOrEqual(0);
      expect(nextIdx).toBeGreaterThanOrEqual(0);
      // The engine waited for the first process to close (termination marker written) before
      // launching the next task.
      expect(termIdx).toBeLessThan(nextIdx);
    },
  );

  describe("TaskTerminationError", () => {
    it("carries the task, command, and original cause", () => {
      const timeoutErr = new TaskTerminationError("t1", "tool run", "timeout");
      expect(timeoutErr).toBeInstanceOf(Error);
      expect(timeoutErr.name).toBe("TaskTerminationError");
      expect(timeoutErr.cause).toBe("timeout");
      expect(timeoutErr.message).toContain('Task "t1" (tool run) timed out');
      expect(timeoutErr.message).toContain("could not be terminated");

      const cancelErr = new TaskTerminationError("t2", "tool run", "cancelled");
      expect(cancelErr.cause).toBe("cancelled");
      expect(cancelErr.message).toContain("was cancelled");
    });

    it("is not treated as a cancellation by isCancellation", () => {
      expect(isCancellation(new TaskTerminationError("t", "cmd", "cancelled"))).toBe(false);
    });

    it("isCancellationOutcome recognizes a cancelled termination but not a timed-out one", () => {
      expect(isCancellationOutcome(new TaskCancelledError("t", "cmd"))).toBe(true);
      expect(isCancellationOutcome(new TaskTerminationError("t", "cmd", "cancelled"))).toBe(true);
      // A timeout-cause termination failure must follow the timeout policy, not cancellation.
      expect(isCancellationOutcome(new TaskTerminationError("t", "cmd", "timeout"))).toBe(false);
      expect(isCancellationOutcome(new Error("boom"))).toBe(false);
      expect(isCancellationOutcome(undefined)).toBe(false);
    });
  });

  describe("provider setup cancellation", () => {
    it("cancels a JavaScript dependency install before it spawns when tasks require it", async () => {
      const controller = new AbortController();
      controller.abort();
      const engine = new ExecutionEngine("linux", { signal: controller.signal });
      const context = {
        cwd: tempDir,
        javascript: {
          env: inspectJsProjectEnvironment(tempDir),
          packageManager: "npm" as const,
          hasSource: false,
          hasManifest: true,
          hasWorkspace: false,
          capabilities: {
            dependency: { enabled: true, reason: "test" },
            format: { enabled: true, reason: "test" },
            lint: { enabled: true, reason: "test" },
          },
        },
      };
      const task: ExecutionTask = {
        id: "test-task",
        toolId: "prettier",
        capability: "format",
        executable: "prettier",
        args: ["--write", "."],
        cwd: tempDir,
        mode: "fix",
        toolName: "Prettier",
        requiredPackage: "prettier",
      };

      const errors = await installAndExecuteJsTasks(context, [task], engine);

      expect(errors).toHaveLength(1);
      expect(errors[0]).toBeInstanceOf(TaskCancelledError);
      // Pre-aborted: the install never resolves, logs, or spawns.
      expect(exec.exec).not.toHaveBeenCalled();
      expect(core.info).not.toHaveBeenCalledWith(expect.stringContaining("Executing:"));
    });

    it("returns empty errors when no tasks and signal pre-aborted (no setup to cancel)", async () => {
      const controller = new AbortController();
      controller.abort();
      const engine = new ExecutionEngine("linux", { signal: controller.signal });
      const context = {
        cwd: tempDir,
        javascript: {
          env: inspectJsProjectEnvironment(tempDir),
          packageManager: "npm" as const,
          hasSource: false,
          hasManifest: false,
          hasWorkspace: false,
          capabilities: disabledCapabilities(),
        },
      };

      const errors = await installAndExecuteJsTasks(context, [], engine);

      expect(errors).toHaveLength(0);
      expect(exec.exec).not.toHaveBeenCalled();
    });

    it("cancels a Python dependency install before it spawns", async () => {
      vi.mocked(io.which).mockResolvedValue("/usr/bin/pip");
      const controller = new AbortController();
      controller.abort();
      const pmInfo = {
        name: "pip" as const,
        installCommands: [{ executable: "pip", args: ["install", "-e", "."] }],
        execPrefix: "",
      };

      await expect(
        installPythonDependencies(pmInfo, tempDir, controller.signal),
      ).rejects.toBeInstanceOf(TaskCancelledError);
      expect(exec.exec).not.toHaveBeenCalled();
    });

    it("reports cancellation (not a no-op success) when aborted during the PATH lookup for a standalone project", async () => {
      const controller = new AbortController();
      // Abort while io.which() is in flight; the standalone/no-install branch must not win.
      vi.mocked(io.which).mockImplementation(async () => {
        controller.abort();
        return "";
      });
      const pmInfo = {
        name: "pip" as const,
        isStandalone: true,
        installCommands: [],
        execPrefix: "",
      };

      await expect(
        installPythonDependencies(pmInfo, tempDir, controller.signal),
      ).rejects.toBeInstanceOf(TaskCancelledError);
      expect(exec.exec).not.toHaveBeenCalled();
    });

    it("keeps the normal no-op behavior for a standalone project when not cancelled", async () => {
      vi.mocked(io.which).mockResolvedValue("");
      const pmInfo = {
        name: "pip" as const,
        isStandalone: true,
        installCommands: [],
        execPrefix: "",
      };

      await expect(
        installPythonDependencies(pmInfo, tempDir, new AbortController().signal),
      ).resolves.toBeUndefined();
      expect(exec.exec).not.toHaveBeenCalled();
    });
  });

  describe("orchestration stops on cancellation", () => {
    it("does not start subsequent providers after one reports cancellation", async () => {
      const controller = new AbortController();
      let secondRan = false;

      class CancellingProvider implements LanguageProvider {
        public readonly id = "cancel-provider";
        public readonly name = "Cancel Provider";
        public readonly executionOrder = 0;
        public detect(): boolean {
          return true;
        }
        public getAdapters(): [] {
          return [];
        }
        public run(): Promise<Error[]> {
          controller.abort();
          return Promise.resolve([new TaskCancelledError("p1", "cancel-provider-cmd")]);
        }
      }

      class SecondProvider implements LanguageProvider {
        public readonly id = "second-provider";
        public readonly name = "Second Provider";
        public readonly executionOrder = 1;
        public detect(): boolean {
          return true;
        }
        public getAdapters(): [] {
          return [];
        }
        public run(): Promise<Error[]> {
          secondRan = true;
          return Promise.resolve([]);
        }
      }

      defaultRegistry.registerProvider(new CancellingProvider());
      defaultRegistry.registerProvider(new SecondProvider());
      try {
        vi.mocked(exec.exec).mockResolvedValue(0);

        await run(tempDir, { signal: controller.signal });

        expect(secondRan).toBe(false);
        expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining("was cancelled"));
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });

    it("runs no provider lifecycle when the signal is already aborted", async () => {
      const controller = new AbortController();
      controller.abort();
      let detectCalled = false;
      let runCalled = false;

      class SpyProvider implements LanguageProvider {
        public readonly id = "spy-provider";
        public readonly name = "Spy Provider";
        public detect(): boolean {
          detectCalled = true;
          return true;
        }
        public getAdapters(): [] {
          return [];
        }
        public run(): Promise<Error[]> {
          runCalled = true;
          return Promise.resolve([]);
        }
      }

      defaultRegistry.registerProvider(new SpyProvider());
      try {
        vi.mocked(exec.exec).mockResolvedValue(0);

        await run(tempDir, { signal: controller.signal });

        // Pre-aborted: neither detection nor any provider lifecycle runs.
        expect(detectCalled).toBe(false);
        expect(runCalled).toBe(false);
        expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining("was cancelled"));
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });

    it("stops subsequent providers when a provider reports a cancelled termination (install force-kill failed)", async () => {
      let secondRan = false;

      class CancelledInstallProvider implements LanguageProvider {
        public readonly id = "cancel-install";
        public readonly name = "Cancelled Install Provider";
        public readonly executionOrder = 0;
        public detect(): boolean {
          return true;
        }
        public getAdapters(): [] {
          return [];
        }
        public run(): Promise<Error[]> {
          // Simulate a dependency install that was cancelled but whose process could not be killed.
          return Promise.resolve([
            new TaskTerminationError("js-install", "npm install", "cancelled"),
          ]);
        }
      }

      class SecondProvider implements LanguageProvider {
        public readonly id = "second-provider";
        public readonly name = "Second Provider";
        public readonly executionOrder = 1;
        public detect(): boolean {
          return true;
        }
        public getAdapters(): [] {
          return [];
        }
        public run(): Promise<Error[]> {
          secondRan = true;
          return Promise.resolve([]);
        }
      }

      defaultRegistry.registerProvider(new CancelledInstallProvider());
      defaultRegistry.registerProvider(new SecondProvider());
      try {
        vi.mocked(exec.exec).mockResolvedValue(0);

        await run(tempDir);

        expect(secondRan).toBe(false);
        expect(core.setFailed).toHaveBeenCalledWith(
          expect.stringContaining("could not be terminated"),
        );
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });

    it("honors a cancellation a provider did not self-report (aborted mid-lifecycle, no error returned)", async () => {
      const controller = new AbortController();
      let secondRan = false;

      class QuietAbortProvider implements LanguageProvider {
        public readonly id = "quiet-abort";
        public readonly name = "Quiet Abort Provider";
        public readonly executionOrder = 0;
        public detect(): boolean {
          return true;
        }
        public getAdapters(): [] {
          return [];
        }
        public run(): Promise<Error[]> {
          // Aborts but returns no error, as a no-op setup path might.
          controller.abort();
          return Promise.resolve([]);
        }
      }

      class SecondProvider implements LanguageProvider {
        public readonly id = "second-provider";
        public readonly name = "Second Provider";
        public readonly executionOrder = 1;
        public detect(): boolean {
          return true;
        }
        public getAdapters(): [] {
          return [];
        }
        public run(): Promise<Error[]> {
          secondRan = true;
          return Promise.resolve([]);
        }
      }

      defaultRegistry.registerProvider(new QuietAbortProvider());
      defaultRegistry.registerProvider(new SecondProvider());
      try {
        vi.mocked(exec.exec).mockResolvedValue(0);

        await run(tempDir, { signal: controller.signal });

        expect(secondRan).toBe(false);
        expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining("was cancelled"));
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });

    it("reports cancellation when the signal aborts during async detection and no provider is active", async () => {
      const controller = new AbortController();

      class AsyncDetectProvider implements LanguageProvider {
        public readonly id = "async-detect";
        public readonly name = "Async Detect Provider";
        public readonly executionOrder = 0;
        public detect(): Promise<boolean> {
          // Abort while detection is in flight, then report not-active so the active set is empty.
          return new Promise((resolve) => {
            controller.abort();
            resolve(false);
          });
        }
        public getAdapters(): [] {
          return [];
        }
        public run(): Promise<Error[]> {
          return Promise.resolve([]);
        }
      }

      defaultRegistry.registerProvider(new AsyncDetectProvider());
      try {
        vi.mocked(exec.exec).mockResolvedValue(0);

        await run(tempDir, { signal: controller.signal });

        // No active provider and no standalone tasks: cancellation must still be a failure.
        expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining("was cancelled"));
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });
  });
});

describe("JavaScript dependency installation lifecycle", () => {
  const originalEnv = { ...process.env };
  let tempDir: string;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.mocked(exec.exec).mockResolvedValue(0);
    vi.spyOn(io, "which").mockResolvedValue("/usr/bin/npm");
    process.env = { ...originalEnv };
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "js-install-lifecycle-"));
    fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ name: "app" }), "utf8");
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("skips dependency installation when the provider has no autofix tasks", async () => {
    const context = {
      cwd: tempDir,
      javascript: {
        env: inspectJsProjectEnvironment(tempDir),
        packageManager: "npm" as const,
        hasSource: false,
        hasManifest: false,
        hasWorkspace: false,
        capabilities: disabledCapabilities(),
      },
    };
    const provider = new JavaScriptLanguageProvider();
    const engine = new ExecutionEngine();

    const errors = await provider.run(context, [], engine);

    expect(errors).toEqual([]);
    // No autofix tasks → no dependency installation.
    expect(exec.exec).not.toHaveBeenCalledWith("npm", ["install"], expect.anything());
  });

  it("does not report installation failure when no tasks exist", async () => {
    vi.mocked(exec.exec).mockResolvedValue(1);
    const context = {
      cwd: tempDir,
      javascript: {
        env: inspectJsProjectEnvironment(tempDir),
        packageManager: "npm" as const,
        hasSource: false,
        hasManifest: false,
        hasWorkspace: false,
        capabilities: disabledCapabilities(),
      },
    };
    const provider = new JavaScriptLanguageProvider();
    const engine = new ExecutionEngine();

    const errors = await provider.run(context, [], engine);

    // No autofix tasks → no dependency installation → no installation failure.
    expect(errors).toEqual([]);
  });

  it("does not install when package.json is missing", async () => {
    fs.rmSync(path.join(tempDir, "package.json"));
    const context = {
      cwd: tempDir,
      javascript: {
        env: inspectJsProjectEnvironment(tempDir),
        packageManager: "npm" as const,
        hasSource: false,
        hasManifest: false,
        hasWorkspace: false,
        capabilities: disabledCapabilities(),
      },
    };
    const provider = new JavaScriptLanguageProvider();
    const engine = new ExecutionEngine();

    const errors = await provider.run(context, [], engine);

    expect(errors).toEqual([]);
    expect(exec.exec).not.toHaveBeenCalled();
  });
});
