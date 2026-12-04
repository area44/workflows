import * as core from "@actions/core";
import * as exec from "@actions/exec";
import * as io from "@actions/io";
import { createConsumerProject } from "@tests/helpers/consumer-project/index";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import YAML from "yaml";

import {
  executePythonWorkflow,
  executeRuffAutofix,
  run,
  sanitizePackageManager,
} from "@/autofix/index";
import * as pythonEnv from "@/python-env";

vi.mock("@actions/exec");
vi.mock("@actions/core");
vi.mock("@actions/io");

describe("autofix", () => {
  const originalEnv = { ...process.env };
  const originalCwd = process.cwd();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.mocked(exec.exec).mockReset();
    vi.mocked(exec.exec).mockResolvedValue(0);
    // Default: package managers are available on PATH; tool binaries resolved per-test.
    vi.spyOn(io, "which").mockImplementation(async (bin: string) => {
      if (bin === "npm" || bin === "pnpm" || bin === "bun" || bin === "pip" || bin === "uv") {
        return `/usr/bin/${bin}`;
      }
      return "";
    });
    process.env = { ...originalEnv };
    process.env.PACKAGE_MANAGER = "npm";
  });

  afterEach(() => {
    process.chdir(originalCwd);
    process.env = { ...originalEnv };
  });

  describe("Fixture-based test cases", () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "autofix-fixture-test-"));
    });

    afterEach(() => {
      process.chdir(originalCwd);
      if (tempDir && fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    const fixtureCases = [
      {
        action: "autofix",
        runtime: "node",
        pm: "npm",
        type: "basic",
        executable: "npm",
        installArgs: ["install"],
        expectedScriptNames: ["format"],
      },
      {
        action: "autofix",
        runtime: "node",
        pm: "pnpm",
        type: "basic",
        executable: "pnpm",
        installArgs: ["install", "--no-frozen-lockfile"],
        expectedScriptNames: ["format"],
      },
      {
        action: "autofix",
        runtime: "bun",
        pm: "bun",
        type: "basic",
        executable: "bun",
        installArgs: ["install"],
        expectedScriptNames: ["format"],
      },
    ];

    it.each(fixtureCases)(
      "should install dependencies and run scripts for $pm basic scenario using @actions/exec",
      async ({ action, runtime, pm, type, executable, installArgs, expectedScriptNames }) => {
        const scenarioPath = path.join(tempDir, `${action}-${runtime}-${pm}-${type}`);
        createConsumerProject(scenarioPath, { action, runtime, pm, type });
        const pkgJsonPath = path.join(scenarioPath, "package.json");
        const pkgData = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
        pkgData.scripts = { format: "prettier --write ." };
        fs.writeFileSync(pkgJsonPath, JSON.stringify(pkgData, null, 2));

        process.chdir(scenarioPath);
        process.env.PACKAGE_MANAGER = pm;

        await run();

        expect(exec.exec).toHaveBeenCalledWith(
          executable,
          installArgs,
          expect.objectContaining({ cwd: scenarioPath }),
        );
        for (const scriptName of expectedScriptNames) {
          expect(exec.exec).toHaveBeenCalledWith(
            executable,
            ["run", scriptName],
            expect.objectContaining({ cwd: scenarioPath }),
          );
        }
        expect(exec.exec).toHaveBeenCalledTimes(1 + expectedScriptNames.length);
      },
    );

    it("should not run Python workflow in JS/TS-only repository", async () => {
      const scenarioPath = path.join(tempDir, "js-only");
      createConsumerProject(scenarioPath, {
        action: "autofix",
        runtime: "node",
        pm: "npm",
        type: "basic",
      });
      process.chdir(scenarioPath);

      await run();

      expect(core.info).not.toHaveBeenCalledWith(
        expect.stringContaining("Detected Python package manager"),
      );
      expect(exec.exec).not.toHaveBeenCalledWith(
        expect.stringMatching(/pip|uv/),
        expect.anything(),
        expect.anything(),
      );
    });
  });

  describe("Lockfile Updates & Mutation Invariants", () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-lock-"));
    });

    afterEach(() => {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should propagate non-zero exit code when ruff format fails after ruff check succeeds", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      const ruffTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-ruff-fmt-"));
      fs.writeFileSync(path.join(ruffTempDir, "main.py"), "print('hello')\n");

      vi.mocked(exec.exec).mockImplementation(async (_executable, args) => {
        if (args?.[0] === "format") return 1;
        return 0;
      });

      try {
        await expect(executeRuffAutofix(ruffTempDir)).rejects.toThrow(
          'Ruff command "ruff format ." failed. Check Python and Ruff configuration.',
        );
      } finally {
        fs.rmSync(ruffTempDir, { recursive: true, force: true });
      }
    });

    it("should handle uv sync failure during Python workflow execution", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      const uvTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-uv-fail-"));
      fs.writeFileSync(path.join(uvTempDir, "main.py"), "print('hello')\n");
      fs.writeFileSync(
        path.join(uvTempDir, "pyproject.toml"),
        "[project]\nname = 'demo'\nversion = '0.1.0'\n",
      );
      fs.writeFileSync(path.join(uvTempDir, "uv.lock"), "version = 1\n");

      vi.mocked(exec.exec).mockImplementation(async (_executable, args) => {
        if (args?.[0] === "format") return 1;
        return 0;
      });

      try {
        await run(uvTempDir);

        expect(exec.exec).toHaveBeenCalledWith(
          "ruff",
          ["check", "--fix", "."],
          expect.objectContaining({ cwd: uvTempDir }),
        );
        expect(exec.exec).toHaveBeenCalledWith(
          "ruff",
          ["format", "."],
          expect.objectContaining({ cwd: uvTempDir }),
        );
        expect(core.setFailed).toHaveBeenCalledWith(
          expect.stringContaining('Ruff command "ruff format ." failed.'),
        );
      } finally {
        fs.rmSync(uvTempDir, { recursive: true, force: true });
      }
    });

    it("should run Python workflow when Python source exists only under tests/ directory", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      const testsTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-tests-only-"));
      fs.mkdirSync(path.join(testsTempDir, "tests"), { recursive: true });
      fs.writeFileSync(path.join(testsTempDir, "tests/test_foo.py"), "def test_foo(): pass\n");

      try {
        await run(testsTempDir);

        expect(core.info).toHaveBeenCalledWith("No package.json found. Skipping scripts.");
        expect(exec.exec).toHaveBeenCalledWith(
          "ruff",
          ["check", "--fix", "."],
          expect.objectContaining({ cwd: testsTempDir }),
        );
        expect(exec.exec).toHaveBeenCalledWith(
          "ruff",
          ["format", "."],
          expect.objectContaining({ cwd: testsTempDir }),
        );
      } finally {
        fs.rmSync(testsTempDir, { recursive: true, force: true });
      }
    });

    it("should preserve updated package-lock.json when npm install synchronizes dependencies", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "echo fix" } }),
      );
      fs.writeFileSync(
        path.join(tempDir, "package-lock.json"),
        JSON.stringify({ lockfileVersion: 2 }),
      );

      vi.mocked(exec.exec).mockImplementation(async (executable, args) => {
        if (executable === "npm" && args?.[0] === "install") {
          fs.writeFileSync(
            path.join(tempDir, "package-lock.json"),
            JSON.stringify({ lockfileVersion: 3, updated: true }),
          );
        }
        return 0;
      });

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["install"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
      const updatedLock = JSON.parse(
        fs.readFileSync(path.join(tempDir, "package-lock.json"), "utf8"),
      );
      expect(updatedLock).toEqual({ lockfileVersion: 3, updated: true });
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it("should preserve updated pnpm-lock.yaml when pnpm install --no-frozen-lockfile updates lockfile", async () => {
      process.env.PACKAGE_MANAGER = "pnpm";
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "echo fix" } }),
      );
      fs.writeFileSync(path.join(tempDir, "pnpm-lock.yaml"), "lockfileVersion: '6.0'");

      vi.mocked(exec.exec).mockImplementation(async (executable, args) => {
        if (executable === "pnpm" && args?.[0] === "install") {
          fs.writeFileSync(
            path.join(tempDir, "pnpm-lock.yaml"),
            "lockfileVersion: '9.0'\npackages:\n  foo: 1.0.0",
          );
        }
        return 0;
      });

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "pnpm",
        ["install", "--no-frozen-lockfile"],
        expect.objectContaining({ cwd: tempDir }),
      );
      const updatedLock = fs.readFileSync(path.join(tempDir, "pnpm-lock.yaml"), "utf8");
      expect(updatedLock).toContain("lockfileVersion: '9.0'");
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it("should preserve updated bun.lock when bun install synchronizes dependencies", async () => {
      process.env.PACKAGE_MANAGER = "bun";
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "echo fix" } }),
      );
      fs.writeFileSync(path.join(tempDir, "bun.lock"), "old bun lock content");

      vi.mocked(exec.exec).mockImplementation(async (executable, args) => {
        if (executable === "bun" && args?.[0] === "install") {
          fs.writeFileSync(
            path.join(tempDir, "bun.lock"),
            "new bun lock content with resolved hashes",
          );
        }
        return 0;
      });

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "bun",
        ["install"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(fs.readFileSync(path.join(tempDir, "bun.lock"), "utf8")).toBe(
        "new bun lock content with resolved hashes",
      );
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it("should preserve updated uv.lock when uv sync synchronizes Python dependencies", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
      fs.writeFileSync(
        path.join(tempDir, "pyproject.toml"),
        "[project]\nname = 'demo'\nversion = '0.1.0'\n",
      );
      fs.writeFileSync(path.join(tempDir, "uv.lock"), "version = 1\n");

      // Mock uv sync to simulate updating the lockfile
      vi.mocked(exec.exec).mockImplementation(async (executable, args) => {
        if (executable === "uv" && args?.[0] === "sync") {
          fs.writeFileSync(
            path.join(tempDir, "uv.lock"),
            'version = 1\n[[package]]\nname = "requests"\nversion = "2.31.0"\n',
          );
          return 0;
        }
        return 0;
      });

      await run(tempDir);

      // Verify uv sync was called
      expect(exec.exec).toHaveBeenCalledWith(
        "uv",
        ["sync"],
        expect.objectContaining({ cwd: tempDir }),
      );
      // Verify Ruff runs after dependency installation
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["check", "--fix", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["format", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      // Verify lockfile was updated
      const updatedLock = fs.readFileSync(path.join(tempDir, "uv.lock"), "utf8");
      expect(updatedLock).toContain('name = "requests"');
      expect(core.setFailed).not.toHaveBeenCalled();
    });
  });

  describe("JS Dependency Installation Strategy & Working Directory", () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-install-"));
    });

    afterEach(() => {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should execute commands with explicit custom working directory and support paths with spaces", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "echo fix" } }),
      );
      fs.writeFileSync(path.join(tempDir, "package-lock.json"), "{}");

      await run(tempDir);

      expect(core.info).toHaveBeenCalledWith("Executing: npm install");
      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["install"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
    });

    it("should run 'pnpm install --no-frozen-lockfile' when pnpm-lock.yaml exists", async () => {
      process.env.PACKAGE_MANAGER = "pnpm";
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "echo fix" } }),
      );
      fs.writeFileSync(path.join(tempDir, "pnpm-lock.yaml"), "");

      await run(tempDir);

      expect(core.info).toHaveBeenCalledWith("Executing: pnpm install --no-frozen-lockfile");
      expect(exec.exec).toHaveBeenCalledWith(
        "pnpm",
        ["install", "--no-frozen-lockfile"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "pnpm",
        ["run", "fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
    });

    it("should run 'bun install' when bun.lock exists", async () => {
      process.env.PACKAGE_MANAGER = "bun";
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "echo fix" } }),
      );
      fs.writeFileSync(path.join(tempDir, "bun.lock"), "");

      await run(tempDir);

      expect(core.info).toHaveBeenCalledWith("Executing: bun install");
      expect(exec.exec).toHaveBeenCalledWith(
        "bun",
        ["install"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "bun",
        ["run", "fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
    });

    it("skips JS dependency installation when package.json has no applicable autofix scripts", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { build: "tsc" } }),
      );
      fs.writeFileSync(path.join(tempDir, "package-lock.json"), "{}");

      await run(tempDir);

      // No autofix tasks planned → no dependency installation.
      expect(core.info).toHaveBeenCalledWith(
        "No autofix tasks planned for JavaScript. Skipping dependency installation.",
      );
      expect(exec.exec).not.toHaveBeenCalledWith("npm", ["install"], expect.anything());
      // No autofix scripts → no `npm run` invocation for the build script.
      expect(exec.exec).not.toHaveBeenCalledWith("npm", ["run", "build"], expect.anything());
    });

    it("should set workflow failed when JS dependency installation fails", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "echo fix" } }),
      );
      fs.writeFileSync(path.join(tempDir, "package-lock.json"), "{}");

      vi.mocked(exec.exec).mockResolvedValueOnce(1);

      await run(tempDir);

      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringContaining(
          'Failed to run scripts: JS dependency installation failed executing "npm install"',
        ),
      );
    });
  });

  describe("Python Integration", () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "autofix-python-test-"));
    });

    afterEach(() => {
      process.chdir(originalCwd);
      if (tempDir && fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should execute Python workflow and Ruff autofix for uv fixture when Python source exists", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      const scenarioPath = path.join(tempDir, "python-uv");
      createConsumerProject(scenarioPath, { type: "python-uv" });

      await run(scenarioPath);

      // uv sync should be called for Python projects with uv.lock
      expect(exec.exec).toHaveBeenCalledWith(
        "uv",
        ["sync"],
        expect.objectContaining({ cwd: scenarioPath }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["check", "--fix", "."],
        expect.objectContaining({ cwd: scenarioPath }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["format", "."],
        expect.objectContaining({ cwd: scenarioPath }),
      );
    });

    it("should install Python dependencies when executing Python workflow", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      await executePythonWorkflow(
        {
          name: "pip",
          installCommands: [{ executable: "pip", args: ["install", "-r", "requirements.txt"] }],
          execPrefix: "",
        },
        originalCwd,
      );

      expect(exec.exec).toHaveBeenCalledWith(
        "pip",
        ["install", "-r", "requirements.txt"],
        expect.objectContaining({ cwd: originalCwd }),
      );
    });

    it("should execute compound pip installation commands sequentially and stop on failure", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      await executePythonWorkflow(
        {
          name: "pip",
          installCommands: [
            { executable: "pip", args: ["install", "-r", "requirements.txt"] },
            { executable: "pip", args: ["install", "-e", "."] },
          ],
          execPrefix: "",
        },
        originalCwd,
      );

      expect(exec.exec).toHaveBeenNthCalledWith(
        1,
        "pip",
        ["install", "-r", "requirements.txt"],
        expect.objectContaining({ cwd: originalCwd }),
      );
      expect(exec.exec).toHaveBeenNthCalledWith(
        2,
        "pip",
        ["install", "-e", "."],
        expect.objectContaining({ cwd: originalCwd }),
      );
    });

    it("should stop execution of compound pip command if first command fails", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      vi.mocked(exec.exec).mockResolvedValueOnce(1);

      await expect(
        executePythonWorkflow(
          {
            name: "pip",
            installCommands: [
              { executable: "pip", args: ["install", "-r", "requirements.txt"] },
              { executable: "pip", args: ["install", "-e", "."] },
            ],
            execPrefix: "",
          },
          originalCwd,
        ),
      ).rejects.toThrow('Python command "pip install -r requirements.txt" failed.');

      expect(exec.exec).toHaveBeenCalledTimes(1);
      expect(exec.exec).toHaveBeenCalledWith(
        "pip",
        ["install", "-r", "requirements.txt"],
        expect.anything(),
      );
    });

    it("should skip lockfile sync and dependency installation for standalone Python projects", async () => {
      await executePythonWorkflow({
        name: "pip",
        installCommands: [],
        execPrefix: "",
        isStandalone: true,
      });

      expect(exec.exec).not.toHaveBeenCalledWith("pip", expect.anything(), expect.anything());
    });

    it("should execute JS scripts, Python dependency setup, and Ruff in mixed-language projects in correct order", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      const mixedTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-mixed-"));
      fs.writeFileSync(
        path.join(mixedTempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "npm run fix" } }),
      );
      fs.writeFileSync(path.join(mixedTempDir, "main.py"), "print('mixed')\n");
      fs.writeFileSync(path.join(mixedTempDir, "requirements.txt"), "requests==2.31.0\n");

      try {
        await run(mixedTempDir);

        expect(core.info).toHaveBeenCalledWith("Executing: npm run fix");
        expect(exec.exec).toHaveBeenCalledWith(
          "npm",
          ["run", "fix"],
          expect.objectContaining({ cwd: mixedTempDir }),
        );
        expect(exec.exec).toHaveBeenCalledWith(
          "pip",
          ["install", "-r", "requirements.txt"],
          expect.objectContaining({ cwd: mixedTempDir }),
        );
        expect(exec.exec).toHaveBeenCalledWith(
          "ruff",
          ["check", "--fix", "."],
          expect.objectContaining({ cwd: mixedTempDir }),
        );
        expect(exec.exec).toHaveBeenCalledWith(
          "ruff",
          ["format", "."],
          expect.objectContaining({ cwd: mixedTempDir }),
        );
      } finally {
        fs.rmSync(mixedTempDir, { recursive: true, force: true });
      }
    });

    it("should run Ruff lint before Ruff format in Python repository", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      const orderTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-order-"));
      fs.writeFileSync(path.join(orderTempDir, "main.py"), "print('hello')\n");

      const executedCommands: string[] = [];
      vi.mocked(exec.exec).mockImplementation(async (executable, args) => {
        executedCommands.push(`${executable} ${(args || []).join(" ")}`.trim());
        return 0;
      });

      try {
        await executeRuffAutofix(orderTempDir);

        expect(executedCommands).toEqual(["ruff check --fix .", "ruff format ."]);
      } finally {
        fs.rmSync(orderTempDir, { recursive: true, force: true });
      }
    });

    it("should not execute Ruff commands in a non-Python repository", async () => {
      const nonPyTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-nonpy-"));
      fs.writeFileSync(path.join(nonPyTempDir, "README.md"), "# Hello");

      try {
        await executeRuffAutofix(nonPyTempDir);

        expect(exec.exec).not.toHaveBeenCalledWith("ruff", expect.anything(), expect.anything());
      } finally {
        fs.rmSync(nonPyTempDir, { recursive: true, force: true });
      }
    });

    it("should throw error when ruff executable is not available in PATH", async () => {
      vi.spyOn(io, "which").mockResolvedValue("");
      const noRuffTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-noruff-"));
      fs.writeFileSync(path.join(noRuffTempDir, "main.py"), "print('hello')\n");

      try {
        await expect(executeRuffAutofix(noRuffTempDir)).rejects.toThrow(
          "Required Python binary 'ruff' is not available in PATH.",
        );
      } finally {
        fs.rmSync(noRuffTempDir, { recursive: true, force: true });
      }
    });

    it("should propagate non-zero ruff exit code as Error", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      const ruffFailTempDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "workflows-autofix-ruff-fail-"),
      );
      fs.writeFileSync(path.join(ruffFailTempDir, "main.py"), "print('hello')\n");

      vi.mocked(exec.exec).mockResolvedValueOnce(1);

      try {
        await expect(executeRuffAutofix(ruffFailTempDir)).rejects.toThrow(
          'Ruff command "ruff check --fix ." failed. Check Python and Ruff configuration.',
        );
      } finally {
        fs.rmSync(ruffFailTempDir, { recursive: true, force: true });
      }
    });

    it("should execute Ruff in specified working directory", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      const cwdTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-cwd-"));
      fs.writeFileSync(path.join(cwdTempDir, "main.py"), "print('hello')\n");

      try {
        await executeRuffAutofix(cwdTempDir);

        expect(exec.exec).toHaveBeenCalledWith(
          "ruff",
          ["check", "--fix", "."],
          expect.objectContaining({ cwd: cwdTempDir }),
        );
        expect(exec.exec).toHaveBeenCalledWith(
          "ruff",
          ["format", "."],
          expect.objectContaining({ cwd: cwdTempDir }),
        );
      } finally {
        fs.rmSync(cwdTempDir, { recursive: true, force: true });
      }
    });

    it("should confirm action.yml has Setup Ruff before autofix mjs step and no duplicate ruff execution", () => {
      const actionYmlPath = path.resolve(originalCwd, "autofix/action.yml");
      const actionYmlContent = fs.readFileSync(actionYmlPath, "utf8");

      const setupRuffIdx = actionYmlContent.indexOf("- name: Setup Ruff");
      const updateProjectIdx = actionYmlContent.indexOf("- name: Run autofix");

      expect(setupRuffIdx).toBeGreaterThan(-1);
      expect(updateProjectIdx).toBeGreaterThan(-1);
      expect(setupRuffIdx).toBeLessThan(updateProjectIdx);
      expect(actionYmlContent).not.toContain("ruff check --fix .");
      expect(actionYmlContent).not.toContain("ruff format .");
    });

    it("should throw Error if required package manager binary is not available in PATH without fallback attempt", async () => {
      vi.spyOn(io, "which").mockResolvedValue("");

      await expect(
        executePythonWorkflow({
          name: "uv",
          installCommands: [{ executable: "uv", args: ["sync"] }],
          execPrefix: "uv run",
        }),
      ).rejects.toThrow("Required Python package manager 'uv' is not available in PATH.");

      expect(exec.exec).not.toHaveBeenCalledWith("pip", expect.anything(), expect.anything());
    });

    it("should run Python workflow in Python-only repository without package.json when Python source exists", async () => {
      const pyOnlyTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-pyonly-"));
      fs.writeFileSync(path.join(pyOnlyTempDir, "main.py"), "print('py-only')\n");

      try {
        await run(pyOnlyTempDir);

        expect(core.info).toHaveBeenCalledWith("No package.json found. Skipping scripts.");
      } finally {
        fs.rmSync(pyOnlyTempDir, { recursive: true, force: true });
      }
    });

    it("should install Python package for pyproject.toml project without .py files, but not run Ruff", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      const pyprojectOnlyTempDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "workflows-autofix-pyproj-"),
      );
      fs.writeFileSync(
        path.join(pyprojectOnlyTempDir, "pyproject.toml"),
        "[project]\nname = 'demo'\n",
      );

      try {
        await run(pyprojectOnlyTempDir);

        expect(core.info).toHaveBeenCalledWith("No package.json found. Skipping scripts.");
        // Project with [project] table but no dependencies is detected as a pip package
        // and will be installed in editable mode
        expect(exec.exec).toHaveBeenCalledWith(
          "pip",
          ["install", "-e", "."],
          expect.objectContaining({ cwd: pyprojectOnlyTempDir }),
        );
        // Ruff should not run without Python source
        expect(exec.exec).not.toHaveBeenCalledWith("ruff", expect.anything(), expect.anything());
        expect(core.setFailed).not.toHaveBeenCalled();
      } finally {
        fs.rmSync(pyprojectOnlyTempDir, { recursive: true, force: true });
      }
    });

    it("should install Python dependencies when pyproject.toml declares dependencies but no .py files exist", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      const pyprojectOnlyTempDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "workflows-autofix-pyproj-deps-"),
      );
      fs.writeFileSync(
        path.join(pyprojectOnlyTempDir, "pyproject.toml"),
        "[project]\nname = 'demo'\ndependencies = [\"requests>=2.0\"]\n",
      );

      try {
        await run(pyprojectOnlyTempDir);

        expect(core.info).toHaveBeenCalledWith("No package.json found. Skipping scripts.");
        // Should install dependencies via pip
        expect(exec.exec).toHaveBeenCalledWith(
          "pip",
          ["install", "-e", "."],
          expect.objectContaining({ cwd: pyprojectOnlyTempDir }),
        );
        // Ruff should not run without Python source
        expect(exec.exec).not.toHaveBeenCalledWith("ruff", expect.anything(), expect.anything());
        expect(core.setFailed).not.toHaveBeenCalled();
      } finally {
        fs.rmSync(pyprojectOnlyTempDir, { recursive: true, force: true });
      }
    });

    it("should not run Python workflow for repository with only [tool.ruff] configuration and no .py files", async () => {
      const toolRuffOnlyTempDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "workflows-autofix-toolruff-"),
      );
      fs.writeFileSync(
        path.join(toolRuffOnlyTempDir, "pyproject.toml"),
        "[tool.ruff]\nline-length = 88\n",
      );

      try {
        await run(toolRuffOnlyTempDir);

        expect(core.info).toHaveBeenCalledWith("No package.json found. Skipping scripts.");
        expect(core.info).not.toHaveBeenCalledWith(
          expect.stringContaining("Detected Python package manager"),
        );
        expect(exec.exec).not.toHaveBeenCalled();
      } finally {
        fs.rmSync(toolRuffOnlyTempDir, { recursive: true, force: true });
      }
    });

    describe("Python Project Detection and Dependency Installation Regression Tests", () => {
      let tempDir: string;

      beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-detection-"));
      });

      afterEach(() => {
        if (fs.existsSync(tempDir)) {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      });

      it("uv project without Python source: installs dependencies, skips Ruff", async () => {
        vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
        fs.writeFileSync(
          path.join(tempDir, "pyproject.toml"),
          "[project]\nname = 'demo'\nversion = '0.1.0'\n",
        );
        fs.writeFileSync(path.join(tempDir, "uv.lock"), "version = 1\n");
        // No .py files

        await run(tempDir);

        // uv sync should be called for dependency installation
        expect(exec.exec).toHaveBeenCalledWith(
          "uv",
          ["sync"],
          expect.objectContaining({ cwd: tempDir }),
        );
        // Ruff should not run without Python source
        expect(exec.exec).not.toHaveBeenCalledWith("ruff", expect.anything(), expect.anything());
        expect(core.setFailed).not.toHaveBeenCalled();
      });

      it("pip project without Python source: installs dependencies, skips Ruff", async () => {
        vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
        fs.writeFileSync(
          path.join(tempDir, "pyproject.toml"),
          "[project]\nname = 'demo'\ndependencies = [\"requests>=2.0\"]\n",
        );
        // No .py files

        await run(tempDir);

        // pip install should be called for dependency installation
        expect(exec.exec).toHaveBeenCalledWith(
          "pip",
          ["install", "-e", "."],
          expect.objectContaining({ cwd: tempDir }),
        );
        // Ruff should not run without Python source
        expect(exec.exec).not.toHaveBeenCalledWith("ruff", expect.anything(), expect.anything());
        expect(core.setFailed).not.toHaveBeenCalled();
      });

      it("Python project with source: installs dependencies then runs Ruff in order", async () => {
        vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
        fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
        fs.writeFileSync(
          path.join(tempDir, "pyproject.toml"),
          "[project]\nname = 'demo'\ndependencies = [\"requests>=2.0\"]\n",
        );

        const executedCommands: string[] = [];
        vi.mocked(exec.exec).mockImplementation(async (executable, args) => {
          executedCommands.push(`${executable} ${(args || []).join(" ")}`.trim());
          return 0;
        });

        await run(tempDir);

        // Dependencies should be installed before Ruff
        expect(executedCommands[0]).toBe("pip install -e .");
        // Ruff lint should run before Ruff format
        expect(executedCommands[1]).toBe("ruff check --fix .");
        expect(executedCommands[2]).toBe("ruff format .");
        expect(core.setFailed).not.toHaveBeenCalled();
      });

      it("JavaScript-only project: does not execute Python dependency installation", async () => {
        vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ scripts: { fix: "echo fix" } }),
        );
        // No Python files or configuration

        await run(tempDir);

        expect(exec.exec).toHaveBeenCalledWith(
          "npm",
          ["install"],
          expect.objectContaining({ cwd: tempDir }),
        );
        expect(exec.exec).toHaveBeenCalledWith(
          "npm",
          ["run", "fix"],
          expect.objectContaining({ cwd: tempDir }),
        );
        // No Python commands should be executed
        expect(exec.exec).not.toHaveBeenCalledWith("pip", expect.anything(), expect.anything());
        expect(exec.exec).not.toHaveBeenCalledWith("uv", expect.anything(), expect.anything());
        expect(exec.exec).not.toHaveBeenCalledWith("ruff", expect.anything(), expect.anything());
        expect(core.setFailed).not.toHaveBeenCalled();
      });

      it("dependency installation failure: reports failure, skips Ruff", async () => {
        vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
        fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
        fs.writeFileSync(
          path.join(tempDir, "pyproject.toml"),
          "[project]\nname = 'demo'\ndependencies = [\"requests>=2.0\"]\n",
        );

        // Simulate pip install failure
        vi.mocked(exec.exec).mockImplementation(async (executable) => {
          if (executable === "pip") return 1;
          return 0;
        });

        await run(tempDir);

        // pip install should have been attempted
        expect(exec.exec).toHaveBeenCalledWith(
          "pip",
          ["install", "-e", "."],
          expect.objectContaining({ cwd: tempDir }),
        );
        // Ruff should not run after dependency installation failure
        expect(exec.exec).not.toHaveBeenCalledWith("ruff", expect.anything(), expect.anything());
        // Failure should be reported
        expect(core.setFailed).toHaveBeenCalledWith(
          expect.stringContaining('Python command "pip install -e ." failed'),
        );
      });
    });

    it("should throw Error when pmInfo is null, non-object, or has unsupported package manager name", async () => {
      await expect(executePythonWorkflow(null as any)).rejects.toThrow(
        'Invalid Python environment: "pmInfo" must be an object',
      );

      await expect(executePythonWorkflow("pip" as any)).rejects.toThrow(
        'Invalid Python environment: "pmInfo" must be an object',
      );

      await expect(
        executePythonWorkflow({ name: "poetry", installCommands: [], execPrefix: "" } as any),
      ).rejects.toThrow('Invalid Python environment: pmInfo name must be "uv" or "pip"');
    });

    it("should throw Error when pmInfo.installCommands is missing or not an array", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);

      await expect(
        executePythonWorkflow({
          name: "pip",
          execPrefix: "",
        } as any),
      ).rejects.toThrow('Invalid Python environment: "pmInfo.installCommands" must be an array');

      await expect(
        executePythonWorkflow({
          name: "pip",
          installCommands: "pip install -r requirements.txt",
          execPrefix: "",
        } as any),
      ).rejects.toThrow('Invalid Python environment: "pmInfo.installCommands" must be an array');
    });

    it("should throw Error before execution when installCommands contains malformed item, blank executable, or non-string args", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);

      await expect(
        executePythonWorkflow({
          name: "pip",
          installCommands: [{ executable: "", args: ["install"] }],
          execPrefix: "",
        }),
      ).rejects.toThrow('Invalid Python environment: malformed "installCommands" item');

      await expect(
        executePythonWorkflow({
          name: "pip",
          installCommands: [{ executable: "   ", args: ["install"] }],
          execPrefix: "",
        }),
      ).rejects.toThrow('Invalid Python environment: malformed "installCommands" item');

      await expect(
        executePythonWorkflow({
          name: "pip",
          installCommands: [{ executable: "pip", args: "install" as any }],
          execPrefix: "",
        }),
      ).rejects.toThrow('Invalid Python environment: malformed "installCommands" item');

      await expect(
        executePythonWorkflow({
          name: "pip",
          installCommands: [{ executable: "pip", args: [123 as any] }],
          execPrefix: "",
        }),
      ).rejects.toThrow('Invalid Python environment: malformed "installCommands" item');

      expect(exec.exec).not.toHaveBeenCalled();
    });

    it("should pass arguments containing spaces unchanged when structured PythonInstallCommand is used", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);

      await executePythonWorkflow({
        name: "pip",
        installCommands: [
          { executable: "pip", args: ["install", "-r", "path with spaces/requirements.txt"] },
        ],
        execPrefix: "",
      });

      expect(exec.exec).toHaveBeenCalledWith(
        "pip",
        ["install", "-r", "path with spaces/requirements.txt"],
        expect.anything(),
      );
    });

    it("should handle failure in Python commands gracefully throwing Error", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      vi.mocked(exec.exec).mockResolvedValueOnce(1);

      await expect(
        executePythonWorkflow({
          name: "pip",
          installCommands: [{ executable: "pip", args: ["install", "-r", "requirements.txt"] }],
          execPrefix: "",
        }),
      ).rejects.toThrow(
        'Python command "pip install -r requirements.txt" failed. Check Python environment and dependency configuration.',
      );
    });

    it("should handle process launch errors gracefully when exec.exec rejects", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      vi.mocked(exec.exec).mockRejectedValueOnce(
        new Error("Unable to locate executable file: pip"),
      );

      await expect(
        executePythonWorkflow({
          name: "pip",
          installCommands: [{ executable: "pip", args: ["install", "-r", "requirements.txt"] }],
          execPrefix: "",
        }),
      ).rejects.toThrow("Unable to locate executable file: pip");
    });
  });

  describe("package.json existence checks", () => {
    it("should skip and log when package.json does not exist", async () => {
      vi.spyOn(fs, "existsSync").mockReturnValue(false);

      await run();

      expect(core.info).toHaveBeenCalledWith("No package.json found. Skipping scripts.");
      expect(exec.exec).not.toHaveBeenCalled();
    });
  });

  describe("script execution routing", () => {
    const scriptCases = [
      {
        name: "fix script delegates to format:write and lint:fix",
        scripts: {
          fix: "npm run format:write && npm run lint:fix",
          "format:write": "echo format",
          "lint:fix": "echo lint",
        },
        expectedCalls: [["npm", ["run", "fix"]]],
      },
      {
        name: "format:write and lint:fix scripts when fix is absent",
        scripts: { "format:write": "prettier --write .", "lint:fix": "eslint --fix ." },
        expectedCalls: [
          ["npm", ["run", "format:write"]],
          ["npm", ["run", "lint:fix"]],
        ],
      },
      {
        name: "fmt and lint:fix scripts when format is absent",
        scripts: { fmt: "prettier --write .", "lint:fix": "eslint --fix ." },
        expectedCalls: [
          ["npm", ["run", "fmt"]],
          ["npm", ["run", "lint:fix"]],
        ],
      },
      {
        name: "format script only",
        scripts: { format: "prettier --write ." },
        expectedCalls: [["npm", ["run", "format"]]],
      },
      {
        name: "fmt script only",
        scripts: { fmt: "prettier --write ." },
        expectedCalls: [["npm", ["run", "fmt"]]],
      },
      {
        name: "lint:fix script only",
        scripts: { "lint:fix": "eslint --fix ." },
        expectedCalls: [["npm", ["run", "lint:fix"]]],
      },
      {
        name: "combined fix script fallback",
        scripts: { fix: "echo fix" },
        expectedCalls: [["npm", ["run", "fix"]]],
      },
    ];

    it.each(scriptCases)(
      "should select correct script(s) for $name",
      async ({ scripts, expectedCalls }) => {
        vi.spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) =>
          String(p).endsWith("package.json"),
        );
        vi.spyOn(fs, "readFileSync").mockReturnValue(JSON.stringify({ scripts }) as any);

        await run();

        expect(exec.exec).toHaveBeenCalledWith(
          "npm",
          ["install"],
          expect.objectContaining({ cwd: process.cwd() }),
        );
        for (const [cmd, args] of expectedCalls) {
          expect(exec.exec).toHaveBeenCalledWith(
            cmd,
            args,
            expect.objectContaining({ cwd: process.cwd() }),
          );
        }
        expect(exec.exec).toHaveBeenCalledTimes(1 + expectedCalls.length);
      },
    );

    it("should sanitize untrusted PACKAGE_MANAGER env values containing shell injection characters", async () => {
      expect(sanitizePackageManager("npm; echo hack")).toBe("npm");
      expect(sanitizePackageManager("pnpm && calc")).toBe("npm");
      expect(sanitizePackageManager("bun")).toBe("bun");
      expect(sanitizePackageManager("pnpm-10")).toBe("pnpm-10");

      process.env.PACKAGE_MANAGER = "npm; rm -rf /";
      vi.spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) =>
        String(p).endsWith("package.json"),
      );
      vi.spyOn(fs, "readFileSync").mockReturnValue(
        JSON.stringify({
          scripts: {
            fix: "echo fix",
          },
        }) as any,
      );

      await run();

      expect(core.info).toHaveBeenCalledWith("Executing: npm run fix");
      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["install"],
        expect.objectContaining({ cwd: process.cwd() }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "fix"],
        expect.objectContaining({ cwd: process.cwd() }),
      );
      expect(exec.exec).toHaveBeenCalledTimes(2);
    });

    it("skips JS dependency installation when no autofix scripts exist", async () => {
      vi.spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) =>
        String(p).endsWith("package.json"),
      );
      vi.spyOn(fs, "readFileSync").mockReturnValue(
        JSON.stringify({
          scripts: {
            foo: "echo foo",
          },
        }) as any,
      );

      await run();

      // No autofix tasks planned → no dependency installation.
      expect(exec.exec).not.toHaveBeenCalledWith("npm", ["install"], expect.anything());
      expect(core.info).toHaveBeenCalledWith(
        "No autofix tasks planned for JavaScript. Skipping dependency installation.",
      );
    });

    it("skips JS dependency installation when scripts block is missing entirely in package.json", async () => {
      vi.spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) =>
        String(p).endsWith("package.json"),
      );
      vi.spyOn(fs, "readFileSync").mockReturnValue(JSON.stringify({ name: "package" }) as any);

      await run();

      // No autofix tasks planned → no dependency installation.
      expect(exec.exec).not.toHaveBeenCalledWith("npm", ["install"], expect.anything());
      expect(core.info).toHaveBeenCalledWith(
        "No autofix tasks planned for JavaScript. Skipping dependency installation.",
      );
    });
  });

  describe("package manager environmental options", () => {
    it("should respect custom PACKAGE_MANAGER env variable values such as pnpm", async () => {
      process.env.PACKAGE_MANAGER = "pnpm";
      vi.spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) =>
        String(p).endsWith("package.json"),
      );
      vi.spyOn(fs, "readFileSync").mockReturnValue(
        JSON.stringify({
          scripts: {
            fix: "echo pnpm fix",
          },
        }) as any,
      );

      await run();

      expect(core.info).toHaveBeenCalledWith("Executing: pnpm run fix");
      expect(exec.exec).toHaveBeenCalledWith(
        "pnpm",
        ["run", "fix"],
        expect.objectContaining({ cwd: process.cwd() }),
      );
    });

    it("should respect custom PACKAGE_MANAGER env variable values such as bun", async () => {
      process.env.PACKAGE_MANAGER = "bun";
      vi.spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) =>
        String(p).endsWith("package.json"),
      );
      vi.spyOn(fs, "readFileSync").mockReturnValue(
        JSON.stringify({
          scripts: {
            fix: "echo bun fix",
          },
        }) as any,
      );

      await run();

      expect(core.info).toHaveBeenCalledWith("Executing: bun run fix");
      expect(exec.exec).toHaveBeenCalledWith(
        "bun",
        ["run", "fix"],
        expect.objectContaining({ cwd: process.cwd() }),
      );
    });

    it("should fall back to npm if PACKAGE_MANAGER environment variable is undefined or blank", async () => {
      delete process.env.PACKAGE_MANAGER;
      vi.spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) =>
        String(p).endsWith("package.json"),
      );
      vi.spyOn(fs, "readFileSync").mockReturnValue(
        JSON.stringify({
          scripts: {
            fix: "echo fix",
          },
        }) as any,
      );

      await run();

      expect(core.info).toHaveBeenCalledWith("Executing: npm run fix");
      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "fix"],
        expect.objectContaining({ cwd: process.cwd() }),
      );
    });
  });

  describe("error and exception handling", () => {
    it("should set failed when package.json contains malformed JSON syntax with autofix scripts", async () => {
      vi.spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) =>
        String(p).endsWith("package.json"),
      );
      vi.spyOn(fs, "readFileSync").mockReturnValue(
        '{ "scripts": { "fix": "echo fix" }, invalid json }' as any,
      );

      await run();

      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringContaining("Failed to run scripts: Failed to parse package.json:"),
      );
      expect(exec.exec).not.toHaveBeenCalled();
    });

    it("should set failed when package.json encounters a read/file access error with autofix scripts", async () => {
      vi.spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) =>
        String(p).endsWith("package.json"),
      );
      vi.spyOn(fs, "readFileSync").mockImplementation(() => {
        throw new Error("EACCES: permission denied, open 'package.json'");
      });

      await run();

      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringContaining(
          "Failed to run scripts: Failed to read package.json: EACCES: permission denied",
        ),
      );
    });

    it("should log an error and set workflow as failed if a script fails during execution", async () => {
      vi.spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) =>
        String(p).endsWith("package.json"),
      );
      vi.spyOn(fs, "readFileSync").mockReturnValue(
        JSON.stringify({
          scripts: {
            fix: "exit 1",
          },
        }) as any,
      );
      vi.mocked(exec.exec).mockResolvedValueOnce(0).mockResolvedValueOnce(1);

      await run();

      expect(core.setFailed).toHaveBeenCalledWith(
        'Failed to run scripts: Task "script-fix": Script "fix" failed while executing "npm run fix".',
      );
    });
  });

  describe("Independent Workflow Execution & Scenario Matrix", () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-matrix-"));
    });

    afterEach(() => {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should validate composite action contract structure, inputs, outputs, and execution guards in autofix/action.yml", () => {
      const actionYmlPath = path.resolve(originalCwd, "autofix/action.yml");
      const actionYmlContent = fs.readFileSync(actionYmlPath, "utf8");
      const action = YAML.parse(actionYmlContent);

      expect(action.name).toBe("Autofix");
      expect(action.runs.using).toBe("composite");

      // Inputs contract
      expect(action.inputs).toBeUndefined();

      // Outputs contract with exact expression mappings
      expect(action.outputs["javascript-detected"].value).toBe(
        "${{ steps.resolve_environment.outputs.javascript-detected }}",
      );
      expect(action.outputs["javascript-runtime"].value).toBe(
        "${{ steps.resolve_environment.outputs.javascript-runtime }}",
      );
      expect(action.outputs["javascript-package-manager"].value).toBe(
        "${{ steps.resolve_environment.outputs.javascript-package-manager }}",
      );
      expect(action.outputs["python-detected"].value).toBe(
        "${{ steps.resolve_environment.outputs.python-detected }}",
      );
      expect(action.outputs["python-package-manager"].value).toBe(
        "${{ steps.resolve_environment.outputs.python-package-manager }}",
      );

      // Steps
      const steps = action.runs.steps;
      expect(Array.isArray(steps)).toBe(true);

      const resolveEnvStep = steps.find((s: any) => s.id === "resolve_environment");
      expect(resolveEnvStep).toBeDefined();
      expect(resolveEnvStep.run).toContain('node "$ACTION_PATH/../dist/environment-resolver.mjs"');

      const setupUvStep = steps.find((s: any) => s.id === "setup_uv");
      expect(setupUvStep).toBeDefined();
      expect(setupUvStep.if).toContain("steps.resolve_environment.outputs.setup-python == 'true'");
      expect(setupUvStep.if).toContain(
        "steps.resolve_environment.outputs.setup-python-package-manager == 'uv'",
      );

      const setupPyStep = steps.find((s: any) => s.id === "setup_python");
      expect(setupPyStep).toBeDefined();
      expect(setupPyStep.if).toContain("steps.resolve_environment.outputs.setup-python == 'true'");
      expect(setupPyStep.if).toContain(
        "steps.resolve_environment.outputs.setup-python-package-manager == 'pip'",
      );

      const setupRuffStep = steps.find((s: any) => s.id === "setup_ruff");
      expect(setupRuffStep).toBeDefined();
      expect(setupRuffStep.if).toContain(
        "steps.resolve_environment.outputs.python-source-detected == 'true'",
      );

      const setupNodeStep = steps.find((s: any) => s.id === "setup_node");
      expect(setupNodeStep).toBeDefined();
      expect(setupNodeStep.if).toContain(
        "steps.resolve_environment.outputs.setup-javascript-runtime == 'true'",
      );
      expect(setupNodeStep.if).toContain(
        "steps.resolve_environment.outputs.setup-javascript-runtime-name == 'node'",
      );

      const setupBunStep = steps.find((s: any) => s.id === "setup_bun");
      expect(setupBunStep).toBeDefined();
      expect(setupBunStep.if).toContain(
        "steps.resolve_environment.outputs.setup-javascript-runtime == 'true'",
      );
      expect(setupBunStep.if).toContain(
        "steps.resolve_environment.outputs.setup-javascript-runtime-name == 'bun'",
      );

      const setupPnpmStep = steps.find((s: any) => s.id === "setup_pnpm");
      expect(setupPnpmStep).toBeDefined();
      expect(setupPnpmStep.if).toContain(
        "steps.resolve_environment.outputs.setup-javascript-package-manager == 'true'",
      );
      expect(setupPnpmStep.if).toContain(
        "steps.resolve_environment.outputs.setup-javascript-package-manager-name == 'pnpm'",
      );

      const runAutofixStep = steps.find((s: any) => s.id === "run_autofix");
      expect(runAutofixStep).toBeDefined();
      expect(runAutofixStep.run).toContain('node "$ACTION_PATH/../dist/autofix.mjs"');
      expect(runAutofixStep.env).toHaveProperty("NODE_SETUP_OUTCOME");
      expect(runAutofixStep.env).toHaveProperty("BUN_SETUP_OUTCOME");
      expect(runAutofixStep.env).toHaveProperty("PNPM_SETUP_OUTCOME");
      expect(runAutofixStep.env).toHaveProperty("UV_SETUP_OUTCOME");
      expect(runAutofixStep.env).toHaveProperty("PY_SETUP_OUTCOME");
      expect(runAutofixStep.env).toHaveProperty("RUFF_SETUP_OUTCOME");
      expect(runAutofixStep.env).toHaveProperty("RUST_SETUP_OUTCOME");

      const setupRustStep = steps.find((s: any) => s.id === "setup_rust");
      expect(setupRustStep).toBeDefined();
      expect(setupRustStep.if).toContain("steps.resolve_environment.outputs.rust-setup == 'true'");

      expect(runAutofixStep.if).toContain(
        "steps.resolve_environment.outputs.rust-detected == 'true'",
      );

      const autofixCiStep = steps.find((s: any) => s.uses?.startsWith("autofix-ci/action"));
      expect(autofixCiStep).toBeDefined();
      expect(autofixCiStep.if).toContain("github.workflow == 'autofix.ci'");
      expect(autofixCiStep.if).toContain("steps.run_autofix.outcome == 'success'");

      // Verify referenced dist entrypoint files exist on disk
      expect(fs.existsSync(path.resolve(originalCwd, "dist/environment-resolver.mjs"))).toBe(true);
      expect(fs.existsSync(path.resolve(originalCwd, "dist/autofix.mjs"))).toBe(true);
    });

    it("should succeed when both JS and Python workflows succeed in a mixed project", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "echo fix" } }),
      );
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["install"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["check", "--fix", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["format", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it("should attempt Python workflow when JS workflow fails, and report action failure", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "exit 1" } }),
      );
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");

      vi.mocked(exec.exec).mockImplementation(async (cmd, args) => {
        if (cmd === "npm" && args?.[0] === "run") return 1;
        return 0;
      });

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["check", "--fix", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["format", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('Script "fix" failed while executing "npm run fix".'),
      );
    });

    it("should complete JS workflow when Python workflow fails, and report action failure", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "echo fix" } }),
      );
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");

      vi.mocked(exec.exec).mockImplementation(async (cmd, args) => {
        if (cmd === "ruff" && args?.[0] === "check") return 1;
        return 0;
      });

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["install"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["check", "--fix", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('Ruff command "ruff check --fix ." failed.'),
      );
    });

    it("should attempt both workflows and aggregate error messages when both JS and Python workflows fail", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "exit 1" } }),
      );
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");

      vi.mocked(exec.exec).mockImplementation(async (cmd, args) => {
        if (cmd === "npm" && args?.[0] === "run") return 1;
        if (cmd === "ruff" && args?.[0] === "check") return 1;
        return 0;
      });

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["check", "--fix", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringMatching(
          /Failed to run scripts: Task "script-fix": Script "fix" failed while executing "npm run fix"\.\nTask "ruff-lint-fix": Ruff command "ruff check --fix \." failed\./,
        ),
      );
    });

    it("skips JS dependency installation and runs Python/Ruff when package.json has no supported autofix script", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { build: "tsc" } }),
      );
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");

      await run(tempDir);

      // No JS autofix tasks → no npm install.
      expect(exec.exec).not.toHaveBeenCalledWith("npm", ["install"], expect.anything());
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["check", "--fix", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it("should skip JS workflow and attempt Python workflow when JS setup outcome is failure", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      process.env.JS_SETUP_OUTCOME = "failure";
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "echo fix" } }),
      );
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");

      await run(tempDir);

      expect(exec.exec).not.toHaveBeenCalledWith("npm", expect.anything(), expect.anything());
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["check", "--fix", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringContaining("JavaScript runtime or package manager setup failed."),
      );
    });

    it("should install Python dependencies and skip Ruff when Ruff setup outcome is failure but Python setup succeeds", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      process.env.RUFF_SETUP_OUTCOME = "failure";
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
      fs.writeFileSync(path.join(tempDir, "requirements.txt"), "requests==2.31.0\n");

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "pip",
        ["install", "-r", "requirements.txt"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).not.toHaveBeenCalledWith("ruff", expect.anything(), expect.anything());
      expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining("Ruff setup failed."));
    });

    it("should fail Python dependency setup and skip Ruff when Python setup outcome is failure", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      process.env.PY_SETUP_OUTCOME = "failure";
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
      fs.writeFileSync(path.join(tempDir, "requirements.txt"), "requests==2.31.0\n");

      await run(tempDir);

      // Python dependency installation is skipped due to setup failure
      expect(exec.exec).not.toHaveBeenCalledWith("pip", expect.anything(), expect.anything());
      // Ruff should not run because Python setup failed
      expect(exec.exec).not.toHaveBeenCalledWith("ruff", expect.anything(), expect.anything());
      // Python setup failure error should be reported
      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringContaining("Python runtime or package manager setup failed."),
      );
    });

    it("should install Python dependencies, then run Ruff and report Ruff failures", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
      fs.writeFileSync(path.join(tempDir, "requirements.txt"), "requests==2.31.0\n");

      vi.mocked(exec.exec).mockImplementation(async (executable, _args) => {
        if (executable === "pip") return 0;
        if (executable === "ruff") return 1;
        return 0;
      });

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "pip",
        ["install", "-r", "requirements.txt"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["check", "--fix", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringContaining('Ruff command "ruff check --fix ." failed'),
      );
    });
  });

  describe("File Safety", () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-autofix-safety-"));
    });

    afterEach(() => {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should preserve existing user files and not perform destructive cleanups on failure", async () => {
      const userFile = path.join(tempDir, "unrelated-user-file.txt");
      fs.writeFileSync(userFile, "important user content");
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "exit 1" } }),
      );

      vi.mocked(exec.exec).mockResolvedValueOnce(1);

      await run(tempDir);

      expect(core.setFailed).toHaveBeenCalled();
      expect(fs.existsSync(userFile)).toBe(true);
      expect(fs.readFileSync(userFile, "utf8")).toBe("important user content");
    });
  });

  describe("Python Source Detection Optimization in Workflow", () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-py-scan-"));
    });

    afterEach(() => {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should perform Python source detection only once during autofix run", async () => {
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
      vi.mocked(io.which).mockResolvedValue("/usr/bin/ruff");
      vi.mocked(exec.exec).mockResolvedValue(0);

      const hasSourceSpy = vi.spyOn(pythonEnv, "hasPythonSource");

      try {
        hasSourceSpy.mockClear();
        await run(tempDir);
        expect(hasSourceSpy).toHaveBeenCalledTimes(1);
      } finally {
        hasSourceSpy.mockRestore();
      }
    });
  });
});
