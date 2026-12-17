import { writeFile, writePkg } from "@tests/helpers/write";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

describe("writeFile", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "write-test-"));
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("writes content to a file at a relative path", () => {
    const fullPath = writeFile(tempDir, "src/index.ts", "export {};\n");
    expect(fullPath).toBe(path.join(tempDir, "src/index.ts"));
    expect(fs.readFileSync(fullPath, "utf8")).toBe("export {};\n");
  });

  it("creates nested directories", () => {
    const fullPath = writeFile(tempDir, "a/b/c/deep.txt", "x");
    expect(fs.existsSync(fullPath)).toBe(true);
    expect(fs.readFileSync(fullPath, "utf8")).toBe("x");
  });

  it("uses empty string as default content", () => {
    const fullPath = writeFile(tempDir, "empty.txt");
    expect(fs.readFileSync(fullPath, "utf8")).toBe("");
  });

  it("overwrites existing content", () => {
    writeFile(tempDir, "config.toml", "[old]\n");
    writeFile(tempDir, "config.toml", "[new]\n");
    expect(fs.readFileSync(path.join(tempDir, "config.toml"), "utf8")).toBe("[new]\n");
  });
});

describe("writePkg", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "write-pkg-test-"));
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("writes a package.json with the directory name", () => {
    const fullPath = writePkg(tempDir, "my-app");
    expect(fullPath).toBe(path.join(tempDir, "my-app", "package.json"));
    const pkg = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    expect(pkg.name).toBe("my-app");
  });

  it("merges extra fields into package.json", () => {
    const fullPath = writePkg(tempDir, "my-app", {
      scripts: { "format:write": "prettier --write ." },
    });
    const pkg = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    expect(pkg.name).toBe("my-app");
    expect(pkg.scripts).toEqual({ "format:write": "prettier --write ." });
  });

  it("uses the directory basename as the package name", () => {
    const fullPath = writePkg(tempDir, ".");
    const pkg = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    expect(pkg.name).toBe(".");
  });
});
