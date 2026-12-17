/**
 * Contract tests for environment resolution behavior.
 *
 * These tests validate the observable, documented behavior of `resolveEnvironment`
 * and `validateEnvironment` from `src/environment-resolver.ts`:
 * - Independent JS/Python/Rust domain resolution
 * - Fail-closed validation on contradictory configuration
 * - Pure setup-plan derivation from a resolved environment
 * - Observable outputs (runtime, package manager, toolchain)
 *
 * Implementation details (exact signal precedence internals) are asserted only
 * where they are part of the documented behavioral contract.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import {
  createSetupPlan,
  resolveEnvironment,
  validateEnvironment,
  type ResolvedEnvironment,
} from "@/environment-resolver";

function tempDir(prefix = "env-contract-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePkg(dir: string, pkg: Record<string, unknown>): void {
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg), "utf8");
}

function writeToml(dir: string, filename: string, content: string): void {
  fs.writeFileSync(path.join(dir, filename), content, "utf8");
}

function resolvedEnvInDir(dir: string): ResolvedEnvironment {
  const prev = process.cwd();
  process.chdir(dir);
  try {
    return resolveEnvironment();
  } finally {
    process.chdir(prev);
  }
}

describe("environment resolution contract — independent domains", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports no environment when repo has no JS/Python/Rust signals", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "README.md"), "# empty\n", "utf8");
    const env = resolvedEnvInDir(dir);
    expect(env.javascript.detected).toBe(false);
    expect(env.python.detected).toBe(false);
    expect(env.rust.detected).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("detects a JavaScript project via package.json and resolves npm by default", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true });
    const env = resolvedEnvInDir(dir);
    expect(env.javascript.detected).toBe(true);
    expect(env.javascript.runtime.name).toBe("node");
    expect(env.javascript.packageManager.name).toBe("npm");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("detects a Python project via pyproject.toml [project]", () => {
    const dir = tempDir();
    writeToml(
      dir,
      "pyproject.toml",
      `[project]\nname = "demo"\nversion = "0.1.0"\n\n[build-system]\nrequires = ["setuptools"]\nbuild-backend = "setuptools.build_meta"\n`,
    );
    fs.writeFileSync(path.join(dir, "main.py"), "print('hi')\n", "utf8");
    const env = resolvedEnvInDir(dir);
    expect(env.python.detected).toBe(true);
    expect(env.python.packageManager?.name).toBe("pip");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("detects a Rust project via Cargo.toml", () => {
    const dir = tempDir();
    writeToml(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n');
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "main.rs"), "fn main() {}\n", "utf8");
    const env = resolvedEnvInDir(dir);
    expect(env.rust.detected).toBe(true);
    expect(env.rust.hasProject).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("environment resolution contract — fail-closed validation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fails closed on contradictory bun/npm runtime+package-manager combination", () => {
    const dir = tempDir();
    writePkg(dir, {
      name: "demo",
      version: "1.0.0",
      private: true,
      packageManager: "npm",
      devEngines: { runtime: [{ name: "bun" }] },
    });
    expect(() => resolvedEnvInDir(dir)).toThrow(
      /Unsupported runtime and package manager combination/,
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails closed on contradictory runtime version files", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true });
    fs.writeFileSync(path.join(dir, ".bun-version"), "1.0.0\n", "utf8");
    fs.writeFileSync(path.join(dir, ".node-version"), "20.0.0\n", "utf8");
    expect(() => resolvedEnvInDir(dir)).toThrow(/Conflicting runtime version files/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails closed on invalid toolchain input", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      expect(() => resolveEnvironment("invalid-toolchain")).toThrow(/unsupported value/);
    } finally {
      process.chdir(prev);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("setup plan contract — pure derivation", () => {
  it("createSetupPlan is pure: no filesystem, no side effects, deterministic", () => {
    const env: ResolvedEnvironment = {
      javascript: { detected: true, runtime: { name: "node" }, packageManager: { name: "npm" } },
      python: {
        detected: true,
        packageManager: { name: "uv" as const, installCommands: [], execPrefix: "" },
        hasSource: true,
      },
      rust: { detected: true, hasSource: true, hasProject: true, isWorkspace: false },
    };
    const plan1 = createSetupPlan(env);
    const plan2 = createSetupPlan(env);
    expect(plan1).toEqual(plan2);
    expect(plan1.javascript.shouldSetup).toBe(true);
    expect(plan1.javascript.packageManager.name).toBe("npm");
    expect(plan1.python.shouldSetup).toBe(true);
    expect(plan1.python.packageManager.name).toBe("uv");
    expect(plan1.rust.shouldSetup).toBe(true);
  });

  it("setup plan reports no setup when nothing detected", () => {
    const env: ResolvedEnvironment = {
      javascript: { detected: false, runtime: { name: "node" }, packageManager: { name: "npm" } },
      python: { detected: false, packageManager: null, hasSource: false },
      rust: { detected: false, hasSource: false, hasProject: false, isWorkspace: false },
    };
    const plan = createSetupPlan(env);
    expect(plan.javascript.shouldSetup).toBe(false);
    expect(plan.python.shouldSetup).toBe(false);
    expect(plan.rust.shouldSetup).toBe(false);
  });

  it("validateEnvironment accepts a well-formed aggregate environment", () => {
    const env: ResolvedEnvironment = {
      javascript: { detected: true, runtime: { name: "bun" }, packageManager: { name: "bun" } },
      python: { detected: false, packageManager: null, hasSource: false },
      rust: { detected: false, hasSource: false, hasProject: false, isWorkspace: false },
    };
    expect(validateEnvironment(env)).toBe(env);
  });
});
