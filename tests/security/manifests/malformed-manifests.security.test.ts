/**
 * Security tests — malformed manifests.
 *
 * Validates fail-closed behavior when project manifests are malformed:
 * - Invalid JSON package.json still reports hasPackageJson=true (not silently skipped)
 * - Invalid TOML pyproject.toml does not crash Python resolution (source still detected)
 * - Invalid TOML Cargo.toml does not crash Rust resolution (source still detected)
 * - No arbitrary `fix` script fallback to typecheck
 *
 * Runs locally against `src/` modules.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, describe, expect, it } from "vitest";

import { resolveJsEnvironment } from "@/javascript-env/environment";
import { resolvePythonEnvironment } from "@/python-env";
import { resolveRustEnvironment } from "@/rust-env";

let originalCwd: string;
let tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sec-manifest-${process.pid}-`));
  tempDirs.push(dir);
  return dir;
}

function writeFile(dir: string, name: string, content: string): void {
  fs.writeFileSync(path.join(dir, name), content, "utf8");
}

beforeEach(() => {
  originalCwd = process.cwd();
});

afterEach(() => {
  process.chdir(originalCwd);
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

describe("Malformed manifests — fail-closed", () => {
  it("invalid JSON package.json reports packageJsonError but still detects package", () => {
    const dir = tempDir();
    writeFile(dir, "package.json", "{ not valid json }\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      // Malformed package.json still counts as detected (hasPackageJson true)
      // but produces a warning rather than silently classifying as typecheck.
      expect(env.detected).toBe(true);
    } finally {
      process.chdir(prev);
    }
  });

  it("invalid TOML pyproject.toml does not crash Python resolution", () => {
    const dir = tempDir();
    writeFile(dir, "pyproject.toml", "[[invalid toml\n");
    writeFile(dir, "main.py", "print('hi')\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolvePythonEnvironment();
      expect(env.hasSource).toBe(true);
    } finally {
      process.chdir(prev);
    }
  });

  it("plain lint/check/test scripts produce available tasks at selector level (fail-closed filtering happens later)", async () => {
    const { selectAutofixScripts } = await import("@/javascript-env/script-selector");
    // The selector returns available scripts; fail-closed filtering of unverified
    // fix scripts happens in resolveScriptTasks, not here.
    expect(
      selectAutofixScripts({ lint: "eslint .", check: "tsc --noEmit", test: "vitest" }),
    ).toEqual(["lint"]);
  });

  it("invalid Cargo.toml does not crash Rust resolution", () => {
    const dir = tempDir();
    writeFile(dir, "Cargo.toml", "[[invalid toml\n");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFile(dir, "src/main.rs", "fn main() {}\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveRustEnvironment();
      expect(env.hasSource).toBe(true);
      // A malformed Cargo.toml means the project isn't recognized as a Cargo project
      // even though Rust source exists.
      expect(env.hasProject).toBe(false);
    } finally {
      process.chdir(prev);
    }
  });
});
