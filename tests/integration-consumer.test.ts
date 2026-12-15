/**
 * Consumer Project Module Integration Suite
 *
 * Scope & Architecture:
 * This test suite validates module-level integration between domain modules in `src/`
 * (resolveEnvironment, resolveSiteVariables, resolveBuildCommandToParse, selectAutofixScripts)
 * against a dynamically generated consumer project fixture.
 *
 * Direct module imports are used here for fast local unit/component validation.
 * Full composite action-level execution is verified in CI via `.github/workflows/test-actions.yml`.
 */

import * as core from "@actions/core";
import { createConsumerProject } from "@tests/helpers/consumer-project/index";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { CargoAdapter } from "@/autofix/adapters/rust/cargo";
import { buildProjectContexts } from "@/autofix/context-builder";
import { disabledCapabilities } from "@/autofix/capabilities";
import { resolveEnvironment, writeOutput } from "@/environment-resolver";
import { inspectJsProjectEnvironment, selectAutofixScripts } from "@/javascript-env";
import { resolveBuildCommandToParse, resolveBuildOutputPath } from "@/pages/build-command";
import { resolveSiteVariables, setSiteVariables } from "@/pages/site-variables";
import { inspectRustProject } from "@/rust-env";

vi.mock("@actions/core");
vi.mock("@actions/exec");

async function rustContextFor(dir: string) {
  const contexts = await buildProjectContexts(dir);
  return (
    contexts.find((c) => c.cwd === path.resolve(dir)) ??
    contexts.find((c) => c.rust?.hasManifest || c.rust?.hasProject) ??
    contexts[0]
  );
}

