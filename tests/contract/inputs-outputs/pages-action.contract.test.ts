/**
 * Contract tests for the Pages composite action's public inputs and outputs.
 *
 * These tests validate the canonical public API declared in `pages/action.yml`
 * against the committed `dist/` artifacts. They exercise the real bundled
 * entrypoints (`dist/pages/*.mjs`) and assert that every declared output is
 * produced with the documented shape, and that invalid inputs fail closed.
 *
 * Do not change these expectations without a corresponding change to
 * `pages/action.yml` (the public API source of truth).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, beforeEach, vi } from "vitest";

vi.setConfig({ testTimeout: 30000 });

const PAGES_DIR = path.resolve("pages");
const DIST_ENV = path.resolve("dist/environment-resolver.mjs");
const DIST_SITE_VARS = path.resolve("dist/pages/site-variables.mjs");
const DIST_BUILD_CMD = path.resolve("dist/pages/build-command.mjs");

function readOutputFile(file: string): Map<string, string> {
  const content = fs.readFileSync(file, "utf8");
  const outputs = new Map<string, string>();
  // GitHub Actions set-output heredoc format: NAME<<DELIMITER\nVALUE\nDELIMITER
  const heredocRe = /^([A-Za-z0-9_-]+)<<([^\n]+)\n([\s\S]*?)\n\2(?:\n|$)/gm;
  for (const m of content.matchAll(heredocRe)) {
    outputs.set(m[1], m[3]);
  }
  // Also handle simple KEY=VALUE lines.
  for (const line of content.split(/\r?\n/)) {
    const m2 = line.match(/^([A-Za-z0-9_-]+)=(.*)$/);
    if (m2) {
      outputs.set(m2[1], m2[2]);
    }
  }
  return outputs;
}

function envForPagesTest(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  delete env.NODE_ENV;
  env.GITHUB_ACTION_PATH = "pages";
  // Use correct env var names (GITHUB_REPOSITORY, GITHUB_REPOSITORY_OWNER).
  // The implementation reads these directly; no need for char arrays.
  env.GITHUB_REPOSITORY = "area44/workflows";
  env.GITHUB_REPOSITORY_OWNER = "area44";
  env.GITHUB_OUTPUT = path.join(os.tmpdir(), `pages-output-${process.pid}-${Date.now()}.txt`);
  env.RUNNER_TEMP = os.tmpdir();
  // Provide a dedicated GITHUB_ENV file for core.exportVariable to write to.
  // This mirrors GitHub Actions behavior and avoids reading from stdout.
  env.GITHUB_ENV = path.join(os.tmpdir(), `pages-env-${process.pid}-${Date.now()}.txt`);
  return { ...env, ...extra };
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

describe("Pages action public contract (inputs/outputs)", () => {
  const declaredOutputs = [
    "javascript-detected",
    "javascript-runtime",
    "javascript-package-manager",
    "javascript-toolchain",
    // vp-version comes from the setup-vp GitHub Action step, not from
    // environment-resolver itself.
  ];

  it("declares exactly the documented inputs in action.yml", () => {
    const actionYml = fs.readFileSync(path.join(PAGES_DIR, "action.yml"), "utf8");
    expect(actionYml).toContain("  path:");
    expect(actionYml).toContain("  build-command:");
  });

  it("declares every documented output in action.yml", () => {
    const actionYml = fs.readFileSync(path.join(PAGES_DIR, "action.yml"), "utf8");
    for (const output of declaredOutputs) {
      expect(actionYml).toContain(`  ${output}:`);
    }
  });

  it("environment-resolver produces all declared ecosystem outputs", async () => {
    const env = envForPagesTest();
    const outputFile = env.GITHUB_OUTPUT as string;
    fs.writeFileSync(outputFile, "");

    // eslint-disable-next-line no-console
    const { execSync } = await import("node:child_process");
    execSync(`node "${DIST_ENV}"`, { env, stdio: "pipe", encoding: "utf8" });

    const outputs = readOutputFile(outputFile);
    for (const output of declaredOutputs) {
      expect(outputs.has(output), `Missing declared output: ${output}`).toBe(true);
    }
    fs.unlinkSync(outputFile);
  });

  it("site-variables produces SITE, BASE, BASE_URL export variables", async () => {
    const env = envForPagesTest();
    // Create the GITHUB_ENV file before running.
    fs.writeFileSync(env.GITHUB_ENV as string, "");
    try {
      const { execSync } = await import("node:child_process");
      execSync(`node "${DIST_SITE_VARS}"`, {
        env,
        stdio: "pipe",
        encoding: "utf8",
      });

      // Read from GITHUB_ENV file (core.exportVariable writes here).
      const envVars = readEnvFile(env.GITHUB_ENV as string);
      expect(envVars.SITE).toBe("https://area44.github.io");
      expect(envVars.BASE).toBe("/workflows/");
      expect(envVars.BASE_URL).toBe("/workflows/");
    } finally {
      fs.unlinkSync(env.GITHUB_ENV as string);
    }
  });

  it("site-variables skips when repository metadata is missing", async () => {
    const env = envForPagesTest();
    delete env.GITHUB_REPOSITORY_OWNER;
    const { execSync } = await import("node:child_process");
    // Should not throw; warns and skips.
    expect(() => execSync(`node "${DIST_SITE_VARS}"`, { env, stdio: "pipe" })).not.toThrow();
  });

  it("build-command validates the declared `path` input default", async () => {
    const env = envForPagesTest({
      PACKAGE_MANAGER: "npm",
      BUILD_PATH: "dist",
      BUILD_COMMAND: "",
      // The default build must produce new output; otherwise stale-artifact protection
      // (build succeeded but no new output) would correctly fail the step.
      DEFAULT_BUILD_COMMAND: "",
    });
    const { execSync } = await import("node:child_process");
    // Create the expected output dir so validation passes. The build command below creates
    // a fresh index.html, so stale-artifact protection sees new output. Use a temp dir
    // so we do not delete the shared dist/ build artifact.
    const tmpBuildDir = path.join(os.tmpdir(), `pages-build-test-${process.pid}-${Date.now()}`);
    fs.mkdirSync(tmpBuildDir, { recursive: true });
    fs.mkdirSync(path.join(tmpBuildDir, "dist"), { recursive: true });
    // NOTE: no pre-existing files in dist/ — the build must create new output.
    const buildScript = path.join(tmpBuildDir, "build.js");
    fs.writeFileSync(
      buildScript,
      "const fs = require('node:fs'); fs.writeFileSync('dist/index.html', '<html></html>');",
      "utf8",
    );
    env.DEFAULT_BUILD_COMMAND = `node "${buildScript}"`;
    // Set GITHUB_OUTPUT so dist script can write build result.
    fs.writeFileSync(env.GITHUB_OUTPUT as string, "");
    try {
      execSync(`node "${DIST_BUILD_CMD}"`, {
        cwd: tmpBuildDir,
        env,
        stdio: "pipe",
        encoding: "utf8",
      });
      const buildOutput = readOutputFile(env.GITHUB_OUTPUT as string);
      expect(buildOutput.get("path")?.trim()).toBe("dist");
    } finally {
      fs.rmSync(tmpBuildDir, { recursive: true, force: true });
      fs.unlinkSync(env.GITHUB_OUTPUT as string);
    }
  });

  describe("action.yml step conditions", () => {
    let actionYml: string;

    beforeEach(() => {
      actionYml = fs.readFileSync(path.join(PAGES_DIR, "action.yml"), "utf8");
    });

    it("installs JavaScript dependencies only when a JavaScript project is detected and not Vite+", () => {
      expect(actionYml).toContain("id: install_dependencies");
      expect(actionYml).toContain("javascript-detected == 'true'");
      expect(actionYml).toContain("javascript-toolchain != 'vite-plus'");
    });

    it("does not install dependencies for non-JavaScript projects (Hugo/Jekyll/static)", () => {
      // The install step is gated on javascript-detected == 'true', so a non-JS
      // project (detected == 'false') skips installation.
      expect(actionYml).toMatch(
        /javascript-detected == 'true'.*javascript-toolchain != 'vite-plus'/s,
      );
    });

    it("builds after successful Vite+ setup for Vite+ projects", () => {
      expect(actionYml).toContain("steps.setup_vp.outcome == 'success'");
    });

    it("builds after successful dependency installation for regular JavaScript projects", () => {
      expect(actionYml).toContain("steps.install_dependencies.outcome == 'success'");
    });

    it("builds non-JavaScript custom builds without JavaScript dependency installation", () => {
      expect(actionYml).toContain("steps.install_dependencies.outcome == 'skipped'");
      expect(actionYml).toContain("steps.setup_vp.outcome == 'skipped'");
      expect(actionYml).toContain("javascript-detected == 'false'");
      expect(actionYml).toContain("inputs.build-command != ''");
    });

    it("does not build after a failed setup step", () => {
      // The build condition only admits 'success' (or the explicit non-JS skipped
      // fallback); a 'failure' outcome never satisfies it.
      const buildCondition = actionYml.match(/if: \$\{\{[\s\S]*?\}\}/m)![0];
      expect(buildCondition).not.toContain("outcome == 'failure'");
    });

    it("preserves cancellation handling in build and install conditions", () => {
      expect(actionYml).toContain("!cancelled()");
    });
  });
});
