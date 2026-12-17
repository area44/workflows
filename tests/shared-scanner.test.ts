import { writeFile } from "@tests/helpers/write";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { collectDirectoryMatches, scanDirectory, scanDirectoryCollect } from "@/utils/scan";

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "shared-scanner-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  if (fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

describe("shared scanner (src/utils/scan.ts)", () => {
  it("reports a missing root as not found and complete with zero visited dirs", () => {
    const result = scanDirectory(path.join(tempDir, "does-not-exist"), {
      maxDirs: 100,
      match: (entries) => entries.some((entry) => entry.isFile()),
    });
    expect(result).toEqual({ found: false, complete: true, visited: 0 });
  });

  it("finds a matching file and stops early", () => {
    writeFile(tempDir, "a/b/c/target.ts", "export {};");
    writeFile(tempDir, "x/y/other.ts", "export {};");
    const result = scanDirectory(tempDir, {
      maxDirs: 100,
      match: (entries) => entries.some((entry) => entry.isFile() && entry.name === "target.ts"),
    });
    expect(result.found).toBe(true);
    expect(result.complete).toBe(true);
    // Breadth-first: root, a, x, a/b, x/y, then a/b/c where the target is found (7 dirs total).
    expect(result.visited).toBe(6);
  });

  it("reports complete=false when maxDirs is hit before the tree is exhausted", () => {
    for (let i = 0; i < 8; i++) {
      writeFile(tempDir, `d${i}/deep/file.txt`, "x");
    }
    const result = scanDirectory(tempDir, {
      maxDirs: 3,
      match: (entries) => entries.some((entry) => entry.isFile() && entry.name === "file.txt"),
    });
    expect(result).toEqual({ found: false, complete: false, visited: 3 });
  });

  it("collects matches with complete=false at the directory limit", () => {
    for (let i = 0; i < 8; i++) {
      writeFile(tempDir, `d${i}/file.txt`, "x");
    }
    const collected = collectDirectoryMatches<string>(tempDir, {
      maxDirs: 2,
      collect: (entries, currentDir) =>
        entries
          .filter((entry) => entry.isFile() && entry.name === "file.txt")
          .map((entry) => path.join(currentDir, entry.name)),
    });
    expect(collected.complete).toBe(false);
    expect(collected.found).toBe(collected.matches.length > 0);
    expect(collected.visited).toBe(2);
  });

  it("skips excluded directories entirely", () => {
    writeFile(tempDir, "node_modules/pkg/index.ts", "export {};");
    writeFile(tempDir, ".git/objects/blob.ts", "export {};");
    const result = scanDirectory(tempDir, {
      excludedDirs: ["node_modules", ".git"],
      maxDirs: 100,
      match: (entries) => entries.some((entry) => entry.isFile() && entry.name.endsWith(".ts")),
    });
    expect(result.found).toBe(false);
    expect(result.complete).toBe(true);

    const withoutExclusions = scanDirectory(tempDir, {
      maxDirs: 100,
      match: (entries) => entries.some((entry) => entry.isFile() && entry.name.endsWith(".ts")),
    });
    expect(withoutExclusions.found).toBe(true);
  });

  it("prunes a branch when match returns 'prune'", () => {
    writeFile(tempDir, "skip/inner/deep.ts", "export {};");
    writeFile(tempDir, "skip/PRUNE", "");
    const result = scanDirectory(tempDir, {
      maxDirs: 100,
      match: (entries) => {
        if (entries.some((entry) => entry.name === "PRUNE")) {
          return "prune";
        }
        return entries.some((entry) => entry.isFile() && entry.name === "deep.ts");
      },
    });
    expect(result.found).toBe(false);
    // Only the root and the pruned directory itself were visited.
    expect(result.visited).toBe(2);
  });

  it("prunes a branch via the collect prune callback", () => {
    writeFile(tempDir, "keep/a.txt", "x");
    writeFile(tempDir, "skip/inner/b.txt", "x");
    writeFile(tempDir, "skip/PRUNE", "");
    const collected = collectDirectoryMatches<string>(tempDir, {
      maxDirs: 100,
      collect: (entries, currentDir) =>
        entries
          .filter((entry) => entry.isFile() && entry.name.endsWith(".txt"))
          .map((entry) => path.join(currentDir, entry.name)),
      prune: (entries) => entries.some((entry) => entry.name === "PRUNE"),
    });
    expect(collected.matches).toEqual([path.join(tempDir, "keep", "a.txt")]);
  });

  it("honors shouldDescend to prune named branches", () => {
    writeFile(tempDir, "vendor/pkg/index.ts", "export {};");
    const result = scanDirectory(tempDir, {
      maxDirs: 100,
      match: (entries) => entries.some((entry) => entry.isFile() && entry.name === "index.ts"),
      shouldDescend: (entry) => entry.name !== "vendor",
    });
    expect(result.found).toBe(false);
  });

  it("survives unreadable subdirectories and still finds files elsewhere", () => {
    writeFile(tempDir, "bad/secret.ts", "export {};");
    writeFile(tempDir, "good/found.ts", "export {};");
    const badDir = path.join(tempDir, "bad");
    const original = fs.readdirSync;
    vi.spyOn(fs, "readdirSync").mockImplementation(((
      dirPath: fs.PathLike,
      options?: Parameters<typeof fs.readdirSync>[1],
    ) => {
      if (String(dirPath) === badDir) {
        throw new Error("EACCES: permission denied");
      }
      return (original as (...args: unknown[]) => unknown)(dirPath, options) as never;
    }) as unknown as typeof fs.readdirSync);

    const result = scanDirectory(tempDir, {
      maxDirs: 100,
      match: (entries) => entries.some((entry) => entry.isFile() && entry.name === "found.ts"),
    });
    expect(result.found).toBe(true);
    expect(result.complete).toBe(false);
  });

  it("survives an unreadable root directory", () => {
    const original = fs.readdirSync;
    vi.spyOn(fs, "readdirSync").mockImplementation(((dirPath: fs.PathLike, options?: unknown) => {
      if (String(dirPath) === tempDir) {
        throw new Error("EACCES: permission denied");
      }
      return (original as (...args: unknown[]) => unknown)(dirPath, options) as never;
    }) as unknown as typeof fs.readdirSync);

    const result = scanDirectory(tempDir, {
      maxDirs: 100,
      match: (entries) => entries.some((entry) => entry.isFile()),
    });
    expect(result.found).toBe(false);
    expect(result.visited).toBe(1);
    expect(result.complete).toBe(false);
  });

  it("collects matches in deterministic breadth-first order", () => {
    writeFile(tempDir, "z.txt");
    writeFile(tempDir, "c/mid.txt");
    writeFile(tempDir, "a/first.txt");
    writeFile(tempDir, "b/second.txt");
    writeFile(tempDir, "a/deep/nested.txt");
    const collected = collectDirectoryMatches<string>(tempDir, {
      maxDirs: 100,
      collect: (entries, currentDir) =>
        entries
          .filter((entry) => entry.isFile() && entry.name.endsWith(".txt"))
          .map((entry) => path.join(currentDir, entry.name)),
    });
    expect(collected.found).toBe(true);
    expect(collected.complete).toBe(true);
    expect(collected.matches).toEqual([
      path.join(tempDir, "z.txt"),
      path.join(tempDir, "a", "first.txt"),
      path.join(tempDir, "b", "second.txt"),
      path.join(tempDir, "c", "mid.txt"),
      path.join(tempDir, "a", "deep", "nested.txt"),
    ]);
  });

  it("bounds traversal depth with maxDepth while still collecting immediate matches", () => {
    writeFile(tempDir, "top.txt");
    writeFile(tempDir, "sub/nested.txt");
    const collected = collectDirectoryMatches<string>(tempDir, {
      maxDirs: 100,
      maxDepth: 0,
      collect: (entries, currentDir) =>
        entries
          .filter((entry) => entry.isFile() && entry.name.endsWith(".txt"))
          .map((entry) => path.join(currentDir, entry.name)),
    });
    expect(collected.matches).toEqual([path.join(tempDir, "top.txt")]);
    expect(collected.complete).toBe(true);
    expect(collected.visited).toBe(1);
  });

  it("exposes scanDirectoryCollect as the generic collector alias", () => {
    writeFile(tempDir, "only.txt");
    const collected = scanDirectoryCollect<string>(tempDir, {
      maxDirs: 10,
      collect: (entries, currentDir) =>
        entries
          .filter((entry) => entry.isFile() && entry.name.endsWith(".txt"))
          .map((entry) => path.join(currentDir, entry.name)),
    });
    expect(collected.matches).toEqual([path.join(tempDir, "only.txt")]);
    expect(collected).toMatchObject({ found: true, complete: true });
  });
});
