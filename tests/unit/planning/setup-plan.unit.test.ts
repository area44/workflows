import fs from "node:fs";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ResolvedEnvironment } from "@/environment-resolver";

import { createSetupPlan, planJavaScriptSetup, planPythonSetup, planRustSetup } from "@/setup-plan";

describe("setup-plan", () => {
  function createSampleEnvironment(overrides?: Partial<ResolvedEnvironment>): ResolvedEnvironment {
    return {
      javascript: {
        detected: true,
        runtime: { name: "node" },
        packageManager: { name: "npm" },
        toolchain: "vite-plus",
        ...overrides?.javascript,
      },
      python: {
        detected: true,
        packageManager: {
          name: "uv",
          execPrefix: "uv run",
          lockfile: "uv.lock",
          configFile: "pyproject.toml",
          installCommands: [{ executable: "uv", args: ["sync"] }],
          isStandalone: false,
        },
        hasSource: true,
        ...overrides?.python,
      },
      rust: {
        detected: true,
        hasSource: true,
        hasProject: true,
        isWorkspace: false,
        ...overrides?.rust,
      },
    };
  }

  describe("planJavaScriptSetup", () => {
    it("should enable Node runtime and npm package manager for Node+npm project", () => {
      const env = createSampleEnvironment();
      expect(planJavaScriptSetup(env.javascript)).toEqual({
        shouldSetup: true,
        runtime: { shouldSetup: true },
        packageManager: { shouldSetup: true, name: "npm", cache: "npm" },
      });
    });

    it("should preserve package manager version when declared", () => {
      const env = createSampleEnvironment({
        javascript: {
          detected: true,
          runtime: { name: "node" },
          packageManager: { name: "pnpm", version: "9.1.0" },
        },
      });
      expect(planJavaScriptSetup(env.javascript).packageManager).toEqual({
        shouldSetup: true,
        name: "pnpm",
        cache: "pnpm",
        version: "9.1.0",
      });
    });

    it("should leave version undefined when not declared", () => {
      const env = createSampleEnvironment({
        javascript: {
          detected: true,
          runtime: { name: "node" },
          packageManager: { name: "npm" },
        },
      });
      expect(planJavaScriptSetup(env.javascript).packageManager.version).toBeUndefined();
    });

    it("should enable Node runtime and pnpm package manager for Node+pnpm project", () => {
      const env = createSampleEnvironment({
        javascript: {
          detected: true,
          runtime: { name: "node" },
          packageManager: { name: "pnpm" },
        },
      });
      expect(planJavaScriptSetup(env.javascript)).toEqual({
        shouldSetup: true,
        runtime: { shouldSetup: false },
        packageManager: { shouldSetup: true, name: "pnpm", cache: "pnpm" },
      });
    });

    it("should enable Bun runtime and bun package manager for Bun project", () => {
      const env = createSampleEnvironment({
        javascript: {
          detected: true,
          runtime: { name: "bun" },
          packageManager: { name: "bun" },
        },
      });
      expect(planJavaScriptSetup(env.javascript)).toEqual({
        shouldSetup: true,
        runtime: { shouldSetup: true },
        packageManager: { shouldSetup: true, name: "bun", cache: null },
      });
    });

    it("should disable all JavaScript setup when nothing is detected", () => {
      const env = createSampleEnvironment({
        javascript: {
          detected: false,
          runtime: { name: "node" },
          packageManager: { name: "npm" },
        },
      });
      expect(planJavaScriptSetup(env.javascript)).toEqual({
        shouldSetup: false,
        runtime: { shouldSetup: false },
        packageManager: { shouldSetup: false, name: "npm", cache: null },
      });
    });
  });

  describe("planPythonSetup", () => {
    it("should enable Python setup with uv when uv project is detected", () => {
      const env = createSampleEnvironment();
      expect(planPythonSetup(env.python)).toEqual({
        shouldSetup: true,
        runtime: { shouldSetup: true },
        packageManager: { shouldSetup: true, name: "uv", cache: "uv" },
      });
    });

    it("should enable Python setup with pip when pip project is detected", () => {
      const env = createSampleEnvironment({
        python: {
          detected: true,
          packageManager: {
            name: "pip",
            execPrefix: "",
            installCommands: [],
            isStandalone: true,
          },
          hasSource: true,
        },
      });
      expect(planPythonSetup(env.python)).toEqual({
        shouldSetup: true,
        runtime: { shouldSetup: true },
        packageManager: { shouldSetup: true, name: "pip", cache: null },
      });
    });

    it("should disable Python setup when no Python project is detected", () => {
      const env = createSampleEnvironment({
        python: {
          detected: false,
          packageManager: null,
          hasSource: false,
        },
      });
      expect(planPythonSetup(env.python)).toEqual({
        shouldSetup: false,
        runtime: { shouldSetup: false },
        packageManager: { shouldSetup: false, name: null, cache: null },
      });
    });
  });

  describe("planRustSetup", () => {
    it("should enable Rust setup when a Cargo project is detected", () => {
      const env = createSampleEnvironment();
      expect(planRustSetup(env.rust)).toEqual({
        shouldSetup: true,
        toolchain: undefined,
      });
    });

    it("should include toolchain when declared", () => {
      const env = createSampleEnvironment({
        rust: {
          detected: true,
          hasSource: true,
          hasProject: true,
          isWorkspace: false,
          toolchain: {
            path: "/repo/rust-toolchain.toml",
            fileName: "rust-toolchain.toml",
            channel: "stable",
          },
        },
      });
      expect(planRustSetup(env.rust)).toEqual({
        shouldSetup: true,
        toolchain: { channel: "stable", fileName: "rust-toolchain.toml" },
      });
    });

    it("should disable Rust setup when no Rust project is detected", () => {
      const env = createSampleEnvironment({
        rust: {
          detected: true,
          hasSource: true,
          hasProject: false,
          isWorkspace: false,
        },
      });
      expect(planRustSetup(env.rust)).toEqual({
        shouldSetup: false,
        toolchain: undefined,
      });
    });

    it("should disable Rust setup when nothing is detected", () => {
      const env = createSampleEnvironment({
        rust: {
          detected: false,
          hasSource: false,
          hasProject: false,
          isWorkspace: false,
        },
      });
      expect(planRustSetup(env.rust)).toEqual({
        shouldSetup: false,
        toolchain: undefined,
      });
    });

    it("should enable Rust setup for a workspace", () => {
      const env = createSampleEnvironment({
        rust: {
          detected: true,
          hasSource: true,
          hasProject: true,
          isWorkspace: true,
        },
      });
      expect(planRustSetup(env.rust)).toEqual({
        shouldSetup: true,
        toolchain: undefined,
      });
    });
  });

  describe("createSetupPlan", () => {
    it("should generate complete SetupPlan for dual JS and Python project", () => {
      const env = createSampleEnvironment();
      const plan = createSetupPlan(env);

      expect(plan).toEqual({
        javascript: {
          shouldSetup: true,
          runtime: { shouldSetup: true },
          packageManager: { shouldSetup: true, name: "npm", cache: "npm" },
        },
        python: {
          shouldSetup: true,
          runtime: { shouldSetup: true },
          packageManager: { shouldSetup: true, name: "uv", cache: "uv" },
        },
        rust: {
          shouldSetup: true,
          toolchain: undefined,
        },
      });
    });

    it("should plan setup correctly when Bun runtime is selected with Vite+ toolchain", () => {
      const env = createSampleEnvironment({
        javascript: {
          detected: true,
          runtime: { name: "bun" },
          packageManager: { name: "bun" },
          toolchain: "vite-plus",
        },
      });
      const plan = createSetupPlan(env);

      expect(plan.javascript.runtime).toEqual({ shouldSetup: true });
      expect(plan.javascript.packageManager).toEqual({
        shouldSetup: true,
        name: "bun",
        cache: null,
      });
    });

    it("should generate complete SetupPlan when neither ecosystem is detected", () => {
      const env = createSampleEnvironment({
        javascript: {
          detected: false,
          runtime: { name: "node" },
          packageManager: { name: "npm" },
        },
        python: {
          detected: false,
          packageManager: null,
          hasSource: false,
        },
        rust: {
          detected: false,
          hasSource: false,
          hasProject: false,
          isWorkspace: false,
        },
      });
      const plan = createSetupPlan(env);

      expect(plan.javascript.shouldSetup).toBe(false);
      expect(plan.javascript.runtime.shouldSetup).toBe(false);
      expect(plan.javascript.packageManager.shouldSetup).toBe(false);
      expect(plan.python.shouldSetup).toBe(false);
      expect(plan.rust.shouldSetup).toBe(false);
    });
  });

  describe("Boundary Separation (Pure Function Verification)", () => {
    it("createSetupPlan is pure, deterministic, and performs no filesystem access", () => {
      const existsSpy = vi.spyOn(fs, "existsSync");
      const readSpy = vi.spyOn(fs, "readFileSync");

      const env = createSampleEnvironment();
      const plan1 = createSetupPlan(env);
      const plan2 = createSetupPlan(env);

      expect(plan1).toEqual(plan2);
      expect(existsSpy).not.toHaveBeenCalled();
      expect(readSpy).not.toHaveBeenCalled();
    });
  });
});
