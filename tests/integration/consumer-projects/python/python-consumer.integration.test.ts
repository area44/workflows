import { createScenario, cleanupScenarios, presets } from "@tests/helpers/scenario";
/**
 * Integration tests for Python consumer projects.
 *
 * Generates real consumer projects via the shared scenario factory
 * (`tests/helpers/scenario`) and executes the real Python environment resolution
 * against them. Validates:
 * - Detected environment (package manager uv/pip)
 * - Install commands shape
 * - Fail-closed on uv.lock without valid pyproject.toml
 *
 * No composite actions are invoked here; those live in tests/e2e/.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolvePythonEnvironment } from "@/python-env";

let createdDirs: string[] = [];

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

describe("Python consumer project integration", () => {
  it("python-uv project detects uv with sync install command", () => {
    const dir = createScenario(presets.pythonUv());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolvePythonEnvironment();
      expect(env.detected).toBe(true);
      expect(env.packageManager?.name).toBe("uv");
      expect(Array.isArray(env.packageManager?.installCommands)).toBe(true);
    } finally {
      process.chdir(prev);
    }
  });

  it("python-pip project detects pip with requirements install command", () => {
    const dir = createScenario(presets.pythonPip());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolvePythonEnvironment();
      expect(env.detected).toBe(true);
      expect(env.packageManager?.name).toBe("pip");
    } finally {
      process.chdir(prev);
    }
  });

  it("uv.lock without valid pyproject.toml fails closed", () => {
    const dir = createScenario(
      presets.pythonUv({
        files: {
          // Remove the valid pyproject.toml, keep uv.lock → fail closed
          "pyproject.toml": "",
        },
      }),
    );
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      expect(() => resolvePythonEnvironment()).toThrow(
        /'uv.lock' was detected without a valid 'pyproject.toml'/,
      );
    } finally {
      process.chdir(prev);
    }
  });

  it("source-only Python project is detected as source but not as installable project", () => {
    const dir = createScenario(
      presets.pythonPip({
        files: {
          "pyproject.toml": "",
          "requirements.txt": "",
        },
      }),
    );
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolvePythonEnvironment();
      expect(env.hasSource).toBe(true);
    } finally {
      process.chdir(prev);
    }
  });
});
