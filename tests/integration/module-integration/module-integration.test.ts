import { createScenario, cleanupScenarios, presets } from "@tests/support/scenario";
import { execSync } from "node:child_process";
/**
 * Module integration tests: the real composite action entrypoints wired together
 * against generated consumer projects.
 *
 * These tests import the bundled `dist/` entrypoints (the same artifacts the
 * composite actions invoke) and run them against generated consumer projects,
 * asserting on action outputs, filesystem state, and exit codes.
 *
 * They do NOT invoke the composite actions through `uses:` (that is e2e/); they
 * exercise the same Node entrypoints the action.yml steps run.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DIST_ENV = path.resolve("dist/environment-resolver.mjs");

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

function runResolver(cwd: string): { code: number; stdout: string; env: Record<string, string> } {
  const env: Record<string, string> = { ...process.env, GITHUB_ACTION_PATH: "pages" };
  // Vitest sets NODE_ENV=test internally; delete it so dist CLI auto-runs its entrypoint.
  delete env.NODE_ENV;
  const outputFile = path.join(os.tmpdir(), `module-integration-${process.pid}-${Date.now()}.txt`);
  fs.writeFileSync(outputFile, "");
  env.GITHUB_OUTPUT = outputFile;
  let code: number;
  let stdout: string;
  try {
    stdout = execSync(`node "${DIST_ENV}"`, { cwd, env, encoding: "utf8" }) as string;
    code = 0;
  } catch (err: any) {
    code = (err as { status?: number }).status ?? 1;
    stdout = (err as { stdout?: string | Buffer }).stdout
      ? String((err as { stdout?: string | Buffer }).stdout)
      : "";
  }
  // Read outputs from GITHUB_OUTPUT file (core.setOutput writes heredoc format there).
  const parsed: Record<string, string> = {};
  try {
    const content = fs.readFileSync(outputFile, "utf8");
    const heredocRe = /^([A-Za-z0-9_-]+)<<([^\n]+)\n([\s\S]*?)\n\2(?:\n|$)/gm;
    for (const m of content.matchAll(heredocRe)) {
      parsed[m[1]] = m[3].replace(/\r$/, "");
    }
    for (const line of content.split(/\r?\n/)) {
      const m2 = line.match(/^([A-Za-z0-9_-]+)=(.*)$/);
      if (m2) parsed[m2[1]] = m2[2].replace(/\r$/, "");
    }
  } catch {}
  return { code, stdout, env: parsed };
}

describe("Module integration — environment resolver against generated projects", () => {
  it("basic JS npm project: resolver emits javascript outputs", () => {
    const dir = createScenario(presets.jsBasicNpm());
    createdDirs.push(dir);
    const { code, env } = runResolver(dir);
    expect(code).toBe(0);
    expect(env["javascript-detected"]).toBe("true");
    expect(env["javascript-runtime"]).toBe("node");
    expect(env["javascript-package-manager"]).toBe("npm");
  });

  it("python-uv project: resolver emits python outputs", () => {
    const dir = createScenario(presets.pythonUv());
    createdDirs.push(dir);
    const { code, env } = runResolver(dir);
    expect(code).toBe(0);
    expect(env["python-detected"]).toBe("true");
    expect(env["python-package-manager"]).toBe("uv");
  });

  it("rust project: resolver emits rust outputs", () => {
    const dir = createScenario(presets.rustBasic());
    createdDirs.push(dir);
    const { code, env } = runResolver(dir);
    expect(code).toBe(0);
    expect(env["rust-detected"]).toBe("true");
  });

  it("no-source project: resolver reports nothing detected and succeeds", () => {
    const dir = createScenario(presets.noSource());
    createdDirs.push(dir);
    const { code, env } = runResolver(dir);
    expect(code).toBe(0);
    expect(env["javascript-detected"]).toBe("false");
    expect(env["python-detected"]).toBe("false");
    expect(env["rust-detected"]).toBe("false");
  });
});
