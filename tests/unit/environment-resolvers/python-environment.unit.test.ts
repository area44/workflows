/**
 * Unit tests for Python environment resolution (`src/python-env/`).
 *
 * Validates observable behavior:
 * - Python project detection via pyproject.toml [project], requirements.txt, setup.py, setup.cfg, uv.lock
 * - Package manager selection: uv (valid project + uv.lock/tool config) vs pip (fallback)
 * - uv.lock without valid pyproject.toml fails closed
 * - Source-only Python projects are detected (hasSource) but may not be installable projects
 * - installCommands validation (malformed items rejected)
 *
 * Each test creates an isolated temp directory and restores `process.cwd()`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { resolvePythonEnvironment, validateInstallCommands } from "@/python-env";

let originalCwd: string;
let tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `py-env-${process.pid}-`));
  tempDirs.push(dir);
  return dir;
}

function writeFile(dir: string, name: string, content: string): void {
  fs.writeFileSync(path.join(dir, name), content, "utf8");
}

afterEach(() => {
  process.chdir(originalCwd);
  vi.restoreAllMocks();
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

beforeAll(() => {
  originalCwd = process.cwd();
});

describe("resolvePythonEnvironment — detection", () => {
  it("reports not detected when no Python signals exist", () => {
    const dir = tempDir();
    writeFile(dir, "README.md", "# empty\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolvePythonEnvironment();
      expect(env.detected).toBe(false);
      expect(env.packageManager).toBeNull();
      expect(env.hasSource).toBe(false);
    } finally {
      process.chdir(prev);
    }
  });

  it("detects a Python project via pyproject.toml [project] and selects pip", () => {
    const dir = tempDir();
    writeFile(
      dir,
      "pyproject.toml",
      `[project]\nname = "demo"\nversion = "0.1.0"\n\n[build-system]\nrequires = ["setuptools"]\nbuild-backend = "setuptools.build_meta"\n`,
    );
    writeFile(dir, "main.py", "print('hi')\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolvePythonEnvironment();
      expect(env.detected).toBe(true);
      expect(env.hasSource).toBe(true);
      expect(env.packageManager?.name).toBe("pip");
    } finally {
      process.chdir(prev);
    }
  });

  it("detects a Python project via requirements.txt alone (source + manifest)", () => {
    const dir = tempDir();
    writeFile(dir, "requirements.txt", "requests==2.31.0\n");
    writeFile(dir, "main.py", "print('hi')\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolvePythonEnvironment();
      expect(env.detected).toBe(true);
      expect(env.hasSource).toBe(true);
      expect(env.packageManager?.name).toBe("pip");
    } finally {
      process.chdir(prev);
    }
  });

  it("detects source-only Python project without manifest (hasSource true, detected true via standalone fallback)", () => {
    const dir = tempDir();
    writeFile(dir, "main.py", "print('hi')\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolvePythonEnvironment();
      // Source-only Python project is detected via the standalone pip fallback.
      expect(env.hasSource).toBe(true);
      expect(env.detected).toBe(true);
      expect(env.packageManager?.name).toBe("pip");
    } finally {
      process.chdir(prev);
    }
  });

  it("detects uv when uv.lock exists with a valid pyproject.toml", () => {
    const dir = tempDir();
    writeFile(
      dir,
      "pyproject.toml",
      `[project]\nname = "demo"\nversion = "0.1.0"\n\n[build-system]\nrequires = ["setuptools"]\nbuild-backend = "setuptools.build_meta"\n`,
    );
    writeFile(dir, "uv.lock", 'version = 1\nrequires-python = ">=3.12"\n');
    writeFile(dir, "main.py", "print('hi')\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolvePythonEnvironment();
      expect(env.detected).toBe(true);
      expect(env.packageManager?.name).toBe("uv");
    } finally {
      process.chdir(prev);
    }
  });
});

describe("resolvePythonEnvironment — fail-closed validation", () => {
  it("fails closed when uv.lock exists without a valid pyproject.toml", () => {
    const dir = tempDir();
    writeFile(dir, "uv.lock", 'version = 1\nrequires-python = ">=3.12"\n');
    writeFile(dir, "main.py", "print('hi')\n");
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
});

describe("validateInstallCommands", () => {
  it("throws when installCommands is not an array", () => {
    expect(() => validateInstallCommands(null)).toThrow(
      'Invalid Python environment: "pmInfo.installCommands" must be an array',
    );
    expect(() => validateInstallCommands("not-an-array")).toThrow(
      'Invalid Python environment: "pmInfo.installCommands" must be an array',
    );
    expect(() => validateInstallCommands(42)).toThrow(
      'Invalid Python environment: "pmInfo.installCommands" must be an array',
    );
    expect(() => validateInstallCommands({})).toThrow(
      'Invalid Python environment: "pmInfo.installCommands" must be an array',
    );
  });

  it("throws when an install command is missing executable", () => {
    expect(() => validateInstallCommands([{ args: [] }])).toThrow(
      'Invalid Python environment: malformed "installCommands" item',
    );
  });

  it("throws when an install command has empty executable", () => {
    expect(() => validateInstallCommands([{ executable: "", args: [] }])).toThrow(
      'Invalid Python environment: malformed "installCommands" item',
    );
    expect(() => validateInstallCommands([{ executable: "   ", args: [] }])).toThrow(
      'Invalid Python environment: malformed "installCommands" item',
    );
  });

  it("throws when install command args is not an array", () => {
    expect(() => validateInstallCommands([{ executable: "uv", args: "not-an-array" }])).toThrow(
      'Invalid Python environment: malformed "installCommands" item',
    );
    expect(() => validateInstallCommands([{ executable: "uv", args: 42 }])).toThrow(
      'Invalid Python environment: malformed "installCommands" item',
    );
  });

  it("throws when install command args contains non-string", () => {
    expect(() => validateInstallCommands([{ executable: "uv", args: ["sync", 42] }])).toThrow(
      'Invalid Python environment: malformed "installCommands" item',
    );
  });

  it("accepts a valid install command", () => {
    expect(() => validateInstallCommands([{ executable: "uv", args: ["sync"] }])).not.toThrow();
  });
});

describe("resolvePythonEnvironment — installCommands validation", () => {
  it("returns install commands with valid structure from a real project", () => {
    const dir = tempDir();
    writeFile(
      dir,
      "pyproject.toml",
      `[project]\nname = "demo"\nversion = "0.1.0"\n\n[build-system]\nrequires = ["setuptools"]\nbuild-backend = "setuptools.build_meta"\n`,
    );
    writeFile(dir, "main.py", "print('hi')\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolvePythonEnvironment();
      // pip install commands must each be { executable: string, args: string[] }
      expect(env.packageManager).not.toBeNull();
      const pm = env.packageManager!;
      expect(pm.installCommands.length).toBeGreaterThan(0);
      for (const cmd of pm.installCommands) {
        expect(typeof cmd.executable).toBe("string");
        expect(cmd.executable.trim().length).toBeGreaterThan(0);
        expect(Array.isArray(cmd.args)).toBe(true);
        for (const arg of cmd.args) {
          expect(typeof arg).toBe("string");
        }
      }
    } finally {
      process.chdir(prev);
    }
  });
});
