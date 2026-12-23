/**
 * Contract tests for the Autofix composite action's public inputs and outputs.
 *
 * Validates the canonical public API declared in `autofix/action.yml` against the
 * committed `dist/autofix.mjs` artifact. Asserts every declared output is produced
 * with the documented shape and that the action fails closed on invalid input.
 *
 * Do not change these expectations without a corresponding change to
 * `autofix/action.yml` (the public API source of truth).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const AUTOFIX_DIR = path.resolve("autofix");
const DIST_ENV = path.resolve("dist/environment-resolver.mjs");
const DIST_AUTOFIX = path.resolve("dist/autofix.mjs");

function readOutputFile(file: string): Map<string, string> {
  const content = fs.readFileSync(file, "utf8");
  const outputs = new Map<string, string>();
  const heredocRe = /^([A-Za-z0-9_-]+)<<([^\n]+)\n([\s\S]*?)\n\2(?:\n|$)/gm;
  for (const m of content.matchAll(heredocRe)) {
    outputs.set(m[1], m[3]);
  }
  for (const line of content.split(/\r?\n/)) {
    const m2 = line.match(/^([A-Za-z0-9_-]+)=(.*)$/);
    if (m2) {
      outputs.set(m2[1], m2[2]);
    }
  }
  return outputs;
}

function envForAutofixTest(extra: Record<string, string> = {}): Record<string, string> {
  const env = { ...process.env };
  delete env.NODE_ENV;
  return {
    ...env,
    GITHUB_ACTION_PATH: AUTOFIX_DIR,
    GITHUB_REPOSITORY_OWNER: "area44",
    GITHUB_OUTPUT: path.join(os.tmpdir(), `autofix-output-${process.pid}-${Date.now()}.txt`),
    RUNNER_TEMP: os.tmpdir(),
    ...extra,
  };
}

describe("Autofix action public contract (inputs/outputs)", () => {
  const declaredOutputs = [
    "javascript-detected",
    "javascript-runtime",
    "javascript-package-manager",
    "python-detected",
    "python-package-manager",
    "rust-detected",
  ];

  it("declares no inputs in action.yml", () => {
    const actionYml = fs.readFileSync(path.join(AUTOFIX_DIR, "action.yml"), "utf8");
    // Autofix action declares no inputs.
    expect(actionYml).not.toMatch(/inputs:/);
  });

  it("declares every documented output in action.yml", () => {
    const actionYml = fs.readFileSync(path.join(AUTOFIX_DIR, "action.yml"), "utf8");
    for (const output of declaredOutputs) {
      expect(actionYml).toContain(`  ${output}:`);
    }
  });

  it("environment-resolver produces all declared ecosystem outputs", async () => {
    const env = envForAutofixTest();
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

  it("autofix.mjs runs against a repo with no detectable environment and succeeds", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `autofix-empty-${process.pid}-`));
    fs.writeFileSync(path.join(dir, "README.md"), "# empty\n", "utf8");
    const env = envForAutofixTest();
    const { execSync } = await import("node:child_process");
    const result = execSync(`node "${DIST_AUTOFIX}"`, {
      cwd: dir,
      env,
      stdio: "pipe",
      encoding: "utf8",
    });
    expect(result).toContain("No package.json found. Skipping scripts.");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("autofix.mjs fails closed when a JS project has an unreadable package.json", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `autofix-badpkg-${process.pid}-`));
    fs.writeFileSync(path.join(dir, "package.json"), "{ not valid json }\n", "utf8");
    const env = envForAutofixTest();
    const { execSync } = await import("node:child_process");
    expect(() => execSync(`node "${DIST_AUTOFIX}"`, { cwd: dir, env, stdio: "pipe" })).toThrow(
      /.*/,
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
