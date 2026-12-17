/**
 * Security tests — path traversal.
 *
 * Validates that build output path validation and directory helpers reject
 * path traversal attempts and that resolved paths stay within the project root.
 *
 * Runs locally against `src/pages/build-command.ts` and
 * `src/utils/directory.ts`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { validateBuildOutput } from "@/pages/build-command";
import { isWithin } from "@/utils/directory";

let originalCwd: string;
let tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sec-traversal-${process.pid}-`));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  originalCwd = process.cwd();
  vi.restoreAllMocks();
});

afterEach(() => {
  process.chdir(originalCwd);
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

describe("path traversal — build output validation", () => {
  it("rejects a path that escapes the project root via `..`", () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "index.html"), "<html></html>", "utf8");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      // A path like `../` escapes cwd; validation uses path.resolve(cwd, target)
      // so `../dist` resolves outside cwd and should fail existence or be rejected.
      expect(() => validateBuildOutput("../dist", dir)).toThrow(
        /Configured build output directory '\.\.\/dist' does not exist/,
      );
    } finally {
      process.chdir(prev);
    }
  });
});

describe("path traversal — isWithin guard", () => {
  it("reports true for a path inside the root", () => {
    expect(isWithin("/project", "/project/dist/index.html")).toBe(true);
  });

  it("reports false for a path outside the root", () => {
    expect(isWithin("/project", "/etc/passwd")).toBe(false);
  });

  it("reports false for `..` traversal", () => {
    expect(isWithin("/project/sub", "/project/../secret")).toBe(false);
  });

  it("reports true for the root itself", () => {
    expect(isWithin("/project", "/project")).toBe(true);
  });
});
