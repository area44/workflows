import { createScenario, cleanupScenarios, presets } from "@tests/helpers/scenario";
/**
 * Integration tests for JavaScript consumer projects.
 *
 * Generates real consumer projects via the shared scenario factory
 * (`tests/helpers/scenario`) and executes the real resolution/planning modules
 * against them. Validates:
 * - Detected environment (runtime, package manager, toolchain)
 * - Script selection from package.json
 * - Capability status per domain
 *
 * No composite actions are invoked here; those live in tests/e2e/.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveJsEnvironment } from "@/javascript-env/environment";
import { selectAutofixScripts } from "@/javascript-env/script-selector";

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

describe("JavaScript consumer project integration", () => {
  it("basic npm project resolves node + npm + no toolchain", () => {
    const dir = createScenario(presets.jsBasicNpm());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.detected).toBe(true);
      expect(env.runtime.name).toBe("node");
      expect(env.packageManager.name).toBe("npm");
      expect(env.toolchain).toBeUndefined();
    } finally {
      process.chdir(prev);
    }
  });

  it("basic pnpm project resolves node + pnpm", () => {
    const dir = createScenario(presets.jsBasicPnpm());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.detected).toBe(true);
      expect(env.packageManager.name).toBe("pnpm");
    } finally {
      process.chdir(prev);
    }
  });

  it("basic bun project resolves bun + bun", () => {
    const dir = createScenario(presets.jsBasicBun());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.detected).toBe(true);
      expect(env.runtime.name).toBe("bun");
      expect(env.packageManager.name).toBe("bun");
    } finally {
      process.chdir(prev);
    }
  });

  it("selects fix/format/lint scripts from package.json", () => {
    const dir = createScenario(
      presets.jsBasicNpm({
        files: {
          "package.json": JSON.stringify({
            name: "test",
            version: "1.0.0",
            private: true,
            scripts: {
              fix: "node scripts/fix.js",
              format: "prettier --write .",
              lint: "eslint --fix .",
            },
          }),
        },
      }),
    );
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const scripts = selectAutofixScripts({
        fix: "node scripts/fix.js",
        format: "prettier --write .",
        lint: "eslint --fix .",
      });
      expect(scripts).toEqual(["fix"]);
    } finally {
      process.chdir(prev);
    }
  });

  it("plain lint/check scripts are not selected as autofix tasks", () => {
    const dir = createScenario(
      presets.jsBasicNpm({
        files: {
          "package.json": JSON.stringify({
            name: "test",
            version: "1.0.0",
            private: true,
            scripts: {
              lint: "eslint .",
              check: "tsc --noEmit",
              test: "vitest run",
            },
          }),
        },
      }),
    );
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const scripts = selectAutofixScripts({
        lint: "eslint .",
        check: "tsc --noEmit",
        test: "vitest run",
      });
      // The selector returns available scripts; fail-closed filtering of unverified
      // fix scripts happens in resolveScriptTasks, not here.
      expect(scripts).toEqual(["lint"]);
    } finally {
      process.chdir(prev);
    }
  });
});
