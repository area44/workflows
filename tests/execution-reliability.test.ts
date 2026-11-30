import * as core from "@actions/core";
import * as exec from "@actions/exec";
import * as io from "@actions/io";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ExecutionTask } from "@/autofix/types";

import { ExecutionEngine } from "@/autofix/engine";
import { collectErrors } from "@/autofix/exec";

vi.mock("@actions/core");
vi.mock("@actions/exec");
vi.mock("@actions/io");

/**
 * Phase 3 — Failure-path and execution reliability coverage for the sequential execution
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
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  function makeTask(overrides: Partial<ExecutionTask> = {}): ExecutionTask {
    return {
      id: "task-1",
      toolId: "tool",
      capability: "lint",
      executable: "tool",
      args: ["check", "."],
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

    it("uses a task's custom formatFailure message verbatim for non-zero exits", async () => {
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
      expect(results[0].error?.message).toBe(
        'Ruff command "ruff format ." failed. Check Python and Ruff configuration.',
      );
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
});
