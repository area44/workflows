import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { collectParentDirs, findFirstExistingFile } from "@/utils/directory";

describe("collectParentDirs", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "collect-parent-test-"));
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("returns the starting directory as the first entry", () => {
    const dirs = collectParentDirs(tempDir);
    expect(dirs[0]).toBe(tempDir);
  });

  it("stops traversal at the filesystem root", () => {
    const dirs = collectParentDirs(tempDir);
    const root = path.parse(tempDir).root;
    expect(dirs[dirs.length - 1]).toBe(root);
  });

  it("stops traversal when a .git directory is encountered", () => {
    const nested = path.join(tempDir, "a", "b", "c");
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(tempDir, ".git"), "");

    const dirs = collectParentDirs(nested);
    expect(dirs.includes(tempDir)).toBe(true);
    const tempDirIndex = dirs.indexOf(tempDir);
    const entriesAfterGit = dirs.slice(tempDirIndex + 1);
    expect(entriesAfterGit.length).toBeLessThanOrEqual(1);
  });

  it("does not stop early when no .git directory exists", () => {
    const nested = path.join(tempDir, "a", "b");
    fs.mkdirSync(nested, { recursive: true });
    const dirs = collectParentDirs(nested);
    const root = path.parse(tempDir).root;
    expect(dirs.includes(tempDir)).toBe(true);
    expect(dirs.includes(root)).toBe(true);
  });
});

describe("findFirstExistingFile", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "find-first-existing-"));
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("returns the first existing file across dirs and filenames", () => {
    fs.mkdirSync(path.join(tempDir, "a"), { recursive: true });
    fs.mkdirSync(path.join(tempDir, "b"), { recursive: true });
    fs.writeFileSync(path.join(tempDir, "a", "config.json"), "{}");

    const result = findFirstExistingFile(
      [tempDir, path.join(tempDir, "a"), path.join(tempDir, "b")],
      ["pyproject.toml", "config.json"],
    );
    expect(result).toBe(path.join(tempDir, "a", "config.json"));
  });

  it("tries every filename in each directory before moving to the next dir", () => {
    fs.mkdirSync(path.join(tempDir, "a"), { recursive: true });
    fs.mkdirSync(path.join(tempDir, "b"), { recursive: true });
    fs.writeFileSync(path.join(tempDir, "a", "package.json"), "{}");
    fs.writeFileSync(path.join(tempDir, "b", "pyproject.toml"), "");

    // "pyproject.toml" is listed first but only exists in b; "package.json" exists in a.
    // Since every filename is tried in dir "a" first, package.json should be found.
    const result = findFirstExistingFile(
      [path.join(tempDir, "a"), path.join(tempDir, "b")],
      ["pyproject.toml", "package.json"],
    );
    expect(result).toBe(path.join(tempDir, "a", "package.json"));
  });

  it("returns undefined when no file exists", () => {
    const result = findFirstExistingFile([tempDir], ["missing.toml", "also-missing.json"]);
    expect(result).toBeUndefined();
  });

  it("returns undefined for empty dirs", () => {
    const result = findFirstExistingFile([], ["anything.toml"]);
    expect(result).toBeUndefined();
  });
});
