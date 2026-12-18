import { which } from "@actions/io";
import { createScenario, cleanupScenarios, presets } from "@tests/helpers/scenario";
import { execSync } from "node:child_process";
/**
 * Security tests — provider failure isolation.
 *
 * Validates that one language's failure does not suppress another's diagnostics
 * (aggregated diagnostics invariant), and that setup failures in one domain do
 * not take down unrelated domains.
 *
 * Runs locally against `src/autofix/providers/` and `src/autofix/index.ts`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DIST_AUTOFIX = path.resolve("dist/autofix.mjs");

let createdDirs: string[] = [];

/**
 * Creates a mock Ruff executable in a temporary directory and returns the
 * directory path. The mock accepts any arguments and exits 0, simulating
 * a successful ruff run without requiring the real tool to be installed.
 * The caller is responsible for cleaning up the temp directory.
 */
function createMockRuffDir(): string {
  const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), `mock-ruff-${process.pid}-`));
  const ruffScript = process.platform === "win32" ? "ruff.cmd" : "ruff";
  const ruffPath = path.join(mockDir, ruffScript);
  if (process.platform === "win32") {
    // Windows batch file that exits 0
    fs.writeFileSync(ruffPath, "@echo off\necho [mock-ruff] args: %*\nexit /b 0\r\n", "utf8");
  } else {
    // POSIX shell script that exits 0
    fs.writeFileSync(ruffPath, '#!/bin/sh\necho "[mock-ruff] args: $*"\nexit 0\n', "utf8");
    fs.chmodSync(ruffPath, 0o755);
  }
  return mockDir;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  for (const dir of createdDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  createdDirs = [];
  cleanupScenarios();
});

function setEnv(overrides: Record<string, string> = {}): Record<string, string> {
  const env = { ...process.env };
  delete env.NODE_ENV;
  return {
    ...env,
    GITHUB_ACTION_PATH: "autofix",
    GITHUB_OUTPUT: path.join(os.tmpdir(), `sec-provider-${process.pid}-${Date.now()}.txt`),
    RUNNER_TEMP: os.tmpdir(),
    ...overrides,
  };
}

function runAutofix(dir: string, env: Record<string, string>): { code: number; output: string } {
  const outFile = path.join(os.tmpdir(), `sec-provider-run-${process.pid}-${Date.now()}.txt`);
  const fullEnv = { ...env, GITHUB_OUTPUT: outFile };
  let code: number;
  let output = "";
  try {
    output = execSync(`node "${DIST_AUTOFIX}"`, {
      cwd: dir,
      env: fullEnv,
      encoding: "utf8",
    }) as string;
    code = 0;
  } catch (err: any) {
    code = (err as { status?: number }).status ?? 1;
    output = String((err as { stdout?: string | Buffer }).stdout ?? "");
  }
  return { code, output };
}

describe("Provider failure isolation", () => {
  it("a JS project with an unreadable package.json fails closed but reports the diagnostic", () => {
    const dir = createScenario(
      presets.jsBasicNpm({
        files: {
          "package.json": "{ not valid json }\n",
        },
      }),
    );
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv();
      const { code, output } = runAutofix(dir, env);
      expect(code).not.toBe(0);
      // The failure is surfaced as a diagnostic (fail-closed, no silent pass).
      expect(output.length).toBeGreaterThan(0);
    } finally {
      process.chdir(prev);
    }
  });

  it("Python source-only project (no installable manifest) skips dependency installation", async () => {
    // Source-only = Python source files exist, but no project manifest
    // (no pyproject.toml, requirements.txt, setup.py, setup.cfg, etc.)
    const dir = createScenario(
      presets.noSource({
        files: {
          "main.py": "print('hello')\n",
          "utils.py": "def add(a, b): return a + b\n",
        },
      }),
    );
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      // Provision a mock Ruff so the Python provider can execute lint/format
      // without requiring the real tool. This isolates the test from CI toolchain.
      const mockRuffDir = createMockRuffDir();
      try {
        const env = setEnv();
        // Prepend mock Ruff dir to PATH so it's found first.
        env.PATH = `${mockRuffDir}${path.delimiter}${env.PATH}`;
        const { code, output } = runAutofix(dir, env);
        // Source-only Python project is detected but not an installable project;
        // the action should not attempt dependency installation.
        expect(code).toBe(0);
        // Verify no dependency installation was attempted
        expect(output).not.toContain("pip install");
        expect(output).not.toContain("uv sync");
        expect(output).not.toContain("poetry install");
        // Verify Ruff was invoked (lint and/or format)
        expect(output).toContain("[mock-ruff]");
      } finally {
        // Clean up mock Ruff directory
        fs.rmSync(mockRuffDir, { recursive: true, force: true });
      }
    } finally {
      process.chdir(prev);
    }
  });

  it("no-source project succeeds with no diagnostics", () => {
    const dir = createScenario(presets.noSource());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv();
      const { code, output } = runAutofix(dir, env);
      expect(code).toBe(0);
      // No package.json means no scripts to run.
      expect(output).toContain("No package.json found. Skipping scripts.");
    } finally {
      process.chdir(prev);
    }
  });
});
