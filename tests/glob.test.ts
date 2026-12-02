import { describe, expect, it } from "vite-plus/test";

import { isDirectoryMatchedByGlobs } from "@/utils/glob";

describe("isDirectoryMatchedByGlobs - picomatch brace expansion", () => {
  it("matches brace expansion with multiple alternatives", () => {
    expect(isDirectoryMatchedByGlobs("packages/core", ["packages/{core,utils}"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages/utils", ["packages/{core,utils}"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages/other", ["packages/{core,utils}"])).toBe(false);
  });

  it("matches brace expansion with multiple alternatives (reversed)", () => {
    expect(isDirectoryMatchedByGlobs("packages/foo", ["packages/{bar,foo}"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages/bar", ["packages/{bar,foo}"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages/baz", ["packages/{bar,foo}"])).toBe(false);
  });
});

describe("isDirectoryMatchedByGlobs - picomatch extglob", () => {
  it("matches extglob alternation @(a|b)", () => {
    expect(isDirectoryMatchedByGlobs("packages/core", ["packages/@(core|utils)"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages/utils", ["packages/@(core|utils)"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages/other", ["packages/@(core|utils)"])).toBe(false);
  });

  it("matches negative extglob !(a)", () => {
    expect(isDirectoryMatchedByGlobs("packages/foo", ["packages/!(test)"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages/test", ["packages/!(test)"])).toBe(false);
  });

  it("matches extglob +(a) one or more", () => {
    expect(isDirectoryMatchedByGlobs("packages/core", ["packages/+(core)"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages/core", ["packages/+(core|utils)"])).toBe(true);
  });
});

describe("isDirectoryMatchedByGlobs - negative patterns (`!` prefix)", () => {
  it("excludes a path matched by a negative pattern", () => {
    expect(isDirectoryMatchedByGlobs("packages/test", ["packages/*", "!packages/test"])).toBe(
      false,
    );
    expect(isDirectoryMatchedByGlobs("packages/foo", ["packages/*", "!packages/test"])).toBe(true);
  });

  it("re-applies inclusion after a negative pattern (last match wins)", () => {
    expect(
      isDirectoryMatchedByGlobs("packages/test", ["packages/*", "!packages/test", "packages/test"]),
    ).toBe(true);
    expect(
      isDirectoryMatchedByGlobs("packages/foo", ["packages/*", "!packages/test", "packages/test"]),
    ).toBe(true);
  });

  it("negative pattern alone does not match anything", () => {
    expect(isDirectoryMatchedByGlobs("packages/test", ["!packages/test"])).toBe(false);
    expect(isDirectoryMatchedByGlobs("packages/other", ["!packages/test"])).toBe(false);
  });

  it("negative pattern applies after positive brace match", () => {
    expect(
      isDirectoryMatchedByGlobs("packages/core", ["packages/{core,utils}", "!packages/core"]),
    ).toBe(false);
    expect(
      isDirectoryMatchedByGlobs("packages/utils", ["packages/{core,utils}", "!packages/core"]),
    ).toBe(true);
  });
});

describe("isDirectoryMatchedByGlobs - picomatch character classes", () => {
  it("matches POSIX character class [abc]", () => {
    expect(isDirectoryMatchedByGlobs("crates/alpha", ["crates/[ab]eta"])).toBe(false);
    expect(isDirectoryMatchedByGlobs("crates/aeta", ["crates/[ab]eta"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("crates/beta", ["crates/[ab]eta"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("crates/zeta", ["crates/[ab]eta"])).toBe(false);
  });

  it("matches negated character class [^a]", () => {
    expect(isDirectoryMatchedByGlobs("crates/beta", ["crates/[^a]eta"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("crates/aeta", ["crates/[^a]eta"])).toBe(false);
  });
});

describe("isDirectoryMatchedByGlobs - hidden directories (dot: true for legacy compat)", () => {
  it("matches hidden directory with `*` (legacy behavior)", () => {
    expect(isDirectoryMatchedByGlobs(".config", ["*"])).toBe(true);
  });

  it("matches hidden directory with explicit dot pattern", () => {
    expect(isDirectoryMatchedByGlobs(".config", [".*"])).toBe(true);
    expect(isDirectoryMatchedByGlobs(".config", [".config"])).toBe(true);
  });

  it("descends into hidden directories with `**` (legacy behavior)", () => {
    expect(isDirectoryMatchedByGlobs(".git/config", ["**/*"])).toBe(true);
  });
});

describe("isDirectoryMatchedByGlobs - Windows path", () => {
  it("normalizes backslashes in path", () => {
    expect(isDirectoryMatchedByGlobs("packages\\foo\\bar", ["packages/foo/*"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages\\foo\\bar", ["packages/*"])).toBe(false);
  });

  it("normalizes backslashes in glob", () => {
    expect(isDirectoryMatchedByGlobs("packages/foo", ["packages\\*"])).toBe(true);
  });

  it("normalizes leading .\\ sequences", () => {
    expect(isDirectoryMatchedByGlobs(".\\packages\\foo", ["./packages/*"])).toBe(true);
  });

  it("normalizes trailing backslashes", () => {
    expect(isDirectoryMatchedByGlobs("packages\\", ["packages"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages\\foo\\", ["packages/foo"])).toBe(true);
  });
});

describe("isDirectoryMatchedByGlobs - nested workspace", () => {
  it("matches nested workspace member paths", () => {
    expect(isDirectoryMatchedByGlobs("crates/app/src", ["crates/app/*"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("crates/app/src", ["crates/*"])).toBe(false);
    expect(isDirectoryMatchedByGlobs("crates/app/src", ["crates/**/*"])).toBe(true);
  });

  it("matches deep nested paths with `**`", () => {
    expect(isDirectoryMatchedByGlobs("a/b/c/d", ["**/d"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("a/b/c/d", ["a/**/d"])).toBe(true);
    expect(isDirectoryMatchedByGlobs("a/b/c/d", ["x/**/d"])).toBe(false);
  });
});

describe("isDirectoryMatchedByGlobs - no match and edge cases", () => {
  it("returns false when no glob matches", () => {
    expect(isDirectoryMatchedByGlobs("packages/foo", ["src/*", "lib/*"])).toBe(false);
  });

  it("returns false for empty globs list", () => {
    expect(isDirectoryMatchedByGlobs("packages/foo", [])).toBe(false);
  });

  it("matches `.` path with `.` glob only", () => {
    expect(isDirectoryMatchedByGlobs(".", ["."])).toBe(true);
    expect(isDirectoryMatchedByGlobs(".", [""])).toBe(true);
    expect(isDirectoryMatchedByGlobs("", ["."])).toBe(true);
    expect(isDirectoryMatchedByGlobs("", [""])).toBe(true);
    expect(isDirectoryMatchedByGlobs("packages", ["."])).toBe(false);
    expect(isDirectoryMatchedByGlobs("packages", [""])).toBe(false);
  });

  it("matches empty path only with empty or `.` glob", () => {
    expect(isDirectoryMatchedByGlobs("", ["packages"])).toBe(false);
    expect(isDirectoryMatchedByGlobs("", ["src/*"])).toBe(false);
  });
});
