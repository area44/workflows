import { describe, expect, it } from "vite-plus/test";

import { normalizePath } from "@/utils/path";

describe("normalizePath", () => {
  it("converts backslashes to forward slashes", () => {
    expect(normalizePath("a\\b")).toEqual("a/b");
  });

  it("removes leading ./", () => {
    expect(normalizePath("./src")).toEqual("src");
  });

  it("removes trailing /", () => {
    expect(normalizePath("src/")).toEqual("src");
  });

  it("handles empty string", () => {
    expect(normalizePath("")).toEqual("");
  });

  it("handles single dot", () => {
    expect(normalizePath(".")).toEqual(".");
  });

  it("combines all normalizations", () => {
    expect(normalizePath("./a\\b/")).toEqual("a/b");
  });

  it("leaves already-normalized paths unchanged", () => {
    expect(normalizePath("src/index.ts")).toEqual("src/index.ts");
  });
});
