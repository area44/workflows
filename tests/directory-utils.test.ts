import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { collectParentDirs } from "@/python-env/directory-utils";
import { isDirectoryMatchedByGlobs } from "@/utils/glob";

describe("isDirectoryMatchedByGlobs - Windows path normalization", () => {
  it("normalizes Windows backslash paths before matching", () => {
    expect(isDirectoryMatchedByGlobs("packages\\foo\\bar", ["packages/foo/*"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages\\foo\\bar", ["packages/*"])).toBe(false);
  });

  it("normalizes leading .\\ sequences", () => {
    expect(isDirectoryMatchedByGlobs(".\\packages\\foo", ["./packages/*"])).toBe(true);
  });

  it("normalizes trailing backslashes", () => {
    expect(isDirectoryMatchedByGlobs("packages\\", ["packages"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages\\foo\\", ["packages/foo"])).toBe(true);
  });

  it("returns false when no glob matches", () => {
    expect(isDirectoryMatchedByGlobs("packages\\foo", ["src/*"])).toBe(false);
  });

  it("returns true when any glob matches", () => {
    expect(isDirectoryMatchedByGlobs("packages\\foo", ["src/*", "packages/*"])).toBe(true);
  });

  it("matches the workspace root with `.` glob", () => {
    expect(isDirectoryMatchedByGlobs(".", ["."])).toBe(true);
    expect(isDirectoryMatchedByGlobs("", ["."])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages", ["."])).toBe(false);
  });

  it("matches empty path with empty glob", () => {
    expect(isDirectoryMatchedByGlobs("", [""])).toBe(true);
    expect(isDirectoryMatchedByGlobs("", ["packages"])).toBe(false);
  });

  it("does not match a single-segment glob against a nested path", () => {
    expect(isDirectoryMatchedByGlobs("packages/foo/bar", ["packages/*"])).toBe(false);
    expect(isDirectoryMatchedByGlobs("packages/foo", ["packages/*"])).toBe(true);
  });

  it("matches `**` across multiple directory levels", () => {
    expect(isDirectoryMatchedByGlobs("src/main.py", ["**/*.py"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("a/b/c/main.py", ["**/*.py"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("main.py", ["**/*.py"])).toBe(true);
  });

  it("escapes regex special characters in globs", () => {
    expect(isDirectoryMatchedByGlobs("file+name.py", ["file+name.py"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("fileXname.py", ["file+name.py"])).toBe(false);
    expect(isDirectoryMatchedByGlobs("config.toml", ["config.toml"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("configXtoml", ["config.toml"])).toBe(false);
  });

  it("matches `?` as a single character within a segment", () => {
    expect(isDirectoryMatchedByGlobs("file1.py", ["file?.py"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("fileX.py", ["file?.py"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("file12.py", ["file?.py"])).toBe(false);
  });
});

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
