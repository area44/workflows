import { describe, expect, it } from "vite-plus/test";

import { isDirectoryMatchedByGlobs, makeMatcher } from "@/utils/glob";

describe("makeMatcher", () => {
  it("creates a matcher that returns true for matching paths", () => {
    const match = makeMatcher("src/**/*.ts");
    expect(match("src/index.ts")).toBe(true);
    expect(match("src/deep/nested/file.ts")).toBe(true);
  });

  it("returns false for non-matching paths", () => {
    const match = makeMatcher("src/**/*.ts");
    expect(match("tests/index.ts")).toBe(false);
    expect(match("README.md")).toBe(false);
  });

  it("caches matchers for the same glob", () => {
    const match1 = makeMatcher("*.ts");
    const match2 = makeMatcher("*.ts");
    expect(match1).toBe(match2);
  });

  it("matches dotfiles with dot: true option", () => {
    const match = makeMatcher(".*");
    expect(match(".eslintrc")).toBe(true);
    expect(match("eslintrc")).toBe(false);
  });
});

describe("isDirectoryMatchedByGlobs", () => {
  it("returns true when path matches any glob", () => {
    expect(isDirectoryMatchedByGlobs("src/index.ts", ["**/*.ts"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("src/index.ts", ["**/*.js", "**/*.ts"])).toBe(true);
  });

  it("returns false when path matches no glob", () => {
    expect(isDirectoryMatchedByGlobs("src/index.ts", ["**/*.js"])).toBe(false);
    expect(isDirectoryMatchedByGlobs("README.md", ["**/*.ts"])).toBe(false);
  });

  it("normalizes Windows backslashes", () => {
    expect(isDirectoryMatchedByGlobs("src\\index.ts", ["src/*.ts"])).toBe(true);
  });

  it("strips leading ./", () => {
    expect(isDirectoryMatchedByGlobs("./src/index.ts", ["src/*.ts"])).toBe(true);
  });

  it("strips trailing /", () => {
    expect(isDirectoryMatchedByGlobs("src/", ["src"])).toBe(true);
  });

  it("treats . and empty as root for glob . and empty", () => {
    expect(isDirectoryMatchedByGlobs(".", ["."])).toBe(true);
    expect(isDirectoryMatchedByGlobs("", [""])).toBe(true);
    expect(isDirectoryMatchedByGlobs(".", [""])).toBe(true);
  });

  it("returns false for empty glob list", () => {
    expect(isDirectoryMatchedByGlobs("src/index.ts", [])).toBe(false);
  });
});
