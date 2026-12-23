/**
 * Unit tests for the Pages build command (`src/pages/build-command.ts`).
 *
 * Validates observable behavior, not internal implementation details:
 * - Custom `build-command` input wins over defaults
 * - `vp build` default falls back to `vpr build` when `vp` is unavailable
 * - Fails closed when neither `vp` nor `vpr` is available for Vite+ projects
 * - Defaults to `<package-manager> run build` when no toolchain/default
 * - Command tokenization respects quotes and escapes (no shell expansion)
 * - Build output path defaults to `dist`
 * - Output must exist, be a directory, and be non-empty (fail-closed)
 * - Non-zero build exit codes fail with the documented message
 * - Failure messages are written to `${RUNNER_TEMP}/pages_build_error.log`
 *
 * `process.env` is snapshotted and restored in `beforeEach`/`afterEach`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  captureOutputDirState,
  outputDirStatesEqual,
  parseCommand,
  resolveBuildCommandToParse,
  resolveBuildOutputPath,
  validateBuildOutput,
  runBuildCommand,
  runBuildCommandWithOutputDirFs,
  type OutputDirFileSystem,
} from "@/pages/build-command";

const origEnv = { ...process.env };

beforeEach(() => {
  process.env = { ...origEnv, NODE_ENV: "test" };
  delete process.env.BUILD_COMMAND;
  delete process.env.DEFAULT_BUILD_COMMAND;
  delete process.env.PACKAGE_MANAGER;
  delete process.env.BUILD_PATH;
  delete process.env.RUNNER_TEMP;
  vi.restoreAllMocks();
});

afterEach(() => {
  process.env = { ...origEnv };
});

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `pages-build-${process.pid}-`));
}

describe("resolveBuildCommandToParse", () => {
  it("returns the custom build command when set", async () => {
    const cmd = await resolveBuildCommandToParse("npm run custom-build");
    expect(cmd).toBe("npm run custom-build");
  });

  it("falls back to `vpr build` when `vp` is missing but `vpr` exists", async () => {
    const check = async (cmd: string) => cmd !== "vp";
    const result = await resolveBuildCommandToParse(undefined, "vp build", "npm", check);
    expect(result).toBe("vpr build");
  });

  it("throws when neither `vp` nor `vpr` is available for Vite+ default", async () => {
    const check = async () => false;
    await expect(resolveBuildCommandToParse(undefined, "vp build", "npm", check)).rejects.toThrow(
      'Primary Vite+ executable "vp" and fallback executable "vpr" are both unavailable',
    );
  });

  it("defaults to `<pm> run build` when no custom or default command", async () => {
    const cmd = await resolveBuildCommandToParse(undefined, undefined, "pnpm");
    expect(cmd).toBe("pnpm run build");
  });
});

describe("parseCommand", () => {
  it("splits a simple command into executable and args", () => {
    expect(parseCommand("npm run build")).toEqual({ command: "npm", args: ["run", "build"] });
  });

  it("respects double-quoted arguments", () => {
    expect(parseCommand('npm run --script="my script"')).toEqual({
      command: "npm",
      args: ["run", "--script=my script"],
    });
  });

  it("respects single-quoted arguments", () => {
    expect(parseCommand("npm run --script='my script'")).toEqual({
      command: "npm",
      args: ["run", "--script=my script"],
    });
  });

  it("handles escaped characters", () => {
    expect(parseCommand("npm run build\\ --flag")).toEqual({
      command: "npm",
      args: ["run", "build --flag"],
    });
  });

  it("throws on empty command", () => {
    expect(() => parseCommand("")).toThrow("Build command string is empty.");
    expect(() => parseCommand("   ")).toThrow("Build command string is empty.");
  });

  it("throws on unterminated quotes", () => {
    expect(() => parseCommand('npm run "build')).toThrow(
      "Unterminated quote in build command string.",
    );
    expect(() => parseCommand("npm run 'build")).toThrow(
      "Unterminated quote in build command string.",
    );
  });

  it("parses an executable whose path contains spaces (quoted)", () => {
    expect(parseCommand('"C:/Program Files/nodejs/node.exe" -e "process.exit(0)"')).toEqual({
      command: "C:/Program Files/nodejs/node.exe",
      args: ["-e", "process.exit(0)"],
    });
  });

  it("parses an executable whose path contains spaces (single-quoted)", () => {
    expect(parseCommand("'/usr/local/bin/my tool' --flag")).toEqual({
      command: "/usr/local/bin/my tool",
      args: ["--flag"],
    });
  });
});

describe("resolveBuildOutputPath", () => {
  it("defaults to `dist` when no path", () => {
    expect(resolveBuildOutputPath()).toBe("dist");
    expect(resolveBuildOutputPath(undefined)).toBe("dist");
  });

  it("defaults to `dist` when path is whitespace-only", () => {
    expect(resolveBuildOutputPath("   ")).toBe("dist");
  });

  it("returns the trimmed path otherwise", () => {
    expect(resolveBuildOutputPath("out")).toBe("out");
    expect(resolveBuildOutputPath("  out  ")).toBe("out");
  });
});

describe("validateBuildOutput", () => {
  it("fails closed when the output directory does not exist", () => {
    const dir = tempDir();
    try {
      expect(() => validateBuildOutput("dist", dir)).toThrow(
        "Configured build output directory 'dist' does not exist.",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the output path is a file, not a directory", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "dist"), "not a directory", "utf8");
    try {
      expect(() => validateBuildOutput("dist", dir)).toThrow(
        "Configured build output path 'dist' is not a directory.",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the output directory is empty", () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    try {
      expect(() => validateBuildOutput("dist", dir)).toThrow(
        "Configured build output directory 'dist' is empty.",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes when the output directory exists, is a directory, and is non-empty", () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "index.html"), "<html></html>", "utf8");
    try {
      // validateBuildOutput returns the trimmed targetPath, not the absolute dir.
      expect(validateBuildOutput("dist", dir)).toBe("dist");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the output path escapes project root via ..", () => {
    const dir = tempDir();
    const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), "escape-shared-"));
    fs.writeFileSync(path.join(sharedDir, "file.txt"), "escape", "utf8");
    try {
      expect(() => validateBuildOutput("../escape-shared", dir)).toThrow("escapes project root");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(sharedDir, { recursive: true, force: true });
    }
  });

  it("fails closed when the output path escapes project root via absolute path", () => {
    const dir = tempDir();
    const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), "escape-abs-"));
    fs.writeFileSync(path.join(sharedDir, "file.txt"), "escape", "utf8");
    try {
      expect(() => validateBuildOutput(sharedDir, dir)).toThrow("escapes project root");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(sharedDir, { recursive: true, force: true });
    }
  });

  it("fails closed when a symlink inside project points outside root", () => {
    const dir = tempDir();
    // Create a real dist inside the project so it passes other checks.
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "index.html"), "<html></html>", "utf8");

    // Check if symlinks are supported in this environment.
    let symlinkSupported = false;
    try {
      const linkTarget = fs.mkdtempSync(path.join(os.tmpdir(), "symlink-target-"));
      const linkPath = path.join(dir, "external-link");
      fs.symlinkSync(linkTarget, linkPath, "dir");
      symlinkSupported = true;
      fs.rmSync(linkTarget, { recursive: true, force: true });
      fs.rmSync(linkPath, { recursive: true, force: true });
    } catch {
      // Symlinks not supported (e.g., Windows without developer mode).
    }

    if (!symlinkSupported) {
      // Cannot test symlink traversal without symlink support.
      return;
    }

    // Create a symlink inside project that points outside root.
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "outside-root-"));
    fs.writeFileSync(path.join(outsideDir, "file.txt"), "escape", "utf8");
    const symlinkPath = path.join(dir, "dist-link");
    fs.symlinkSync(outsideDir, symlinkPath, "dir");

    try {
      expect(() => validateBuildOutput("dist-link", dir)).toThrow("escapes project root");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("validates output in a monorepo subdirectory (build root is a nested cwd)", () => {
    const dir = tempDir();
    const pkgDir = path.join(dir, "packages", "web");
    fs.mkdirSync(path.join(pkgDir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, "dist", "index.html"), "<html></html>", "utf8");
    try {
      expect(validateBuildOutput("dist", pkgDir)).toBe("dist");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes when the output directory contains stale (pre-existing) files — non-empty is the gate", () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    // Stale file from a previous build; still non-empty so validation passes.
    fs.writeFileSync(path.join(dir, "dist", "stale-index.html"), "<html>old</html>", "utf8");
    try {
      expect(validateBuildOutput("dist", dir)).toBe("dist");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("runBuildCommand", () => {
  it("returns the command's non-zero exit code when exitOnFailure is false", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    process.env.BUILD_COMMAND = "node -e process.exit(2)";
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "index.html"), "<html></html>", "utf8");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).toBe(2);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes the failure message to pages_build_error.log when RUNNER_TEMP is set", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    process.env.BUILD_COMMAND = "node -e process.exit(2)";
    process.env.RUNNER_TEMP = os.tmpdir();
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "index.html"), "<html></html>", "utf8");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      await runBuildCommand({ exitOnFailure: false });
      const log = fs.readFileSync(path.join(os.tmpdir(), "pages_build_error.log"), "utf8");
      expect(log).toContain("Build command execution failed with exit code 2.");
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
      try {
        fs.unlinkSync(path.join(os.tmpdir(), "pages_build_error.log"));
      } catch {}
    }
  });

  it("returns 0 when the build succeeds and creates new output", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const dir = tempDir();
    const buildScript = path.join(dir, "build.js");
    fs.writeFileSync(
      buildScript,
      "const fs = require('node:fs'); fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/index.html', '<html></html>');",
      "utf8",
    );
    process.env.BUILD_COMMAND = `node "${buildScript}"`;
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).toBe(0);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the build succeeds but produces no new output (stale artifact protection)", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    process.env.BUILD_COMMAND = "node -e process.exit(0)";
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    // Pre-existing stale output from a previous build.
    fs.writeFileSync(path.join(dir, "dist", "stale-index.html"), "<html>old</html>", "utf8");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).not.toBe(0);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the build fails and does not redeploy old output", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    process.env.BUILD_COMMAND = "node -e process.exit(2)";
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    // Old output exists but must not be redeployed after a failed build.
    fs.writeFileSync(path.join(dir, "dist", "stale-index.html"), "<html>old</html>", "utf8");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).toBe(2);
      // validateBuildOutput should never be reached; output dir still contains only the old file.
      expect(fs.readdirSync(path.join(dir, "dist"))).toEqual(["stale-index.html"]);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes when the output directory contains only newly created files", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const dir = tempDir();
    const buildScript = path.join(dir, "build.js");
    fs.writeFileSync(
      buildScript,
      "const fs = require('node:fs'); fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/new.html', '<html>new</html>');",
      "utf8",
    );
    process.env.BUILD_COMMAND = `node "${buildScript}"`;
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).toBe(0);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the build only touches a file (metadata-only change, no content change)", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const dir = tempDir();
    const buildScript = path.join(dir, "build.js");
    // `touch`-equivalent: bumps mtime but leaves the content bytes untouched. A snapshot
    // based on mtime/size alone would see a change and treat this as new output.
    fs.writeFileSync(
      buildScript,
      "const fs = require('node:fs'); const now = new Date(); fs.utimesSync('dist/index.html', now, now);",
      "utf8",
    );
    process.env.BUILD_COMMAND = `node "${buildScript}"`;
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "index.html"), "<html>same</html>", "utf8");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      // Content unchanged -> must be treated as stale, NOT a successful build.
      expect(code).not.toBe(0);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes when the build updates a file inside a subdirectory (nested assets)", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const dir = tempDir();
    const buildScript = path.join(dir, "build.js");
    // Only updates a nested asset; root index.html content is unchanged. A flat,
    // non-recursive snapshot would miss this and wrongly reject the build.
    fs.writeFileSync(
      buildScript,
      "const fs = require('node:fs'); fs.writeFileSync('dist/assets/app.js', 'console.log(2);', 'utf8');",
      "utf8",
    );
    process.env.BUILD_COMMAND = `node "${buildScript}"`;
    fs.mkdirSync(path.join(dir, "dist", "assets"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "index.html"), "<html>same</html>", "utf8");
    fs.writeFileSync(path.join(dir, "dist", "assets", "app.js"), "console.log(1);", "utf8");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).toBe(0);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the build updates a nested file but restores identical content", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const dir = tempDir();
    const buildScript = path.join(dir, "build.js");
    // Rewrites nested asset with IDENTICAL content (metadata-only change).
    fs.writeFileSync(
      buildScript,
      "const fs = require('node:fs'); fs.mkdirSync('dist/assets', { recursive: true }); fs.writeFileSync('dist/assets/app.js', 'console.log(1);', 'utf8');",
      "utf8",
    );
    process.env.BUILD_COMMAND = `node "${buildScript}"`;
    fs.mkdirSync(path.join(dir, "dist", "assets"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "index.html"), "<html>same</html>", "utf8");
    fs.writeFileSync(path.join(dir, "dist", "assets", "app.js"), "console.log(1);", "utf8");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).not.toBe(0);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("captureOutputDirState", () => {
    it("returns an empty map when the output directory does not exist", () => {
      const dir = tempDir();
      try {
        expect(captureOutputDirState("dist", dir)).toEqual(new Map());
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("captures content hashes and relative paths for top-level files", () => {
      const dir = tempDir();
      const outDir = path.join(dir, "dist");
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, "a.html"), "hello", "utf8");
      fs.writeFileSync(path.join(outDir, "b.html"), "world", "utf8");
      try {
        const state = captureOutputDirState("dist", dir);
        expect(state.size).toBe(2);
        expect(state.get("a.html")!.contentHash).toHaveLength(64); // SHA-256 hex
        expect(state.get("a.html")!.size).toBe(5);
        expect(state.get("b.html")!.size).toBe(5);
        expect(state.has("a.html")).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("returns an empty map for an empty output directory", () => {
      const dir = tempDir();
      fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
      try {
        expect(captureOutputDirState("dist", dir)).toEqual(new Map());
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("recurses into subdirectories and keys by relative path", () => {
      const dir = tempDir();
      const outDir = path.join(dir, "dist");
      fs.mkdirSync(path.join(outDir, "assets", "js"), { recursive: true });
      fs.writeFileSync(path.join(outDir, "index.html"), "<html></html>", "utf8");
      fs.writeFileSync(path.join(outDir, "assets", "app.js"), "console.log(1)", "utf8");
      fs.writeFileSync(path.join(outDir, "assets", "js", "lib.js"), "export {} ;", "utf8");
      try {
        const state = captureOutputDirState("dist", dir);
        expect(state.has("index.html")).toBe(true);
        expect(state.has("assets/app.js")).toBe(true);
        expect(state.has("assets/js/lib.js")).toBe(true);
        expect(state.size).toBe(3);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("outputDirStatesEqual", () => {
    it("returns true for identical content hashes", () => {
      const a = new Map<string, { contentHash: string; size: number }>([
        ["index.html", { contentHash: "abc", size: 10 }],
      ]);
      const b = new Map<string, { contentHash: string; size: number }>([
        ["index.html", { contentHash: "abc", size: 10 }],
      ]);
      expect(outputDirStatesEqual(a, b)).toBe(true);
    });

    it("returns false when file count differs", () => {
      const a = new Map<string, { contentHash: string; size: number }>([
        ["index.html", { contentHash: "abc", size: 10 }],
      ]);
      const b = new Map<string, { contentHash: string; size: number }>();
      expect(outputDirStatesEqual(a, b)).toBe(false);
    });

    it("returns false when content hash differs", () => {
      const a = new Map<string, { contentHash: string; size: number }>([
        ["index.html", { contentHash: "abc", size: 10 }],
      ]);
      const b = new Map<string, { contentHash: string; size: number }>([
        ["index.html", { contentHash: "xyz", size: 10 }],
      ]);
      expect(outputDirStatesEqual(a, b)).toBe(false);
    });

    it("returns false when relative path set differs (nested vs flat)", () => {
      const a = new Map<string, { contentHash: string; size: number }>([
        ["index.html", { contentHash: "abc", size: 10 }],
      ]);
      const b = new Map<string, { contentHash: string; size: number }>([
        ["assets/app.js", { contentHash: "abc", size: 10 }],
      ]);
      expect(outputDirStatesEqual(a, b)).toBe(false);
    });
  });
});

interface BlockingPaths {
  dirs: Set<string>;
  files: Set<string>;
}

/**
 * Filesystem seam that delegates to the real FS but throws EACCES for the paths listed in
 * `blocked`. This simulates an OS-level permission denial deterministically (Windows/chmod
 * cannot reliably produce unreadable files), while the snapshot/build logic under test is
 * the real implementation.
 */
