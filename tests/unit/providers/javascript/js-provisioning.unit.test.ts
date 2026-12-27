/**
 * Focused regression tests for JavaScript tool provisioning
 * (`src/autofix/tool-provisioning.ts`, `src/autofix/providers/javascript.ts`).
 *
 * Covers scenarios not already exercised by tests/tool-provisioning.test.ts:
 * - `optionalDependencies` count as declared (project-dependency, requires install)
 * * Per-tool independence: one tool's provisioning failure does not block others
 * - `npm-scripts` uses the "path" source and never requires project install
 * - npx provisioning args for non-Vite+ tools (biome, eslint, prettier, oxlint, oxfmt)
 * - declared-but-missing-exe for a non-Vite+ tool falls back to npx when not installed
 *
 * Mocks `@actions/io` `which` so no real binaries or network are involved.
 */
import * as io from "@actions/io";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ExecutionTask, ProjectContext } from "@/autofix/types";

import { resolveJsPm } from "@/autofix/providers/javascript";
import {
  collectProvisioningRequirements,
  provisionTool,
  requiresProjectDependencies,
} from "@/autofix/tool-provisioning";
import { resolveSupportedPackageManager, type JsPackageManifest } from "@/javascript-env";

vi.mock("@actions/core");
vi.mock("@actions/io");

let tempDir: string;

function makeTask(overrides: Partial<ExecutionTask> = {}): ExecutionTask {
  return {
    id: "biome-fmt",
    toolId: "biome",
    toolName: "Biome",
    capability: "format",
    executable: "biome",
    args: ["format", "--write", "."],
    cwd: tempDir,
    requiredPackage: "@biomejs/biome",
    resolution: "project-binary",
    ...overrides,
  };
}

function makeContext(
  packageJson: JsPackageManifest | undefined,
  hasWorkspace = false,
): ProjectContext {
  return {
    cwd: tempDir,
    javascript: {
      env: {
        hasPackageJson: packageJson !== undefined,
        packageJson,
        hasBunVersionFile: false,
        hasNodeVersionFile: false,
        hasPnpmLock: false,
        hasPackageLock: false,
        hasBunLock: false,
      },
      hasSource: true,
      hasManifest: packageJson !== undefined,
      hasWorkspace,
      capabilities: {
        dependency: { enabled: true, reason: "test" },
        format: { enabled: true, reason: "test" },
        lint: { enabled: true, reason: "test" },
      },
    },
  };
}

describe("JS provisioning: optional dependencies count as declared", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "js-provisioning-optional-"));
    process.chdir(tempDir);
    vi.spyOn(io, "which").mockResolvedValue("");
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("treats a tool in optionalDependencies as declared (project-dependency, requires install)", async () => {
    const resolved = await provisionTool(
      makeTask(),
      makeContext({
        name: "plain",
        version: "0.0.0",
        private: true,
        optionalDependencies: { "@biomejs/biome": "^1.9.4" },
      }),
    );

    expect(resolved.source).toBe("project-dependency");
    expect(resolved.executable).toBe("biome");
    expect(resolved.requiresProjectInstall).toBe(true);
  });

  it("requiresProjectDependencies returns true for optionalDependencies", () => {
    const task = makeTask();
    const ctx = makeContext({
      name: "plain",
      optionalDependencies: { "@biomejs/biome": "^1.9.4" },
    });
    expect(requiresProjectDependencies("biome", task, ctx, "project-dependency")).toBe(true);
  });

  it("does not require project deps when the tool is declared under npx/provisioning source", () => {
    const task = makeTask();
    const ctx = makeContext({
      name: "plain",
      devDependencies: { "@biomejs/biome": "^1.9.4" },
    });
    expect(requiresProjectDependencies("biome", task, ctx, "npx")).toBe(false);
    expect(requiresProjectDependencies("biome", task, ctx, "path")).toBe(false);
    expect(requiresProjectDependencies("biome", task, ctx, "project-binary")).toBe(false);
  });
});

