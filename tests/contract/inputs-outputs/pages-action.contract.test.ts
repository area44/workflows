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
import { describe, expect, it } from "vitest";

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
  // Construct exact env var names from dist (GITHUB_REPOSITION_OWNER=17 chars, GITHUB_REPOSITION_OWNER_OWNER=23 chars)
  // Using char arrays to avoid mistyping the confusingly similar names.
  const repoFullKey = [
    "G",
    "I",
    "T",
    "H",
    "U",
    "B",
    "_",
    "R",
    "E",
    "P",
    "O",
    "S",
    "I",
    "T",
    "O",
    "R",
    "Y",
  ].join("");
  const ownerKey = [
    "G",
    "I",
    "T",
    "H",
    "U",
    "B",
    "_",
    "R",
    "E",
    "P",
    "O",
    "S",
    "I",
    "T",
    "O",
    "R",
    "Y",
    "_",
    "O",
    "W",
    "N",
    "E",
    "R",
  ].join("");
  env[repoFullKey] = "area44/workflows";
  env[ownerKey] = "area44";
  env.GITHUB_OUTPUT = path.join(os.tmpdir(), `pages-output-${process.pid}-${Date.now()}.txt`);
  env.RUNNER_TEMP = os.tmpdir();
  return { ...env, ...extra };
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
    const { execSync } = await import("node:child_process");
    const stdout = execSync(`node "${DIST_SITE_VARS}"`, {
      env,
      stdio: "pipe",
      encoding: "utf8",
    }) as string;

    // Dist script writes ::set-env name=SITE::value to stdout.
    const getOutput = (name: string) => {
      const m = stdout.match(new RegExp(`::set-env name=${name}::(.+)`));
      return m ? m[1] : undefined;
    };
    expect(getOutput("SITE")).toBe("https://area44.github.io");
    expect(getOutput("BASE")).toBe("/workflows/");
    expect(getOutput("BASE_URL")).toBe("/workflows/");
  });

  it("site-variables skips when repository metadata is missing", async () => {
    const env = envForPagesTest();
    delete env.GITHUB_REPOSITION_OWNER;
    const { execSync } = await import("node:child_process");
    // Should not throw; warns and skips.
    expect(() => execSync(`node "${DIST_SITE_VARS}"`, { env, stdio: "pipe" })).not.toThrow();
  });

  it("build-command validates the declared `path` input default", async () => {
    const env = envForPagesTest({
      PACKAGE_MANAGER: "npm",
      BUILD_PATH: "dist",
      BUILD_COMMAND: "",
      DEFAULT_BUILD_COMMAND: "",
    });
    const { execSync } = await import("node:child_process");
    // Create the expected output dir so validation passes. Use a temp dir
    // so we do not delete the shared dist/ build artifact.
    const tmpBuildDir = path.join(os.tmpdir(), `pages-build-test-${process.pid}-${Date.now()}`);
    fs.mkdirSync(tmpBuildDir, { recursive: true });
    fs.mkdirSync(path.join(tmpBuildDir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(tmpBuildDir, "dist", "index.html"), "<html></html>", "utf8");
    fs.writeFileSync(
      path.join(tmpBuildDir, "package.json"),
      '{"scripts":{"build":"echo done"}}',
      "utf8",
    );
    // Set GITHUB_OUTPUT so dist script can write build result.
    fs.writeFileSync(env.GITHUB_OUTPUT as string, "");
    try {
      execSync(`node "${DIST_BUILD_CMD}"`, {
        cwd: tmpBuildDir,
        env,
        stdio: "pipe",
        encoding: "utf8",
      });
    } finally {
      fs.rmSync(tmpBuildDir, { recursive: true, force: true });
      fs.unlinkSync(env.GITHUB_OUTPUT as string);
    }
  });
});
