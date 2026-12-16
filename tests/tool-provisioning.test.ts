import * as io from "@actions/io";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ExecutionTask, ProjectContext } from "@/autofix/types";
import type { JsPackageManifest } from "@/javascript-env";

import {
  getPackageName,
  getPinnedVersion,
  provisionTool,
  requiresProjectDependencies,
} from "@/autofix/tool-provisioning";

vi.mock("@actions/core");
vi.mock("@actions/io");

let tempDir: string;

function makeTask(overrides: Partial<ExecutionTask> = {}): ExecutionTask {
  return {
    id: "vite-plus-fmt",
    toolId: "vite-plus",
    toolName: "Vite+",
    capability: "format",
    executable: "vp",
    args: ["fmt"],
    cwd: tempDir,
    requiredPackage: "vite-plus",
    ...overrides,
  };
}

function makeContext(packageJson: JsPackageManifest | undefined): ProjectContext {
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
      hasWorkspace: false,
      capabilities: {
        dependency: { enabled: true, reason: "test" },
        format: { enabled: true, reason: "test" },
        lint: { enabled: true, reason: "test" },
      },
    },
  };
}

describe("Vite+ tool provisioning", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tool-provisioning-test-"));
    process.chdir(tempDir);
    vi.spyOn(io, "which").mockImplementation(async (bin: string) =>
      bin === "npm" || bin === "pnpm" || bin === "bun" ? `/usr/bin/${bin}` : "",
    );
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("pins vite-plus and maps it to its package name", () => {
    expect(getPinnedVersion("vite-plus")).toBe("1.8.0");
    expect(getPackageName("vite-plus")).toBe("vite-plus");
  });

  it("uses the project dependency when vite-plus is declared but not installed", async () => {
    const resolved = await provisionTool(
      tempDir,
      makeTask(),
      makeContext({ devDependencies: { "vite-plus": "^1.8.0" } }),
    );

    expect(resolved.source).toBe("project-dependency");
    expect(resolved.executable).toBe("vp");
    expect(resolved.requiresProjectInstall).toBe(true);
  });

  it("recognizes scoped @voidzero-dev vite-plus declarations as project dependencies", async () => {
    const resolved = await provisionTool(
      tempDir,
      makeTask(),
      makeContext({ devDependencies: { "@voidzero-dev/vite-plus-core": "8.3.8001" } }),
    );

    expect(resolved.source).toBe("project-dependency");
    expect(resolved.requiresProjectInstall).toBe(true);
  });

  it("provisions via pinned npx --package when vite-plus is neither declared nor on PATH", async () => {
    const resolved = await provisionTool(
      tempDir,
      makeTask(),
      makeContext({ name: "plain", version: "0.0.0", private: true }),
    );

    expect(resolved.source).toBe("npx");
    expect(resolved.executable).toBe("npx");
    expect(resolved.args).toEqual(["--yes", "--package", "vite-plus@1.8.0", "vp", "fmt"]);
    expect(resolved.version).toBe("1.8.0");
    expect(resolved.requiresProjectInstall).toBe(false);
  });

  it("uses the project binary from node_modules/.bin when installed locally", async () => {
    const binDir = path.join(tempDir, "node_modules", ".bin");
    fs.mkdirSync(binDir, { recursive: true });
    const vpBin = path.join(binDir, process.platform === "win32" ? "vp.cmd" : "vp");
    fs.writeFileSync(vpBin, "");
    if (process.platform !== "win32") {
      fs.chmodSync(vpBin, 0o755);
    }

    const resolved = await provisionTool(
      tempDir,
      makeTask(),
      makeContext({ devDependencies: { "vite-plus": "^1.8.0" } }),
    );

    expect(resolved.source).toBe("project-binary");
    expect(resolved.executable).toBe(vpBin);
    expect(resolved.requiresProjectInstall).toBe(false);
  });

  it("uses the PATH binary when vp is available and nothing is declared", async () => {
    vi.spyOn(io, "which").mockImplementation(async (bin: string) =>
      bin === "vp" ? "/usr/local/bin/vp" : `/usr/bin/${bin}`,
    );

    const resolved = await provisionTool(
      tempDir,
      makeTask(),
      makeContext({ name: "plain", version: "0.0.0", private: true }),
    );

    expect(resolved.source).toBe("path");
    expect(resolved.executable).toBe("/usr/local/bin/vp");
    expect(resolved.requiresProjectInstall).toBe(false);
  });

  it("requires project dependencies only for the declared project-dependency source", () => {
    const task = makeTask();
    const declared = makeContext({ devDependencies: { "vite-plus": "^1.8.0" } });
    const scopedDeclared = makeContext({
      devDependencies: { "@voidzero-dev/vite-plus-core": "8.3.8001" },
    });
    const undeclared = makeContext({ name: "plain" });

    expect(requiresProjectDependencies("vite-plus", task, declared, "project-dependency")).toBe(
      true,
    );
    expect(
      requiresProjectDependencies("vite-plus", task, scopedDeclared, "project-dependency"),
    ).toBe(true);
    expect(requiresProjectDependencies("vite-plus", task, undeclared, "project-dependency")).toBe(
      false,
    );
    expect(requiresProjectDependencies("vite-plus", task, declared, "npx")).toBe(false);
    expect(requiresProjectDependencies("vite-plus", task, declared, "path")).toBe(false);
    expect(requiresProjectDependencies("vite-plus", task, declared, "project-binary")).toBe(false);
  });
});