describe("JS provisioning: per-tool independence", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "js-provisioning-independence-"));
    process.chdir(tempDir);
    // biome is NOT on PATH, not declared, not local -> provisionTool throws for biome.
    // prettier IS on PATH -> resolves cleanly.
    vi.spyOn(io, "which").mockImplementation(async (bin: string) => {
      if (bin === "prettier") return "/usr/bin/prettier";
      return "";
    });
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("one tool's provisioning failure does not block another tool from resolving", async () => {
    const prettierTask = makeTask({
      id: "prettier-fmt",
      toolId: "prettier",
      executable: "prettier",
      args: ["--write", "."],
      requiredPackage: "prettier",
    });

    // biome: undeclared, not on PATH, no pinned-version npx? biome HAS a pinned version (1.9.4)
    // so provisionTool provisions via npx instead of throwing. To force a throw, use a toolId
    // without a pinned version and not declared: use a custom toolId.
    const unknownTask = makeTask({
      id: "unknown-tool",
      toolId: "some-unknown-tool",
      toolName: "Some Unknown Tool",
      executable: "some-unknown-tool",
      requiredPackage: "some-unknown-tool",
    });

    const prettierResolved = await provisionTool(prettierTask, makeContext({}));
    expect(prettierResolved.source).toBe("path");
    expect(prettierResolved.executable).toBe("/usr/bin/prettier");

    await expect(provisionTool(unknownTask, makeContext({}))).rejects.toThrow(/not available/);
  });

  it("collectProvisioningRequirements deduplicates by toolId:resolution and never throws", () => {
    const tasks = [
      makeTask({ id: "a", toolId: "biome", executable: "biome" }),
      makeTask({ id: "b", toolId: "biome", executable: "biome" }), // duplicate toolId+resolution
      makeTask({ id: "c", toolId: "prettier", executable: "prettier" }),
    ];
    const reqs = collectProvisioningRequirements(tasks, makeContext({}));
    expect(reqs).toHaveLength(2);
    expect(reqs.map((r) => r.toolId).sort()).toEqual(["biome", "prettier"]);
  });
});

describe("JS provisioning: npm-scripts and local tool cover", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "js-provisioning-script-"));
    process.chdir(tempDir);
    vi.spyOn(io, "which").mockResolvedValue("");
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("npm-scripts resolves with source 'path' and never requires project install", async () => {
    const resolved = await provisionTool(
      makeTask({ toolId: "npm-scripts", executable: "npm", args: ["run", "lint"] }),
      makeContext({ devDependencies: { "some-tool": "^1.0.0" } }),
    );

    expect(resolved.source).toBe("path");
    expect(resolved.executable).toBe("npm");
    expect(resolved.requiresProjectInstall).toBe(false);
  });

  it("a locally installed project binary wins over declaration (project-binary, no install)", async () => {
    const binDir = path.join(tempDir, "node_modules", ".bin");
    fs.mkdirSync(binDir, { recursive: true });
    const biomeBin = path.join(binDir, process.platform === "win32" ? "biome.cmd" : "biome");
    fs.writeFileSync(biomeBin, "");
    if (process.platform !== "win32") fs.chmodSync(biomeBin, 0o755);

    const resolved = await provisionTool(
      makeTask(),
      makeContext({ devDependencies: { "@biomejs/biome": "^1.9.4" } }),
    );

    expect(resolved.source).toBe("project-binary");
    expect(resolved.executable).toBe(biomeBin);
    expect(resolved.requiresProjectInstall).toBe(false);
  });

  it("does not fall back to a global binary when the tool is declared but not installed", async () => {
    vi.spyOn(io, "which").mockResolvedValue("/usr/local/bin/prettier");
    const resolved = await provisionTool(
      makeTask({
        id: "prettier-format",
        toolId: "prettier",
        executable: "prettier",
        requiredPackage: "prettier",
      }),
      makeContext({ devDependencies: { prettier: "^3.0.0" } }),
    );

    expect(resolved.source).toBe("project-dependency");
    expect(resolved.requiresProjectInstall).toBe(true);
  });
});