describe("Consumer Project Module Integration Suite", async () => {
  const originalCwd = process.cwd();
  const originalEnv = { ...process.env };

  let tempDir: string;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    process.env = { ...originalEnv };

    // Create an isolated temporary working directory for each test and generate consumer project files
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer_integration_test_"));
    createConsumerProject(tempDir);
    process.chdir(tempDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    process.env = { ...originalEnv };
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe("Environment Resolution", async () => {
    it("resolves full JS and Python environment for consumer project", async () => {
      const env = resolveEnvironment();

      // JS Environment verification
      expect(env.javascript.detected).toBe(true);
      expect(env.javascript.packageManager).toMatchObject({ name: "npm" });
      expect(env.javascript.runtime.name).toBe("node");
      expect(env.javascript.toolchain).toBeUndefined();

      // Python Environment verification
      expect(env.python.detected).toBe(true);
      expect(env.python.packageManager?.name).toBe("pip");
    });

    it("writes canonical action outputs for consumer project", async () => {
      const env = resolveEnvironment();
      writeOutput(env);

      expect(core.setOutput).toHaveBeenCalledWith("javascript-detected", "true");
      expect(core.setOutput).toHaveBeenCalledWith("javascript-package-manager", "npm");
      expect(core.setOutput).toHaveBeenCalledWith("javascript-runtime", "node");
      expect(core.setOutput).toHaveBeenCalledWith("javascript-toolchain", "");
      expect(core.setOutput).toHaveBeenCalledWith("python-detected", "true");
      expect(core.setOutput).toHaveBeenCalledWith("python-package-manager", "pip");
    });

    it("resolves Bun runtime with Vite+ toolchain and sets expected setup flags", async () => {
      const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer_bun_vp_test_"));
      createConsumerProject(fixtureDir, {
        action: "pages",
        runtime: "bun",
        pm: "bun@1.4",
        toolchain: "vite-plus",
        type: "vite-plus",
      });
      process.chdir(fixtureDir);

      try {
        const env = resolveEnvironment();
        expect(env.javascript.runtime.name).toBe("bun");
        expect(env.javascript.toolchain).toBe("vite-plus");

        writeOutput(env);

        expect(core.setOutput).toHaveBeenCalledWith("javascript-runtime", "bun");
        expect(core.setOutput).toHaveBeenCalledWith("javascript-toolchain", "vite-plus");
        expect(core.setOutput).toHaveBeenCalledWith("setup-javascript-runtime", "true");
        expect(core.setOutput).toHaveBeenCalledWith("setup-javascript-runtime-name", "bun");
      } finally {
        process.chdir(originalCwd);
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
    });
  });

  describe("Rust Environment", async () => {
    it("detects a root Cargo project without a toolchain file and plans stable setup", async () => {
      const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer_rust_basic_"));
      createConsumerProject(fixtureDir, {
        action: "autofix",
        runtime: "node",
        pm: "npm",
        type: "rust-basic",
        hasJsProject: false,
        hasPythonSource: false,
        hasRustProject: true,
      });
      process.chdir(fixtureDir);

      try {
        const env = resolveEnvironment();
        expect(env.rust.detected).toBe(true);
        expect(env.rust.hasProject).toBe(true);
        expect(env.rust.toolchain).toBeUndefined();

        writeOutput(env);

        expect(core.setOutput).toHaveBeenCalledWith("rust-setup", "true");
        expect(core.setOutput).toHaveBeenCalledWith("rust-toolchain-channel", "");
        expect(core.setOutput).toHaveBeenCalledWith("rust-toolchain-dir", "");
      } finally {
        process.chdir(originalCwd);
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
    });

    it("reads channel and components from a root rust-toolchain.toml", async () => {
      const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer_rust_toml_"));
      createConsumerProject(fixtureDir, {
        action: "autofix",
        runtime: "node",
        pm: "npm",
        type: "rust-toolchain-toml",
        hasJsProject: false,
        hasPythonSource: false,
        hasRustProject: true,
        rustToolchain: "1.75.0",
        rustToolchainFile: "toml",
      });
      process.chdir(fixtureDir);

      try {
        const env = resolveEnvironment();
        expect(env.rust.toolchain?.channel).toBe("1.75.0");
        expect(env.rust.toolchain?.fileName).toBe("rust-toolchain.toml");

        writeOutput(env);

        expect(core.setOutput).toHaveBeenCalledWith("rust-setup", "true");
        expect(core.setOutput).toHaveBeenCalledWith("rust-toolchain-channel", "1.75.0");
        expect(core.setOutput).toHaveBeenCalledWith("rust-toolchain-dir", "");
      } finally {
        process.chdir(originalCwd);
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
    });

    it("reads the channel from a legacy rust-toolchain file", async () => {
      const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer_rust_plain_"));
      createConsumerProject(fixtureDir, {
        action: "autofix",
        runtime: "node",
        pm: "npm",
        type: "rust-toolchain-plain",
        hasJsProject: false,
        hasPythonSource: false,
        hasRustProject: true,
        rustToolchain: "nightly-2024-01-01",
        rustToolchainFile: "plain",
      });
      process.chdir(fixtureDir);

      try {
        const env = resolveEnvironment();
        expect(env.rust.toolchain?.channel).toBe("nightly-2024-01-01");
        expect(env.rust.toolchain?.fileName).toBe("rust-toolchain");
      } finally {
        process.chdir(originalCwd);
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
    });

    it("detects a Cargo project in a subdirectory and reports its toolchain dir", async () => {
      const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer_rust_subdir_"));
      createConsumerProject(fixtureDir, {
        action: "autofix",
        runtime: "node",
        pm: "npm",
        type: "rust-subdir",
        hasJsProject: false,
        hasPythonSource: false,
        hasRustProject: true,
        rustSubdir: true,
        rustToolchain: "stable",
        rustToolchainFile: "toml",
      });
      process.chdir(fixtureDir);

      try {
        const env = resolveEnvironment();
        expect(env.rust.detected).toBe(true);
        expect(env.rust.hasProject).toBe(true);
        expect(env.rust.toolchain?.channel).toBe("stable");

        writeOutput(env);

        expect(core.setOutput).toHaveBeenCalledWith("rust-setup", "true");
        expect(core.setOutput).toHaveBeenCalledWith("rust-toolchain-dir", "backend");
      } finally {
        process.chdir(originalCwd);
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
    });

    it("does not plan Rust setup when no Cargo project exists", async () => {
      const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer_rust_none_"));
      createConsumerProject(fixtureDir, {
        action: "autofix",
        runtime: "node",
        pm: "npm",
        type: "basic",
        hasJsProject: true,
        hasPythonSource: false,
        hasRustProject: false,
      });
      process.chdir(fixtureDir);

      try {
        const env = resolveEnvironment();
        expect(env.rust.detected).toBe(false);

        writeOutput(env);

        expect(core.setOutput).toHaveBeenCalledWith("rust-setup", "false");
      } finally {
        process.chdir(originalCwd);
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
    });
  });

  describe("Site Variables Resolution", async () => {
    it("resolves and sets SITE, BASE, and BASE_URL for consumer project repository", async () => {
      process.env.GITHUB_REPOSITORY = "example-org/consumer-project";
      process.env.GITHUB_REPOSITORY_OWNER = "example-org";
      process.env.GITHUB_ACTION_PATH = "/runner/actions/pages";

      const vars = resolveSiteVariables(process.env);
      expect(vars).toEqual({
        site: "https://example-org.github.io",
        base: "/consumer-project/",
      });

      setSiteVariables();
      expect(core.exportVariable).toHaveBeenCalledWith("SITE", "https://example-org.github.io");
      expect(core.exportVariable).toHaveBeenCalledWith("BASE", "/consumer-project/");
      expect(core.exportVariable).toHaveBeenCalledWith("BASE_URL", "/consumer-project/");
    });
  });

  describe("Build Command & Output Path Resolution", async () => {
    it("resolves default build command and output path for consumer project", async () => {
      const env = resolveEnvironment();
      const buildCmd = await resolveBuildCommandToParse(
        undefined,
        undefined,
        env.javascript.packageManager.name,
      );

      expect(buildCmd).toBe("npm run build");

      const outputPath = resolveBuildOutputPath("");
      expect(outputPath).toBe("dist");
    });

    it("resolves custom build command and custom output path for consumer project", async () => {
      const env = resolveEnvironment();
      const buildCmd = await resolveBuildCommandToParse(
        "npm run custom-build",
        undefined,
        env.javascript.packageManager.name,
      );

      expect(buildCmd).toBe("npm run custom-build");

      const outputPath = resolveBuildOutputPath("  custom_build_dir/ ");
      expect(outputPath).toBe("custom_build_dir/");
    });
  });

  describe("Autofix Script Selection", async () => {
    it("selects lint and format scripts defined in consumer package.json", async () => {
      const project = inspectJsProjectEnvironment();
      const scripts = selectAutofixScripts(project.packageJson?.scripts);
      expect(scripts).toEqual(["format", "lint"]);
    });
  });

  describe("Error Diagnostics & Edge Cases", async () => {
    it("records packageJsonError when package.json is malformed JSON", async () => {
      fs.writeFileSync("package.json", "{ malformed json content }");

      const project = inspectJsProjectEnvironment();
      expect(project.packageJsonError).toContain("Failed to parse package.json");
    });
  });

  describe("Cargo Dependency Synchronization", async () => {
    const originalCwd = process.cwd();

    afterEach(() => {
      process.chdir(originalCwd);
      vi.restoreAllMocks();
    });

    function createRustFixture(opts: { withLockfile?: boolean } = {}): string {
      const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer_cargo_"));
      createConsumerProject(fixtureDir, {
        action: "autofix",
        runtime: "node",
        pm: "npm",
        type: "rust-basic",
        hasJsProject: false,
        hasPythonSource: false,
        hasRustProject: true,
      });
      if (opts.withLockfile) {
        fs.writeFileSync(path.join(fixtureDir, "Cargo.lock"), "", "utf8");
      }
      process.chdir(fixtureDir);
      return fixtureDir;
    }

    it("skips cargo fetch when a Cargo project has no Cargo.lock", async () => {
      const fixtureDir = createRustFixture();
      try {
        const adapter = new CargoAdapter();
        const tasks = await adapter.plan(await rustContextFor(fixtureDir));
        expect(tasks).toHaveLength(0);
      } finally {
        process.chdir(originalCwd);
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
    });

    it("runs the native resolver (cargo fetch) when Cargo.lock already exists", async () => {
      const fixtureDir = createRustFixture({ withLockfile: true });
      try {
        const adapter = new CargoAdapter();
        const tasks = await adapter.plan(await rustContextFor(fixtureDir));
        expect(tasks).toHaveLength(1);
        expect(tasks[0].executable).toBe("cargo");
        expect(tasks[0].args).toEqual(["fetch"]);
        expect(tasks[0].args).not.toContain("update");
        expect(tasks[0].args).not.toContain("generate-lockfile");
      } finally {
        process.chdir(originalCwd);
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
    });

    it("runs cargo fetch from the workspace root for a workspace member", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer_cargo_ws_"));
      const memberDir = path.join(wsDir, "member-a");
      fs.mkdirSync(memberDir, { recursive: true });
      fs.writeFileSync(
        path.join(wsDir, "Cargo.toml"),
        '[workspace]\nmembers = ["member-a"]\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(memberDir, "Cargo.toml"),
        '[package]\nname = "member-a"\nversion = "0.1.0"\nedition = "2021"\n',
        "utf8",
      );
      fs.writeFileSync(path.join(wsDir, "Cargo.lock"), "", "utf8");
      try {
        const ctx = inspectRustProject(memberDir);
        expect(ctx.workspaceRootDir).toBe(wsDir);
        expect(ctx.isWorkspace).toBe(true);

        const adapter = new CargoAdapter();
        const tasks = await adapter.plan(
          {
            cwd: memberDir,
            rust: {
              hasSource: true,
              hasProject: true,
              hasManifest: true,
              hasWorkspace: true,
              isWorkspace: true,
              inspection: ctx,
              capabilities: disabledCapabilities(),
            },
          },
        );
        expect(tasks).toHaveLength(1);
        expect(tasks[0].executable).toBe("cargo");
        expect(tasks[0].args).toEqual(["fetch"]);
        expect(tasks[0].cwd).toBe(wsDir);
      } finally {
        process.chdir(originalCwd);
        fs.rmSync(wsDir, { recursive: true, force: true });
      }
    });

    it("runs cargo fetch from a nested project directory", async () => {
      const nestedDir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer_cargo_nested_"));
      const subDir = path.join(nestedDir, "backend");
      fs.mkdirSync(subDir, { recursive: true });
      fs.writeFileSync(
        path.join(subDir, "Cargo.toml"),
        '[package]\nname = "backend"\nversion = "0.1.0"\nedition = "2021"\n',
        "utf8",
      );
      fs.writeFileSync(path.join(subDir, "Cargo.lock"), "", "utf8");
      try {
        const adapter = new CargoAdapter();
        const tasks = await adapter.plan(await rustContextFor(subDir));
        expect(tasks).toHaveLength(1);
        expect(tasks[0].executable).toBe("cargo");
        expect(tasks[0].args).toEqual(["fetch"]);
        expect(tasks[0].cwd).toBe(subDir);
      } finally {
        process.chdir(originalCwd);
        fs.rmSync(nestedDir, { recursive: true, force: true });
      }
    });

    it("returns no tasks for a non-Rust project", async () => {
      const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer_cargo_norust_"));
      createConsumerProject(fixtureDir, {
        action: "autofix",
        runtime: "node",
        pm: "npm",
        type: "basic",
        hasJsProject: true,
        hasPythonSource: false,
        hasRustProject: false,
      });
      process.chdir(fixtureDir);
      try {
        const adapter = new CargoAdapter();
        const tasks = await adapter.plan({ cwd: fixtureDir });
        expect(tasks).toEqual([]);
      } finally {
        process.chdir(originalCwd);
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
    });
  });
});
