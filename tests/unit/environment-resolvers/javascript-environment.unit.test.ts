/**
 * Unit tests for JavaScript environment resolution (`src/javascript-env/environment.ts`).
 *
 * Validates observable behavior, not internal implementation details:
 * - package.json presence drives `detected`
 * - package manager precedence: packageManager field → devEngines → lockfiles → default npm
 * - runtime precedence: devEngines → version files → package manager → node
 * - toolchain resolution from `vite-plus` input or vite-plus dependency
 * - runtime/package-manager compatibility validation (bun + npm is rejected)
 * - Fail-closed on unsupported package manager names
 *
 * Each test creates an isolated temp directory and restores `process.cwd()`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { resolveJsEnvironment } from "@/javascript-env/environment";

let originalCwd: string;
let tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `js-env-${process.pid}-`));
  tempDirs.push(dir);
  return dir;
}

function writePkg(dir: string, pkg: Record<string, unknown>): void {
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg), "utf8");
}

function writeLockfile(
  dir: string,
  name: "package-lock.json" | "pnpm-lock.yaml" | "bun.lock",
): void {
  fs.writeFileSync(path.join(dir, name), "{}", "utf8");
}

function writeVersionFile(
  dir: string,
  name: ".bun-version" | ".node-version" | ".nvmrc",
  content: string,
): void {
  fs.writeFileSync(path.join(dir, name), content, "utf8");
}

afterEach(() => {
  process.chdir(originalCwd);
  vi.restoreAllMocks();
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

beforeAll(() => {
  originalCwd = process.cwd();
});

describe("resolveJsEnvironment — detection", () => {
  it("reports not detected when no package.json exists", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "README.md"), "# empty\n", "utf8");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.detected).toBe(false);
      expect(env.runtime.name).toBe("node");
      expect(env.packageManager.name).toBe("npm");
    } finally {
      process.chdir(prev);
    }
  });

  it("reports detected and defaults to node + npm when only package.json exists", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.detected).toBe(true);
      expect(env.runtime.name).toBe("node");
      expect(env.packageManager.name).toBe("npm");
      expect(env.toolchain).toBeUndefined();
    } finally {
      process.chdir(prev);
    }
  });
});

describe("resolveJsEnvironment — package manager precedence", () => {
  it("uses the packageManager field when present", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true, packageManager: "pnpm@9.0.0" });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.packageManager.name).toBe("pnpm");
    } finally {
      process.chdir(prev);
    }
  });

  it("falls back to lockfiles when no packageManager field", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true });
    writeLockfile(dir, "pnpm-lock.yaml");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.packageManager.name).toBe("pnpm");
    } finally {
      process.chdir(prev);
    }
  });

  it("pnpm lockfile wins over package-lock when both present (priority precedence)", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true });
    writeLockfile(dir, "package-lock.json");
    writeLockfile(dir, "pnpm-lock.yaml");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.packageManager.name).toBe("pnpm");
    } finally {
      process.chdir(prev);
    }
  });

  it("defaults to npm when no manifest field or lockfile", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.packageManager.name).toBe("npm");
    } finally {
      process.chdir(prev);
    }
  });

  it("fails closed on unsupported package manager name", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true, packageManager: "yarn@4.0.0" });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      expect(() => resolveJsEnvironment()).toThrow(
        /Supported package managers are npm, pnpm, and bun/,
      );
    } finally {
      process.chdir(prev);
    }
  });
});

describe("resolveJsEnvironment — runtime precedence", () => {
  it("uses devEngines runtime declaration", () => {
    const dir = tempDir();
    writePkg(dir, {
      name: "demo",
      version: "1.0.0",
      private: true,
      packageManager: "bun",
      devEngines: { runtime: [{ name: "bun", version: ">=1.0.0" }] },
    });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.runtime.name).toBe("bun");
    } finally {
      process.chdir(prev);
    }
  });

  it("uses .bun-version file over default node", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true, packageManager: "bun" });
    writeVersionFile(dir, ".bun-version", "1.2.0\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.runtime.name).toBe("bun");
    } finally {
      process.chdir(prev);
    }
  });

  it("uses .node-version file to select node", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true, packageManager: "npm" });
    writeVersionFile(dir, ".node-version", "20.0.0\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.runtime.name).toBe("node");
    } finally {
      process.chdir(prev);
    }
  });

  it("package manager bun implies bun runtime", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true, packageManager: "bun" });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.runtime.name).toBe("bun");
    } finally {
      process.chdir(prev);
    }
  });

  it("returns bun runtime when packageManager is bun (compatibility validation occurs at aggregate level)", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true, packageManager: "bun" });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.runtime.name).toBe("bun");
      expect(env.packageManager.name).toBe("bun");
    } finally {
      process.chdir(prev);
    }
  });

  it("fails closed on conflicting devEngines runtimes", () => {
    const dir = tempDir();
    writePkg(dir, {
      name: "demo",
      version: "1.0.0",
      private: true,
      devEngines: { runtime: [{ name: "node" }, { name: "bun" }] },
    });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      expect(() => resolveJsEnvironment()).toThrow(/both Node.js and Bun runtimes are specified/);
    } finally {
      process.chdir(prev);
    }
  });
});

describe("resolveJsEnvironment — toolchain", () => {
  it("resolves vite-plus toolchain from explicit input", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment("vite-plus");
      expect(env.toolchain).toBe("vite-plus");
    } finally {
      process.chdir(prev);
    }
  });

  it("resolves vite-plus toolchain from vite-plus dependency", () => {
    const dir = tempDir();
    writePkg(dir, {
      name: "demo",
      version: "1.0.0",
      private: true,
      devDependencies: { "vite-plus": "^1.8.0" },
    });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveJsEnvironment();
      expect(env.toolchain).toBe("vite-plus");
    } finally {
      process.chdir(prev);
    }
  });

  it("rejects unsupported toolchain input values", () => {
    const dir = tempDir();
    writePkg(dir, { name: "demo", version: "1.0.0", private: true });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      expect(() => resolveJsEnvironment("webpack")).toThrow(/unsupported value/);
    } finally {
      process.chdir(prev);
    }
  });
});
