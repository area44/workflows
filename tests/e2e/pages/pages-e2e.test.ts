import { createScenario, cleanupScenarios, presets } from "@tests/helpers/scenario";
import { execSync } from "node:child_process";
/**
 * E2E tests for the Pages composite action using committed `dist/` artifacts.
 *
 * These tests invoke the real bundled entrypoints (`dist/pages/*.mjs`) against
 * generated consumer projects and assert on:
 * - Detected environment outputs (runtime, package manager, toolchain)
 * - Build command resolution and execution
 * - Generated build artifacts
 * - Action outputs and exit codes
 * - Negative scenarios (invalid build command, missing output dir) fail closed
 *
 * These tests run locally. They exercise `dist/pages/build-command.mjs` and
 * `dist/pages/site-variables.mjs` directly. Full `uses: ./pages` composite action
 * execution (with setup-node/pnpm/bun steps) runs in GitHub Actions via
 * `.github/workflows/action-e2e.yml`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DIST_ENV = path.resolve("dist/environment-resolver.mjs");
const DIST_SITE_VARS = path.resolve("dist/pages/site-variables.mjs");
const DIST_BUILD_CMD = path.resolve("dist/pages/build-command.mjs");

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
  try {
    fs.unlinkSync(path.join(os.tmpdir(), "pages_build_error.log"));
  } catch {}
});

function setEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    ...process.env,
    NODE_ENV: "test",
    GITHUB_ACTION_PATH: path.resolve("pages"),
    GITHUB_OUTPUT: path.join(os.tmpdir(), `pages-e2e-${process.pid}-${Date.now()}.txt`),
    RUNNER_TEMP: os.tmpdir(),
    ...overrides,
  };
}

function readOutput(file: string): Record<string, string> {
  const content = fs.readFileSync(file, "utf8");
  const out: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

describe("Pages E2E — committed dist artifacts", () => {
  it("basic Node/npm project builds and validates output", () => {
    const dir = createScenario(presets.pagesBasicAstroNpm());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv({
        PACKAGE_MANAGER: "npm",
        BUILD_COMMAND: "node -e process.exit(0)",
        BUILD_PATH: "dist",
      });
      fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
      fs.writeFileSync(path.join(dir, "dist", "index.html"), "<html></html>", "utf8");
      const outFile = env.GITHUB_OUTPUT as string;
      execSync(`node "${DIST_ENV}"`, { cwd: dir, env, encoding: "utf8" });
      const envOut = readOutput(outFile);
      expect(envOut["javascript-detected"]).toBe("true");
      expect(envOut["javascript-runtime"]).toBe("node");
      expect(envOut["javascript-package-manager"]).toBe("npm");

      const code = execSync(`node "${DIST_BUILD_CMD}"`, {
        cwd: dir,
        env,
        encoding: "utf8",
      }) as unknown as number;
      expect(code).toBe(0);
      const buildOut = readOutput(outFile);
      expect(buildOut["path"]).toBe(path.resolve(dir, "dist"));
    } finally {
      process.chdir(prev);
    }
  });

  it("Vite+ project resolves vite-plus toolchain", () => {
    const dir = createScenario(presets.pagesVitePlusNpm());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv({
        PACKAGE_MANAGER: "npm",
        BUILD_COMMAND: "",
        DEFAULT_BUILD_COMMAND: "vp build",
        BUILD_PATH: "dist",
      });
      fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
      fs.writeFileSync(path.join(dir, "dist", "index.html"), "<html></html>", "utf8");
      const outFile = env.GITHUB_OUTPUT as string;
      execSync(`node "${DIST_ENV}"`, { cwd: dir, env, encoding: "utf8" });
      const envOut = readOutput(outFile);
      expect(envOut["javascript-toolchain"]).toBe("vite-plus");
    } finally {
      process.chdir(prev);
    }
  });

  it("invalid build command fails closed with exit code 1 and error log", () => {
    const dir = createScenario(presets.pagesBasicAstroNpm());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv({
        PACKAGE_MANAGER: "npm",
        BUILD_COMMAND: "node -e process.exit(3)",
        BUILD_PATH: "dist",
        RUNNER_TEMP: os.tmpdir(),
      });
      fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
      fs.writeFileSync(path.join(dir, "dist", "index.html"), "<html></html>", "utf8");
      let code: number;
      try {
        execSync(`node "${DIST_BUILD_CMD}"`, { cwd: dir, env, encoding: "utf8" });
        code = 0;
      } catch (err: any) {
        code = (err as { status?: number }).status ?? 1;
      }
      expect(code).toBe(1);
      const log = fs.readFileSync(path.join(os.tmpdir(), "pages_build_error.log"), "utf8");
      expect(log).toContain("Build command execution failed with exit code 3.");
    } finally {
      process.chdir(prev);
    }
  });

  it("missing output directory fails closed with the documented message", () => {
    const dir = createScenario(presets.pagesBasicAstroNpm());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv({
        PACKAGE_MANAGER: "npm",
        BUILD_COMMAND: "node -e process.exit(0)",
        BUILD_PATH: "non_existent_output_dir_99",
        RUNNER_TEMP: os.tmpdir(),
      });
      execSync(`node "${DIST_ENV}"`, { cwd: dir, env, encoding: "utf8" });
      let code: number;
      try {
        execSync(`node "${DIST_BUILD_CMD}"`, { cwd: dir, env, encoding: "utf8" });
        code = 0;
      } catch (err: any) {
        code = (err as { status?: number }).status ?? 1;
      }
      expect(code).toBe(1);
      const log = fs.readFileSync(path.join(os.tmpdir(), "pages_build_error.log"), "utf8");
      expect(log).toContain(
        "Configured build output directory 'non_existent_output_dir_99' does not exist.",
      );
    } finally {
      process.chdir(prev);
    }
  });

  it("site-variables produces SITE/BASE/BASE_URL from repository metadata", () => {
    const env = setEnv({
      GITHUB_REPOSITORY: "area44/workflows",
      GITHUB_REPOSITORY_OWNER: "area44",
    });
    execSync(`node "${DIST_SITE_VARS}"`, { env, encoding: "utf8" });
    expect(env.SITE).toBe("https://area44.github.io");
    expect(env.BASE).toBe("/workflows/");
    expect(env.BASE_URL).toBe("/workflows/");
  });
});
