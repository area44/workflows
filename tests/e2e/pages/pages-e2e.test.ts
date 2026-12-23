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
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  // Vitest sets NODE_ENV=test internally; delete it so dist CLI auto-runs its entrypoint.
  delete env.NODE_ENV;
  // GITHUB_ACTION_PATH must be a relative "pages" (not an absolute Windows path)
  // so split("/").pop() === "pages" in the dist entrypoint.
  env.GITHUB_ACTION_PATH = "pages";
  env.GITHUB_OUTPUT = path.join(os.tmpdir(), `pages-e2e-${process.pid}-${Date.now()}.txt`);
  env.RUNNER_TEMP = os.tmpdir();
  // Provide a dedicated GITHUB_ENV file for core.exportVariable to write to.
  // This mirrors GitHub Actions behavior and avoids reading from stdout.
  env.GITHUB_ENV = path.join(os.tmpdir(), `pages-env-${process.pid}-${Date.now()}.txt`);
  return { ...env, ...overrides };
}

function readEnvFile(file: string): Record<string, string> {
  const content = fs.readFileSync(file, "utf8");
  const out: Record<string, string> = {};
  // GITHUB_ENV format (core.exportVariable): NAME<<DELIMITER\nVALUE\nDELIMITER
  const heredocRe = /^([A-Za-z0-9_-]+)<<([^\n]+)\n([\s\S]*?)\n\2(?:\n|$)/gm;
  for (const m of content.matchAll(heredocRe)) {
    out[m[1]] = m[3].replace(/\r$/, "");
  }
  // Also handle simple KEY=VALUE lines (fallback).
  for (const line of content.split(/\r?\n/)) {
    if (!line) continue;
    const idx = line.indexOf("=");
    if (idx > 0) {
      out[line.slice(0, idx)] = line.slice(idx + 1).replace(/\r$/, "");
    }
  }
  return out;
}

function readOutput(file: string): Record<string, string> {
  const content = fs.readFileSync(file, "utf8");
  const out: Record<string, string> = {};
  // GitHub Actions set-output heredoc format: NAME<<DELIMITER\nVALUE\nDELIMITER
  const heredocRe = /^([A-Za-z0-9_-]+)<<([^\n]+)\n([\s\S]*?)\n\2(?:\n|$)/gm;
  for (const m of content.matchAll(heredocRe)) {
    out[m[1]] = m[3].replace(/\r$/, "");
  }
  // Also handle simple KEY=VALUE lines.
  for (const line of content.split(/\r?\n/)) {
    const m2 = line.match(/^([A-Za-z0-9_-]+)=(.*)$/);
    if (m2) {
      out[m2[1]] = m2[2].replace(/\r$/, "");
    }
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
      // Write a build script that creates the dist output artifact.
      fs.writeFileSync(
        path.join(dir, "build.js"),
        "import fs from 'node:fs'; fs.mkdirSync('dist',{recursive:true}); fs.writeFileSync('dist/index.html','<html>built</html>');",
        "utf8",
      );
      const env = setEnv({
        PACKAGE_MANAGER: "npm",
        BUILD_COMMAND: "node build.js",
        BUILD_PATH: "dist",
      });
      // Ensure dist does not exist before build so we can verify the build creates it.
      fs.rmSync(path.join(dir, "dist"), { recursive: true, force: true });
      const outFile = env.GITHUB_OUTPUT as string;
      fs.writeFileSync(outFile, "");
      execSync(`node "${DIST_ENV}"`, { cwd: dir, env, encoding: "utf8" });
      const envOut = readOutput(outFile);
      expect(envOut["javascript-detected"]).toBe("true");
      expect(envOut["javascript-runtime"]).toBe("node");
      expect(envOut["javascript-package-manager"]).toBe("npm");

      try {
        execSync(`node "${DIST_BUILD_CMD}"`, {
          cwd: dir,
          env,
          encoding: "utf8",
        });
      } catch (err: any) {
        throw new Error(`Build command failed: ${err?.stdout ?? err.message}`);
      }
      const buildOut = readOutput(outFile);
      expect(buildOut["path"]).toBe("dist");
      // Verify the build actually created the output artifact.
      const builtHtml = fs.readFileSync(path.join(dir, "dist", "index.html"), "utf8");
      expect(builtHtml).toContain("built");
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
      fs.writeFileSync(outFile, "");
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
      expect(code).toBe(3);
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
      fs.writeFileSync(env.GITHUB_OUTPUT as string, "");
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
      // Stale-artifact protection fires first: the build succeeded but produced no new
      // output in the missing directory, so we must not redeploy/validate stale output.
      expect(log).toContain(
        "Build command succeeded but produced no new output in 'non_existent_output_dir_99'. Refusing to redeploy stale artifacts.",
      );
    } finally {
      process.chdir(prev);
    }
  });

  it("site-variables produces SITE/BASE/BASE_URL from repository metadata", () => {
    const env = setEnv({});
    // Use correct env var names (GITHUB_REPOSITORY, GITHUB_REPOSITORY_OWNER).
    env.GITHUB_REPOSITORY = "area44/workflows";
    env.GITHUB_REPOSITORY_OWNER = "area44";
    // Create the GITHUB_ENV file before running.
    fs.writeFileSync(env.GITHUB_ENV as string, "");
    try {
      execSync(`node "${DIST_SITE_VARS}"`, { env, encoding: "utf8" });
      // Read from GITHUB_ENV file (core.exportVariable writes here).
      const envVars = readEnvFile(env.GITHUB_ENV as string);
      expect(envVars.SITE).toBe("https://area44.github.io");
      expect(envVars.BASE).toBe("/workflows/");
      expect(envVars.BASE_URL).toBe("/workflows/");
    } finally {
      fs.unlinkSync(env.GITHUB_ENV as string);
    }
  });
});