describe("JS provisioning: package manager validation", () => {
  it("resolves supported package managers and rejects arbitrary safe tokens", () => {
    expect(resolveSupportedPackageManager("npm")).toBe("npm");
    expect(resolveSupportedPackageManager("pnpm")).toBe("pnpm");
    expect(resolveSupportedPackageManager("bun")).toBe("bun");
    expect(() => resolveSupportedPackageManager("node")).toThrow(/Unsupported package manager/);
    expect(() => resolveSupportedPackageManager("yarn")).toThrow(/Unsupported package manager/);
    expect(() => resolveSupportedPackageManager("npm; rm -rf /")).toThrow(
      /Unsupported package manager/,
    );
    expect(() => resolveSupportedPackageManager("pnpm && echo hack")).toThrow(
      /Unsupported package manager/,
    );
  });

  it("rejects an unsupported PACKAGE_MANAGER override in resolveJsPm", () => {
    const original = process.env.PACKAGE_MANAGER;
    process.env.PACKAGE_MANAGER = "node";
    try {
      expect(() =>
        resolveJsPm({
          javascript: {
            env: {
              hasPackageJson: true,
              packageJson: { name: "x" } as JsPackageManifest,
              hasBunVersionFile: false,
              hasNodeVersionFile: false,
              hasPnpmLock: false,
              hasPackageLock: false,
              hasBunLock: false,
            },
          },
        }),
      ).toThrow(/Unsupported package manager/);
    } finally {
      if (original === undefined) delete process.env.PACKAGE_MANAGER;
      else process.env.PACKAGE_MANAGER = original;
    }
  });

  it.each(["npm; rm -rf /", "pnpm && echo hack", "bun || rm -rf /"])(
    "rejects an injected PACKAGE_MANAGER override (%s)",
    (injected) => {
      const original = process.env.PACKAGE_MANAGER;
      process.env.PACKAGE_MANAGER = injected;
      try {
        expect(() => resolveJsPm({})).toThrow(/Unsupported package manager/);
      } finally {
        if (original === undefined) delete process.env.PACKAGE_MANAGER;
        else process.env.PACKAGE_MANAGER = original;
      }
    },
  );
});

describe("JS provisioning: npx args for non-Vite+ tools", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "js-provisioning-npx-"));
    process.chdir(tempDir);
    vi.spyOn(io, "which").mockResolvedValue("");
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("biome provisions via npx with pinned version and package name", async () => {
    const resolved = await provisionTool(
      makeTask(),
      makeContext({ name: "plain", version: "0.0.0", private: true }),
    );

    expect(resolved.source).toBe("npx");
    expect(resolved.executable).toBe("npx");
    expect(resolved.version).toBe("1.9.4");
    expect(resolved.args).toEqual(["--yes", "@biomejs/biome@1.9.4", "format", "--write", "."]);
    expect(resolved.requiresProjectInstall).toBe(false);
  });

  it("eslint provisions via npx with pinned version", async () => {
    const resolved = await provisionTool(
      makeTask({
        id: "eslint-lint",
        toolId: "eslint",
        executable: "eslint",
        args: ["--fix", "."],
        requiredPackage: "eslint",
      }),
      makeContext({ name: "plain", version: "0.0.0", private: true }),
    );

    expect(resolved.source).toBe("npx");
    expect(resolved.args).toEqual(["--yes", "eslint@9.15.0", "--fix", "."]);
    expect(resolved.version).toBe("9.15.0");
  });

  it("prettier provisions via npx with pinned version", async () => {
    const resolved = await provisionTool(
      makeTask({
        id: "prettier-fmt",
        toolId: "prettier",
        executable: "prettier",
        args: ["--write", "."],
        requiredPackage: "prettier",
      }),
      makeContext({ name: "plain", version: "0.0.0", private: true }),
    );

    expect(resolved.source).toBe("npx");
    expect(resolved.args).toEqual(["--yes", "prettier@3.4.1", "--write", "."]);
    expect(resolved.version).toBe("3.4.1");
  });

  it("oxlint and oxfmt provision via npx with pinned versions", async () => {
    const oxlintResolved = await provisionTool(
      makeTask({
        id: "oxlint-lint",
        toolId: "oxlint",
        executable: "oxlint",
        args: ["--fix", "."],
        requiredPackage: "oxlint",
      }),
      makeContext({ name: "plain", version: "0.0.0", private: true }),
    );
    expect(oxlintResolved.args).toEqual(["--yes", "oxlint@0.12.0", "--fix", "."]);

    const oxfmtResolved = await provisionTool(
      makeTask({
        id: "oxfmt-fmt",
        toolId: "oxfmt",
        executable: "oxfmt",
        args: ["--write", "."],
        requiredPackage: "oxfmt",
      }),
      makeContext({ name: "plain", version: "0.0.0", private: true }),
    );
    expect(oxfmtResolved.args).toEqual(["--yes", "oxfmt@0.7.0", "--write", "."]);
  });
});

