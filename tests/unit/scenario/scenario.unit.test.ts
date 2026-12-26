import { createScenario, cleanupScenarios } from "@tests/support/scenario";
import { createWorkspace, removeWorkspace } from "@tests/support/workspace";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("Scenario factory — symlink traversal protection", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "scenario-symlink-test-"));
  });

  afterEach(() => {
    cleanupScenarios();
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects file paths through a symlink directory that points outside root", () => {
    // Skip on environments where symlinks are not supported (e.g., Windows
    // without developer mode).
    let symlinkSupported = false;
    try {
      const linkTarget = fs.mkdtempSync(path.join(os.tmpdir(), "symlink-target-"));
      const linkPath = path.join(tempDir, "external");
      fs.symlinkSync(linkTarget, linkPath, "dir");
      symlinkSupported = true;
      fs.rmSync(linkTarget, { recursive: true, force: true });
      fs.rmSync(linkPath, { recursive: true, force: true });
    } catch {
      // Symlinks not supported in this environment.
    }

    if (!symlinkSupported) {
      // Cannot test symlink traversal without symlink support.
      return;
    }

    // Create a symlink inside root that points outside root.
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "outside-root-"));
    fs.writeFileSync(path.join(outsideDir, "escaped.txt"), "escaped", "utf8");
    const symlinkPath = path.join(tempDir, "external");
    fs.symlinkSync(outsideDir, symlinkPath, "dir");

    try {
      expect(() =>
        createScenario({
          dir: tempDir,
          files: { "external/escaped.txt": "malicious" },
          allowNonEmpty: true,
        }),
      ).toThrow(/escapes project root via symlink/);
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
      fs.rmSync(symlinkPath, { recursive: true, force: true });
    }
  });

  it("allows writing files through a real (non-symlink) subdirectory", () => {
    const result = createScenario({
      dir: tempDir,
      files: { "subdir/file.txt": "content" },
    });
    expect(result).toBe(tempDir);
    expect(fs.readFileSync(path.join(tempDir, "subdir", "file.txt"), "utf8")).toBe("content");
  });
});

describe("Scenario factory — cleanup lifecycle", () => {
  it("removes auto-created scenario directories on cleanupScenarios()", () => {
    const dir = createScenario();
    expect(fs.existsSync(dir)).toBe(true);
    cleanupScenarios();
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("does not remove caller-supplied directories on cleanupScenarios()", () => {
    const callerDir = fs.mkdtempSync(path.join(os.tmpdir(), "scenario-caller-"));
    const result = createScenario({ dir: callerDir });
    expect(result).toBe(callerDir);
    expect(fs.existsSync(callerDir)).toBe(true);
    cleanupScenarios();
    expect(fs.existsSync(callerDir)).toBe(true);
    fs.rmSync(callerDir, { recursive: true, force: true });
  });

  it("cleanupScenarios is safe to call multiple times", () => {
    createScenario();
    cleanupScenarios();
    cleanupScenarios();
    expect(true).toBe(true);
  });

  it("cleanupScenarios does not remove independently created workspaces", () => {
    const ws = createWorkspace({ name: "independent-ws" });
    expect(fs.existsSync(ws)).toBe(true);
    createScenario();
    cleanupScenarios();
    expect(fs.existsSync(ws)).toBe(true);
    removeWorkspace(ws);
  });

  it("cleanup: false prevents auto-registration", () => {
    const dir = createScenario({ cleanup: false });
    expect(fs.existsSync(dir)).toBe(true);
    cleanupScenarios();
    expect(fs.existsSync(dir)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
