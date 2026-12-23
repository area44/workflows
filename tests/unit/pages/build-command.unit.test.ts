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

function canCreateSymlinks(): boolean {
  try {
    const dir = tempDir();
    const target = path.join(dir, "target");
    fs.mkdirSync(target);
    fs.symlinkSync(target, path.join(dir, "link"), "dir");
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

const symlinksSupported = canCreateSymlinks();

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

describe("output path safety before build", () => {
  function createEscapeFixture(): { root: string; project: string; outside: string } {
    const root = tempDir();
    const project = path.join(root, "project");
    const outside = path.join(root, "outside");
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "old.html"), "<html>old</html>", "utf8");
    return { root, project, outside };
  }

  function installBuildScript(project: string, marker: string): void {
    const buildScript = path.join(project, "build.js");
    fs.writeFileSync(
      buildScript,
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, "ran");`,
      "utf8",
    );
    process.env.BUILD_COMMAND = `node "${buildScript}"`;
  }

  it("refuses an output path that escapes the project via '..' without moving or building", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const { root, project, outside } = createEscapeFixture();
    const marker = path.join(project, "build-ran.txt");
    installBuildScript(project, marker);
    process.env.BUILD_PATH = "../outside";
    const prev = process.cwd();
    process.chdir(project);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).not.toBe(0);
      expect(fs.existsSync(marker)).toBe(false);
      expect(fs.readFileSync(path.join(outside, "old.html"), "utf8")).toBe("<html>old</html>");
      expect(fs.readdirSync(outside)).toEqual(["old.html"]);
      // The previous output was not moved aside (no backup left next to it).
      expect(fs.readdirSync(root).sort()).toEqual(["outside", "project"]);
    } finally {
      process.chdir(prev);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses an absolute output path outside the project without moving or building", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const { root, project, outside } = createEscapeFixture();
    const marker = path.join(project, "build-ran.txt");
    installBuildScript(project, marker);
    process.env.BUILD_PATH = outside;
    const prev = process.cwd();
    process.chdir(project);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).not.toBe(0);
      expect(fs.existsSync(marker)).toBe(false);
      expect(fs.readFileSync(path.join(outside, "old.html"), "utf8")).toBe("<html>old</html>");
      expect(fs.readdirSync(root).sort()).toEqual(["outside", "project"]);
    } finally {
      process.chdir(prev);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a non-directory output path without moving or building", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const { root, project } = createEscapeFixture();
    const marker = path.join(project, "build-ran.txt");
    installBuildScript(project, marker);
    const fileOutput = path.join(project, "dist");
    fs.writeFileSync(fileOutput, "old output", "utf8");
    process.env.BUILD_PATH = "dist";
    const prev = process.cwd();
    process.chdir(project);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).not.toBe(0);
      expect(fs.existsSync(marker)).toBe(false);
      expect(fs.readFileSync(fileOutput, "utf8")).toBe("old output");
      expect(fs.readdirSync(project).sort()).toEqual(["build.js", "dist"]);
    } finally {
      process.chdir(prev);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a symlink output directory without moving or building", async (context) => {
    if (!symlinksSupported) {
      context.skip();
      return;
    }
    process.env.PACKAGE_MANAGER = "npm";
    const { root, project, outside } = createEscapeFixture();
    const marker = path.join(project, "build-ran.txt");
    installBuildScript(project, marker);
    fs.symlinkSync(outside, path.join(project, "dist"), "dir");
    process.env.BUILD_PATH = "dist";
    const prev = process.cwd();
    process.chdir(project);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).not.toBe(0);
      expect(fs.existsSync(marker)).toBe(false);
      expect(fs.lstatSync(path.join(project, "dist")).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(path.join(outside, "old.html"), "utf8")).toBe("<html>old</html>");
      expect(fs.readdirSync(project).sort()).toEqual(["build.js", "dist"]);
    } finally {
      process.chdir(prev);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses an output path through a symlinked parent that escapes the project", async (context) => {
    if (!symlinksSupported) {
      context.skip();
      return;
    }
    process.env.PACKAGE_MANAGER = "npm";
    const { root, project, outside } = createEscapeFixture();
    const marker = path.join(project, "build-ran.txt");
    installBuildScript(project, marker);
    fs.symlinkSync(outside, path.join(project, "link"), "dir");
    process.env.BUILD_PATH = "link/dist";
    const prev = process.cwd();
    process.chdir(project);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).not.toBe(0);
      expect(fs.existsSync(marker)).toBe(false);
      expect(fs.lstatSync(path.join(project, "link")).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(path.join(outside, "old.html"), "utf8")).toBe("<html>old</html>");
      expect(fs.readdirSync(project).sort()).toEqual(["build.js", "link"]);
    } finally {
      process.chdir(prev);
      fs.rmSync(root, { recursive: true, force: true });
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

  it("fails closed when the build produces no output and restores the previous output", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    process.env.BUILD_COMMAND = "node -e process.exit(0)";
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    // Pre-existing output from a previous build; it must be restored, not left deleted.
    fs.writeFileSync(path.join(dir, "dist", "stale-index.html"), "<html>old</html>", "utf8");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).not.toBe(0);
      expect(fs.readdirSync(path.join(dir, "dist"))).toEqual(["stale-index.html"]);
      expect(fs.readFileSync(path.join(dir, "dist/stale-index.html"), "utf8")).toBe(
        "<html>old</html>",
      );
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
    // Old output exists; after the failed build it is restored (the action still fails,
    // so it is not deployed).
    fs.writeFileSync(path.join(dir, "dist", "stale-index.html"), "<html>old</html>", "utf8");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommand({ exitOnFailure: false });
      expect(code).toBe(2);
      // validateBuildOutput is never reached; the previous output is restored in place.
      expect(fs.readdirSync(path.join(dir, "dist"))).toEqual(["stale-index.html"]);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("restores the previous output before exiting when exitOnFailure is true", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    process.env.BUILD_COMMAND = "node -e process.exit(2)";
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "stale-index.html"), "<html>old</html>", "utf8");
    const exit = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
      throw new Error(`process.exit:${String(code)}`);
    });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      await expect(runBuildCommand()).rejects.toThrow("process.exit:2");
      expect(exit).toHaveBeenCalledWith(2);
      expect(fs.readdirSync(path.join(dir, "dist"))).toEqual(["stale-index.html"]);
    } finally {
      process.chdir(prev);
      vi.restoreAllMocks();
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

  it("passes twice in a row when a deterministic rebuild recreates identical output", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const dir = tempDir();
    const buildScript = path.join(dir, "build.js");
    // Deterministic content: the second build produces byte-identical output to the first,
    // which a before/after content-hash comparison would incorrectly treat as "no new output".
    fs.writeFileSync(
      buildScript,
      "const fs = require('node:fs'); fs.mkdirSync('dist/assets', { recursive: true }); fs.writeFileSync('dist/index.html', '<html>deterministic</html>'); fs.writeFileSync('dist/assets/app.js', 'console.log(1);');",
      "utf8",
    );
    process.env.BUILD_COMMAND = `node "${buildScript}"`;
    const prev = process.cwd();
    process.chdir(dir);
    try {
      expect(await runBuildCommand({ exitOnFailure: false })).toBe(0);
      expect(await runBuildCommand({ exitOnFailure: false })).toBe(0);
      expect(fs.readFileSync(path.join(dir, "dist/index.html"), "utf8")).toBe(
        "<html>deterministic</html>",
      );
      // The moved-aside previous output is cleaned up after success.
      expect(fs.readdirSync(dir).sort()).toEqual(["build.js", "dist"]);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes when the build regenerates nested assets in a clean output directory", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const dir = tempDir();
    const buildScript = path.join(dir, "build.js");
    // Rewrites a nested asset with new content and recreates the main entry point. The build
    // runs against a cleaned output directory, so all files are regenerated from scratch.
    fs.writeFileSync(
      buildScript,
      "const fs = require('node:fs'); fs.mkdirSync('dist/assets', { recursive: true }); fs.writeFileSync('dist/index.html', '<html>same</html>', 'utf8'); fs.writeFileSync('dist/assets/app.js', 'console.log(2);', 'utf8');",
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
    lstat: (file) => fs.lstatSync(file),
    realpath: (file) => fs.realpathSync(file),
    rename: (oldPath, newPath) => fs.renameSync(oldPath, newPath),
    remove: (filePath) => fs.rmSync(filePath, { recursive: true, force: true }),
    mkdir: (dir) => fs.mkdirSync(dir, { recursive: true }),
  };
}

/**
 * Filesystem seam that fails the clean-output preparation in controlled ways: `failMkdir`
 * throws when recreating the output directory after the rename, and `failRollbackRename`
 * fails the rename that moves the backup back (after the initial move).
 */
function prepareFailureFileSystem(options: {
  failMkdir: boolean;
  failRollbackRename: boolean;
  outputDir: string;
}): OutputDirFileSystem {
  const base = blockingFileSystem({ dirs: new Set(), files: new Set() });
  const output = path.resolve(options.outputDir);
  let renames = 0;
  return {
    ...base,
    mkdir: (target) => {
      if (options.failMkdir && path.resolve(target) === output) {
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      }
      base.mkdir(target);
    },
    rename: (from, to) => {
      renames += 1;
      if (options.failRollbackRename && renames > 1) {
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      }
      base.rename(from, to);
    },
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

describe("clean output preparation rollback", () => {
  it("restores the previous output when recreating the clean output directory fails", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "stale-index.html"), "<html>old</html>", "utf8");
    const marker = path.join(dir, "build-ran.txt");
    const buildScript = path.join(dir, "build.js");
    fs.writeFileSync(
      buildScript,
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, "ran");`,
      "utf8",
    );
    process.env.BUILD_COMMAND = `node "${buildScript}"`;
    const fsImpl = prepareFailureFileSystem({
      failMkdir: true,
      failRollbackRename: false,
      outputDir: path.join(dir, "dist"),
    });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommandWithOutputDirFs({ exitOnFailure: false }, fsImpl);
      expect(code).not.toBe(0);
      // The build never ran; the old output was restored in place and no backup remains.
      expect(fs.existsSync(marker)).toBe(false);
      expect(fs.readdirSync(path.join(dir, "dist"))).toEqual(["stale-index.html"]);
      expect(fs.readFileSync(path.join(dir, "dist/stale-index.html"), "utf8")).toBe(
        "<html>old</html>",
      );
      expect(fs.readdirSync(dir).sort()).toEqual(["build.js", "dist"]);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports both failures when restoring the previous output also fails", async () => {
    process.env.PACKAGE_MANAGER = "npm";
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "stale-index.html"), "<html>old</html>", "utf8");
    process.env.RUNNER_TEMP = dir;
    const fsImpl = prepareFailureFileSystem({
      failMkdir: true,
      failRollbackRename: true,
      outputDir: path.join(dir, "dist"),
    });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const code = await runBuildCommandWithOutputDirFs({ exitOnFailure: false }, fsImpl);
      expect(code).not.toBe(0);
      const log = fs.readFileSync(path.join(dir, "pages_build_error.log"), "utf8");
      expect(log).toContain("Unable to recreate build output directory 'dist'");
      expect(log).toContain("Unable to restore the previous build output directory 'dist'");

      // Rollback is impossible here, so the old output remains in the hidden backup and the
      // error points at it rather than leaving the failure silent.
      const backups = fs.readdirSync(dir).filter((entry) => entry.startsWith(".dist.before-"));
      expect(backups).toHaveLength(1);
      expect(fs.readFileSync(path.join(dir, backups[0], "stale-index.html"), "utf8")).toBe(
        "<html>old</html>",
      );
      expect(fs.existsSync(path.join(dir, "dist"))).toBe(false);
      expect(log).toContain(backups[0]);
    } finally {
      process.chdir(prev);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