function blockingFileSystem(blocked: BlockingPaths): OutputDirFileSystem {
  const isBlockedDir = (target: string): boolean =>
    [...blocked.dirs].some((dir) => target === dir || target.startsWith(`${dir}${path.sep}`));
  return {
    readdir: (dir) => {
      if (isBlockedDir(dir)) {
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      }
      return fs.readdirSync(dir, { withFileTypes: true });
    },
    readFile: (file) => {
      if (blocked.files.has(file)) {
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      }
      return fs.readFileSync(file);
    },
    stat: (file) => fs.statSync(file),
  };
}

describe("captureOutputDirState incomplete snapshots fail closed", () => {
  it("throws when a nested directory cannot be listed", () => {
    const dir = tempDir();
    const outDir = path.join(dir, "dist");
    fs.mkdirSync(path.join(outDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(outDir, "index.html"), "<html></html>", "utf8");
    fs.writeFileSync(path.join(outDir, "assets", "app.js"), "console.log(1)", "utf8");
    try {
      const fsImpl = blockingFileSystem({
        dirs: new Set([path.join(outDir, "assets")]),
        files: new Set(),
      });
      expect(() => captureOutputDirState("dist", dir, fsImpl)).toThrow(
        /Unable to fully inspect build output directory 'dist'.*cannot list 'assets'/,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws when a file cannot be read", () => {
    const dir = tempDir();
    const outDir = path.join(dir, "dist");
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "index.html"), "<html></html>", "utf8");
    fs.writeFileSync(path.join(outDir, "locked.txt"), "secret", "utf8");
    try {
      const fsImpl = blockingFileSystem({
        dirs: new Set(),
        files: new Set([path.join(outDir, "locked.txt")]),
      });
      expect(() => captureOutputDirState("dist", dir, fsImpl)).toThrow(
        /Unable to fully inspect build output directory 'dist'.*cannot read 'locked\.txt'/,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws when the output path exists but is not a directory", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "dist"), "not a directory", "utf8");
    try {
      expect(() => captureOutputDirState("dist", dir)).toThrow(/exists but is not a directory/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("stale-artifact protection with unreadable output (build fails closed)", () => {
  it("fails closed when the build leaves an unreadable nested directory", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const dir = tempDir();
    const buildScript = path.join(dir, "build.js");
    fs.writeFileSync(
      buildScript,
      "const fs = require('node:fs'); fs.mkdirSync('dist/locked', { recursive: true }); fs.writeFileSync('dist/locked/secret.txt', 'secret');",
      "utf8",
    );
    process.env.BUILD_COMMAND = `node "${buildScript}"`;
    process.env.RUNNER_TEMP = dir;
    const outDir = path.join(dir, "dist");
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "index.html"), "<html>same</html>", "utf8");
    const fsImpl = blockingFileSystem({
      dirs: new Set([path.join(outDir, "locked")]),
      files: new Set(),
    });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommandWithOutputDirFs({ exitOnFailure: false }, fsImpl);
      expect(code).not.toBe(0);
      const log = fs.readFileSync(path.join(dir, "pages_build_error.log"), "utf8");
      expect(log).toContain(
        "Unable to fully inspect build output directory 'dist' after the build",
      );
      expect(log).toContain("Refusing to redeploy stale artifacts");
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the build leaves an unreadable file", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const dir = tempDir();
    const buildScript = path.join(dir, "build.js");
    fs.writeFileSync(
      buildScript,
      "const fs = require('node:fs'); fs.writeFileSync('dist/locked.txt', 'secret');",
      "utf8",
    );
    process.env.BUILD_COMMAND = `node "${buildScript}"`;
    process.env.RUNNER_TEMP = dir;
    const outDir = path.join(dir, "dist");
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "index.html"), "<html>same</html>", "utf8");
    const fsImpl = blockingFileSystem({
      dirs: new Set(),
      files: new Set([path.join(outDir, "locked.txt")]),
    });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommandWithOutputDirFs({ exitOnFailure: false }, fsImpl);
      expect(code).not.toBe(0);
      const log = fs.readFileSync(path.join(dir, "pages_build_error.log"), "utf8");
      expect(log).toContain(
        "Unable to fully inspect build output directory 'dist' after the build",
      );
      expect(log).toContain("cannot read 'locked.txt'");
      expect(log).toContain("Refusing to redeploy stale artifacts");
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