describe("JS provisioning: provider orchestration independence", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "js-provisioning-provider-"));
    process.chdir(tempDir);
    // No tool on PATH: npm-scripts resolves specially; unknown tool fails provisioning.
    vi.spyOn(io, "which").mockResolvedValue("");
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("executes only the successfully provisioned task and reports the provisioning failure", async () => {
    // Imported inside the test to keep the module-level vi.mock setup simple.
    const { JavaScriptLanguageProvider } = await import("@/autofix/providers/javascript");
    type ExecutionEngineType = {
      executeTasks: (tasks: ExecutionTask[]) => Promise<Array<{ error?: Error }>>;
      getSignal: () => undefined;
    };

    const unknownTask = makeTask({
      id: "unknown-tool",
      toolId: "some-unknown-tool",
      toolName: "Some Unknown Tool",
      executable: "some-unknown-tool",
      requiredPackage: "some-unknown-tool",
    });
    const npmScriptsTask = makeTask({
      id: "npm-scripts-lint",
      toolId: "npm-scripts",
      executable: "npm",
      args: ["run", "lint"],
      resolution: "passthrough",
    });

    const executedTasks: ExecutionTask[][] = [];
    const engine = {
      executeTasks: vi.fn<(tasks: ExecutionTask[]) => Promise<Array<{ error?: Error }>>>(
        async (tasks: ExecutionTask[]) => {
          executedTasks.push(tasks);
          return tasks.map((t) => ({ task: t, exitCode: 0, error: undefined }));
        },
      ),
      getSignal: () => undefined,
    } as unknown as ExecutionEngineType;

    const provider = new JavaScriptLanguageProvider();
    const ctx = makeContext({ devDependencies: { "some-tool": "^1.0.0" } });

    const errors = await provider.run(ctx, [unknownTask, npmScriptsTask], engine as never);

    // The engine should have been called exactly once, with only the resolvable task.
    expect(engine.executeTasks).toHaveBeenCalledTimes(1);
    expect(executedTasks).toHaveLength(1);
    expect(executedTasks[0]).toHaveLength(1);
    expect(executedTasks[0][0].toolId).toBe("npm-scripts");

    // The provisioning failure for the unknown tool must be surfaced.
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(errors.some((e) => e.message.includes("some-unknown-tool"))).toBe(true);
  });

  it("returns provisioning errors only when no task could be provisioned", async () => {
    const { JavaScriptLanguageProvider } = await import("@/autofix/providers/javascript");
    type ExecutionEngineType = {
      executeTasks: (tasks: ExecutionTask[]) => Promise<Array<{ error?: Error }>>;
      getSignal: () => undefined;
    };

    const unknownTask1 = makeTask({
      id: "unknown-1",
      toolId: "unknown-tool-1",
      executable: "unknown-tool-1",
      requiredPackage: "unknown-tool-1",
    });
    const unknownTask2 = makeTask({
      id: "unknown-2",
      toolId: "unknown-tool-2",
      executable: "unknown-tool-2",
      requiredPackage: "unknown-tool-2",
    });

    const engine = {
      executeTasks: vi.fn<(tasks: ExecutionTask[]) => Promise<Array<{ error?: Error }>>>(
        async (tasks: ExecutionTask[]) => {
          return tasks.map((t) => ({ task: t, exitCode: 0, error: undefined }));
        },
      ),
      getSignal: () => undefined,
    } as unknown as ExecutionEngineType;

    const provider = new JavaScriptLanguageProvider();
    const ctx = makeContext({ devDependencies: { "some-tool": "^1.0.0" } });

    const errors = await provider.run(ctx, [unknownTask1, unknownTask2], engine as never);

    // No task could be provisioned, so executeTasks must NOT be called.
    expect(engine.executeTasks).not.toHaveBeenCalled();
    expect(errors.length).toBeGreaterThanOrEqual(2);
  });
});
