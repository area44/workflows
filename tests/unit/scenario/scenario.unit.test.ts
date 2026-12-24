import { createScenario, cleanupScenarios } from "@tests/support/scenario";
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
