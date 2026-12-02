import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { collectParentDirs } from "@/python-env/directory-utils";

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
