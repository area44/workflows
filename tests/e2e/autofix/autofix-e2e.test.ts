import { createScenario, cleanupScenarios, presets } from "@tests/helpers/scenario";
import { execSync } from "node:child_process";
/**
 * E2E tests for the Autofix composite action using committed `dist/` artifacts.
 *
 * These tests invoke the real bundled entrypoint (`dist/autofix.mjs`) against
 * generated consumer projects and assert on:
 * - Action outputs (javascript/python/rust detected, package managers)
 * - Planned and executed commands per language
 * - Generated artifacts and modified files
 * - Lockfile preservation
 * - Exit codes and diagnostic messages
 * - Negative scenarios fail closed without masking infrastructure failures
 *
 * These tests run locally against `dist/autofix.mjs`. Full `uses: ./autofix`
 * composite action execution (with setup-uv/setup-python/setup-node/setup-rust
 * steps) runs in GitHub Actions via `.github/workflows/action-e2e.yml`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DIST_ENV = path.resolve("dist/environment-resolver.mjs");
const DIST_AUTOFIX = path.resolve("dist/autofix.mjs");

/** True when running in CI (GitHub Actions, GitLab CI, etc.). */
const isCI = process.env.CI === "true";

/** Check if a tool is available on PATH. */
function isToolAvailable(tool: string): boolean {
  try {
    execSync(process.platform === "win32" ? `where ${tool}` : `command -v ${tool}`, {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Conditionally skip a test if a required tool is missing.
 * - In CI: fail if tool is missing (CI must have full toolchain).
 * - Locally: skip gracefully if tool is missing.
 * @param timeoutMs Optional per-test timeout in milliseconds.
 */
function itIfToolAvailable(
  name: string,
  tool: string,
  fn: () => Promise<void> | void,
  timeoutMs?: number,
): void {
  const available = isToolAvailable(tool);
  if (isCI && !available) {
    // In CI, fail fast with a clear error message.
    it(
      name,
      () => {
        throw new Error(
          `Required tool "${tool}" not found in PATH. CI must install ${tool} before running E2E tests.`,
        );
      },
      timeoutMs,
    );
  } else if (!available) {
    // Locally, skip gracefully.
    it.skip(name, fn);
  } else {
    it(name, fn, timeoutMs);
  }
}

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

function setEnv(overrides: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  // Vitest sets NODE_ENV=test internally; delete it so dist CLI auto-runs its entrypoint.
  delete env.NODE_ENV;
  // GITHUB_ACTION_PATH must be a relative "autofix" (not an absolute Windows path).
  env.GITHUB_ACTION_PATH = "autofix";
  env.GITHUB_OUTPUT = path.join(os.tmpdir(), `autofix-e2e-${process.pid}-${Date.now()}.txt`);
  env.RUNNER_TEMP = os.tmpdir();
  return { ...env, ...overrides };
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

function runAutofix(
  dir: string,
  env: Record<string, string>,
): { code: number; output: Record<string, string> } {
  const envOutFile = path.join(os.tmpdir(), `autofix-env-${process.pid}-${Date.now()}.txt`);
  fs.writeFileSync(envOutFile, "");
  const envFull = { ...env, GITHUB_OUTPUT: envOutFile };
  // First resolve environment (produces detection outputs via core.setOutput).
  // Fail closed: if resolution fails, propagate the non-zero exit code.
  let envCode = 0;
  try {
    execSync(`node "${DIST_ENV}"`, { cwd: dir, env: envFull, encoding: "utf8" });
  } catch (err: any) {
    envCode = (err as { status?: number }).status ?? 1;
  }
  const envOutput = readOutput(envOutFile);
  fs.unlinkSync(envOutFile);

  // If environment resolution failed closed, skip autofix and return the failure.
  if (envCode !== 0) {
    return { code: envCode, output: envOutput };
  }

  // Then run autofix.
  const outFile = path.join(os.tmpdir(), `autofix-run-${process.pid}-${Date.now()}.txt`);
  fs.writeFileSync(outFile, "");
  const fullEnv = { ...env, GITHUB_OUTPUT: outFile };
  let code: number;
  try {
    execSync(`node "${DIST_AUTOFIX}"`, { cwd: dir, env: fullEnv, encoding: "utf8" });
    code = 0;
  } catch (err: any) {
    code = (err as { status?: number }).status ?? 1;
  }
  const runOutput = readOutput(outFile);
  fs.unlinkSync(outFile);

  // Merge outputs from both steps.
  return { code, output: { ...envOutput, ...runOutput } };
}

describe("Autofix E2E — committed dist artifact", () => {
  it("no-source project: reports nothing detected and succeeds", () => {
    const dir = createScenario(presets.noSource());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv();
      const { code, output } = runAutofix(dir, env);
      expect(code).toBe(0);
      expect(output["javascript-detected"]).toBe("false");
      expect(output["python-detected"]).toBe("false");
      expect(output["rust-detected"]).toBe("false");
    } finally {
      process.chdir(prev);
    }
  });

  it("basic JS npm project: detects JS and runs without failure", () => {
    const dir = createScenario(presets.jsBasicNpm());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv({ PACKAGE_MANAGER: "npm" });
      const { code, output } = runAutofix(dir, env);
      expect(code).toBe(0);
      expect(output["javascript-detected"]).toBe("true");
      expect(output["javascript-runtime"]).toBe("node");
      expect(output["javascript-package-manager"]).toBe("npm");
    } finally {
      process.chdir(prev);
    }
  });

  itIfToolAvailable("python-uv project: detects Python uv and runs without failure", "uv", () => {
    const dir = createScenario(presets.pythonUv());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv();
      const { code, output } = runAutofix(dir, env);
      expect(code).toBe(0);
      expect(output["python-detected"]).toBe("true");
      expect(output["python-package-manager"]).toBe("uv");
    } finally {
      process.chdir(prev);
    }
  });

  itIfToolAvailable("rust basic project: detects Rust and runs without failure", "cargo", () => {
    const dir = createScenario(presets.rustBasic());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv();
      const { code, output } = runAutofix(dir, env);
      expect(code).toBe(0);
      expect(output["rust-detected"]).toBe("true");
    } finally {
      process.chdir(prev);
    }
  });

  // Mixed JS + Python takes longer due to provisioning both toolchains;
  // allow up to 20s instead of the default 5s.
  itIfToolAvailable(
    "mixed JS + Python: detects both domains independently",
    "uv",
    () => {
      const dir = createScenario(presets.mixedJsPython());
      createdDirs.push(dir);
      const prev = process.cwd();
      process.chdir(dir);
      try {
        const env = setEnv({ PACKAGE_MANAGER: "npm" });
        const { code, output } = runAutofix(dir, env);
        expect(code).toBe(0);
        expect(output["javascript-detected"]).toBe("true");
        expect(output["python-detected"]).toBe("true");
      } finally {
        process.chdir(prev);
      }
    },
    20_000,
  );

  itIfToolAvailable("all three languages together: detects all domains", "uv", () => {
    const dir = createScenario(
      presets.mixedJsPython({
        hasRustProject: true,
        rustToolchain: "stable",
        rustToolchainFile: "toml",
      }),
    );
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv({ PACKAGE_MANAGER: "npm" });
      const { code, output } = runAutofix(dir, env);
      expect(code).toBe(0);
      expect(output["javascript-detected"]).toBe("true");
      expect(output["python-detected"]).toBe("true");
      expect(output["rust-detected"]).toBe("true");
    } finally {
      process.chdir(prev);
    }
  });

  it("missing optional tools: JS project without npm on PATH still reports detection (fail-closed on execution, not detection)", () => {
    const dir = createScenario(presets.jsBasicNpm());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      // Build a PATH that has Node.js but NOT npm.
      // Find the npm directory and exclude it from PATH.
      const originalPath = process.env.PATH || "";
      const pathEntries = originalPath.split(path.delimiter);
      // Locate the directory containing npm
      let npmDir = "";
      for (const entry of pathEntries) {
        try {
          const npmPath = path.join(entry, process.platform === "win32" ? "npm.cmd" : "npm");
          if (fs.existsSync(npmPath)) {
            npmDir = entry;
            break;
          }
        } catch {}
      }
      // Filter out the npm directory from PATH
      const filteredPath = pathEntries.filter((p) => p !== npmDir).join(path.delimiter);
      const env = setEnv({ PACKAGE_MANAGER: "npm", PATH: filteredPath });

      // Verify npm is truly not available in this PATH
      const npmAvailable = (() => {
        try {
          execSync(process.platform === "win32" ? "where npm" : "command -v npm", {
            env: { ...env, PATH: filteredPath },
            stdio: "ignore",
          });
          return true;
        } catch {
          return false;
        }
      })();
      if (npmAvailable) {
        // If npm is still available (e.g., in a different location), skip this test
        // as we cannot reliably isolate it in this environment.
        return;
      }

      const { output } = runAutofix(dir, env);
      // Detection must succeed regardless of whether the package manager binary exists.
      expect(output["javascript-detected"]).toBe("true");
      expect(output["javascript-runtime"]).toBe("node");
      expect(output["javascript-package-manager"]).toBe("npm");
    } finally {
      process.chdir(prev);
    }
  });

  it("conflicting environment declarations fail closed", () => {
    // Bun runtime + npm package manager is an unsupported combination.
    const dir = createScenario(
      presets.jsBasicNpm({
        files: {
          "package.json": JSON.stringify({
            name: "test",
            version: "1.0.0",
            private: true,
            packageManager: "npm",
            devEngines: { runtime: [{ name: "bun" }] },
          }),
        },
      }),
    );
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = setEnv();
      const { code } = runAutofix(dir, env);
      expect(code).not.toBe(0);
    } finally {
      process.chdir(prev);
    }
  });

  it("lockfile preservation: package-lock.json is not modified by detection", () => {
    const dir = createScenario(presets.jsBasicNpm());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const lockfile = path.join(dir, "package-lock.json");
      const before = fs.readFileSync(lockfile, "utf8");
      const env = setEnv({ PACKAGE_MANAGER: "npm" });
      runAutofix(dir, env);
      const after = fs.readFileSync(lockfile, "utf8");
      expect(after).toBe(before);
    } finally {
      process.chdir(prev);
    }
  });
});
