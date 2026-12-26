/**
 * Integration tests for member-scoped binary provisioning in folded npm workspaces.
 *
 * Covers the failure where a member task running in a member directory but resolving
 * binaries from the folded workspace root could pick up the root's copy of a tool
 * (e.g. ESLint 9 from the root) instead of the member's own copy (ESLint 8 in
 * packages/a, ESLint 9 in packages/b). Also covers binaries that only exist in a
 * member: provisioning must not require a root install in that case.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import type {
  ExecutionTask,
  JavaScriptProjectContext,
  PlannedExecution,
  ProjectContext,
} from "@/autofix/types";

import { ExecutionEngine } from "@/autofix/engine";
import { planExecution } from "@/autofix/planner/index";
import { defaultRegistry } from "@/autofix/registry";
import { provisionTool } from "@/autofix/tool-provisioning";

let originalCwd: string;
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `js-member-provision-${process.pid}-`));
  tempDirs.push(dir);
  return dir;
}

function writeTree(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

/**
 * Writes a fake tool binary. On POSIX a shebang script; on Windows a .cmd shim.
 * Returns the executable filename that `node_modules/.bin/<name>` resolution picks.
 */
function writeFakeTool(binDir: string, name: string, marker: string): string {
  fs.mkdirSync(binDir, { recursive: true });
  if (process.platform === "win32") {
    const file = `${name}.cmd`;
    fs.writeFileSync(path.join(binDir, file), `@echo off\necho ${marker}\r\n`, "utf8");
    return file;
  }
  const file = name;
  fs.writeFileSync(
    path.join(binDir, file),
    `#!/usr/bin/env node\nprocess.stdout.write('${marker}\\n');\n`,
    "utf8",
  );
  fs.chmodSync(path.join(binDir, file), 0o755);
  return file;
}

const binName = (name: string): string => (process.platform === "win32" ? `${name}.cmd` : name);

const binPath = (dir: string, name: string): string =>
  path.join(dir, "node_modules", ".bin", binName(name));

/** Minimal ESLint/Prettier configs so the planner selects the declared tools per member. */
function writeMemberConfigs(dir: string): void {
  writeTree(dir, {
    "packages/a/.prettierrc": "{}\n",
    "packages/a/eslint.config.js": "export default [];\n",
    "packages/b/.prettierrc": "{}\n",
    "packages/b/eslint.config.js": "export default [];\n",
  });
}

async function planFromDir(dir: string): Promise<PlannedExecution> {
  return planExecution(defaultRegistry, { cwd: dir });
}

function makeContext(dir: string): ProjectContext {
  const memberDirs = [path.join(dir, "packages", "a"), path.join(dir, "packages", "b")];
  const javascript: JavaScriptProjectContext = {
    hasSource: true,
    hasManifest: true,
    hasWorkspace: true,
    memberDirs,
    capabilities: {
      dependency: { enabled: true, reason: "test" },
      format: { enabled: true, reason: "test" },
      lint: { enabled: true, reason: "test" },
    },
    env: {
      hasPackageJson: true,
      hasBunVersionFile: false,
      hasNodeVersionFile: false,
      hasPnpmLock: false,
      hasPackageLock: true,
      hasBunLock: false,
    },
  };
  return { cwd: dir, javascript };
}

beforeAll(() => {
  originalCwd = process.cwd();
});

afterAll(() => {
  process.chdir(originalCwd);
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Member-scoped binary provisioning", () => {
  it("resolves a member's own ESLint binary instead of the workspace root copy", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
      "src/index.ts": "export const root = 1;\n",
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
        devDependencies: { eslint: "^8.0.0" },
      }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        devDependencies: { eslint: "^9.0.0" },
      }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });
    writeMemberConfigs(dir);
    writeFakeTool(path.join(dir, "node_modules", ".bin"), "eslint", "root-9");
    writeFakeTool(path.join(dir, "packages", "a", "node_modules", ".bin"), "eslint", "a-8");
    writeFakeTool(path.join(dir, "packages", "b", "node_modules", ".bin"), "eslint", "b-9");

    const plan = await planFromDir(dir);
    const lintTasks = plan.tasks.filter((task) => task.toolId === "eslint");
    expect(lintTasks).toHaveLength(2);

    for (const task of lintTasks) {
      const resolved = await provisionTool(task, makeContext(dir));

      expect(resolved.executable).toBe(binPath(task.cwd, "eslint"));
      expect(resolved.source).toBe("project-binary");
      expect(resolved.requiresProjectInstall).toBe(false);
    }
  });

  it("does not require a root install when the binary only exists in the member", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
      "src/index.ts": "export const root = 1;\n",
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
        devDependencies: { eslint: "^9.0.0" },
      }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        devDependencies: { eslint: "^9.0.0" },
      }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });
    writeMemberConfigs(dir);
    writeFakeTool(path.join(dir, "packages", "a", "node_modules", ".bin"), "eslint", "a-9");

    const plan = await planFromDir(dir);
    const task = plan.tasks.find(
      (t) => t.toolId === "eslint" && t.cwd === path.join(dir, "packages", "a"),
    );
    expect(task).toBeDefined();

    const resolved = await provisionTool(task!, makeContext(dir));

    // The member binary is used and no root install is requested.
    expect(resolved.executable).toBe(binPath(task!.cwd, "eslint"));
    expect(resolved.requiresProjectInstall).toBe(false);
  });

  it("does not use a root binary when the member declares a conflicting version", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { eslint: "^9.0.0" },
      }),
      "src/index.ts": "export const root = 1;\n",
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
        devDependencies: { eslint: "^8.0.0" },
      }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        devDependencies: { eslint: "^9.0.0" },
      }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });
    writeMemberConfigs(dir);
    // Root provides ESLint 9 only; member a declares ESLint 8 but has no local binary.
    writeFakeTool(path.join(dir, "node_modules", ".bin"), "eslint", "root-9");

    const plan = await planFromDir(dir);
    const task = plan.tasks.find(
      (t) => t.toolId === "eslint" && t.cwd === path.join(dir, "packages", "a"),
    );
    expect(task).toBeDefined();

    const resolved = await provisionTool(task!, makeContext(dir));

    // Must install the member's ESLint 8 rather than run the root's ESLint 9.
    expect(resolved.source).toBe("project-dependency");
    expect(resolved.requiresProjectInstall).toBe(true);
    expect(resolved.executable).toBe("eslint");
    expect(resolved.executable).not.toBe(binPath(dir, "eslint"));
  });

  it("uses the root binary when the member range overlaps it", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { eslint: "^9.0.0" },
      }),
      "src/index.ts": "export const root = 1;\n",
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
        devDependencies: { eslint: ">=8.0.0 <10.0.0" },
      }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        devDependencies: { eslint: "^9.0.0" },
      }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });
    writeMemberConfigs(dir);
    writeFakeTool(path.join(dir, "node_modules", ".bin"), "eslint", "root-9");
    fs.mkdirSync(path.join(dir, "node_modules", "eslint"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "node_modules", "eslint", "package.json"),
      JSON.stringify({ name: "eslint", version: "9.0.0" }),
      "utf8",
    );

    const plan = await planFromDir(dir);
    const task = plan.tasks.find(
      (t) => t.toolId === "eslint" && t.cwd === path.join(dir, "packages", "a"),
    );
    expect(task).toBeDefined();

    const resolved = await provisionTool(task!, makeContext(dir));

    // The ranges overlap and the root's installed 9.0.0 satisfies ^9.0.0, so the root binary is used.
    expect(resolved.executable).toBe(binPath(dir, "eslint"));
    expect(resolved.source).toBe("project-binary");
    expect(resolved.requiresProjectInstall).toBe(false);
  });

  it("rejects the root binary for non-overlapping 0.x ranges", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { eslint: "^0.4.0" },
      }),
      "src/index.ts": "export const root = 1;\n",
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
        devDependencies: { eslint: "^0.3.0" },
      }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        devDependencies: { eslint: "^0.4.0" },
      }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });
    writeMemberConfigs(dir);
    writeFakeTool(path.join(dir, "node_modules", ".bin"), "eslint", "root-0.4");

    const plan = await planFromDir(dir);
    const task = plan.tasks.find(
      (t) => t.toolId === "eslint" && t.cwd === path.join(dir, "packages", "a"),
    );
    expect(task).toBeDefined();

    const resolved = await provisionTool(task!, makeContext(dir));

    // ^0.3.0 and ^0.4.0 do not intersect; install the member's version instead of
    // silently using the root's 0.4 binary.
    expect(resolved.source).toBe("project-dependency");
    expect(resolved.requiresProjectInstall).toBe(true);
    expect(resolved.executable).toBe("eslint");
    expect(resolved.executable).not.toBe(binPath(dir, "eslint"));
  });

  it("requires an install when the root's installed version does not satisfy the member range", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { prettier: ">=8.0.0 <10.0.0" },
      }),
      "src/index.ts": "export const root = 1;\n",
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
        devDependencies: { prettier: "^9.0.0" },
      }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        devDependencies: { prettier: "^9.0.0" },
      }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });
    writeMemberConfigs(dir);
    // Root's ranges overlap ^9.0.0, but the actually installed binary is 8.5.0.
    writeFakeTool(path.join(dir, "node_modules", ".bin"), "prettier", "root-8.5");
    fs.mkdirSync(path.join(dir, "node_modules", "prettier"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "node_modules", "prettier", "package.json"),
      JSON.stringify({ name: "prettier", version: "8.5.0" }),
      "utf8",
    );

    const plan = await planFromDir(dir);
    const task = plan.tasks.find(
      (t) => t.toolId === "prettier" && t.cwd === path.join(dir, "packages", "a"),
    );
    expect(task).toBeDefined();

    const resolved = await provisionTool(task!, makeContext(dir));

    // The root's installed 8.5.0 does not satisfy ^9.0.0, so the member must install.
    expect(resolved.source).toBe("project-dependency");
    expect(resolved.requiresProjectInstall).toBe(true);
    expect(resolved.executable).toBe("prettier");
  });

  it("engine never returns a conflicting root binary", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { eslint: "^9.0.0" },
      }),
      "src/index.ts": "export const root = 1;\n",
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
        devDependencies: { eslint: "^8.0.0" },
      }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        devDependencies: { eslint: "^9.0.0" },
      }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });
    writeMemberConfigs(dir);
    writeFakeTool(path.join(dir, "node_modules", ".bin"), "eslint", "root-9");
    fs.mkdirSync(path.join(dir, "node_modules", "eslint"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "node_modules", "eslint", "package.json"),
      JSON.stringify({ name: "eslint", version: "9.0.0" }),
      "utf8",
    );

    const plan = await planFromDir(dir);
    const task = plan.tasks.find(
      (t) => t.toolId === "eslint" && t.cwd === path.join(dir, "packages", "a"),
    );
    expect(task).toBeDefined();

    const engine = new ExecutionEngine();
    const rootBin = binPath(dir, "eslint");
    let resolved: string | undefined;
    try {
      resolved = await engine.resolveTaskExecutable(task!);
    } catch {
      resolved = undefined;
    }
    expect(resolved).not.toBe(rootBin);
  });

  it("does not treat another member's declaration as this member's declaration", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
      "src/index.ts": "export const root = 1;\n",
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
      }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        devDependencies: { eslint: "^9.0.0" },
      }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });
    writeMemberConfigs(dir);

    const memberTask = {
      id: "eslint-lint-fix",
      toolId: "eslint",
      toolName: "ESLint",
      capability: "lint",
      executable: "eslint",
      args: ["--fix", "."],
      cwd: path.join(dir, "packages", "a"),
      provisioningCwd: dir,
      resolution: "project-binary",
    } satisfies ExecutionTask;
    const resolved = await provisionTool(memberTask, makeContext(dir));

    // Member B declares eslint, but member A does not; provisioning must fall
    // back to pinned npx rather than classifying A as project-dependency.
    expect(resolved.source).toBe("npx");
    expect(resolved.executable).toBe("npx");
    expect(resolved.requiresProjectInstall).toBe(false);
  });

  it("rejects root binary present only as a transitive dependency", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
      "src/index.ts": "export const root = 1;\n",
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
      }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        devDependencies: { eslint: "^9.0.0" },
      }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });
    writeMemberConfigs(dir);
    // Root provides eslint transitively but declares neither eslint nor any
    // dependency that would hoist it intentionally.
    writeFakeTool(path.join(dir, "node_modules", ".bin"), "eslint", "root-transitive");
    fs.mkdirSync(path.join(dir, "node_modules", "eslint"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "node_modules", "eslint", "package.json"),
      JSON.stringify({ name: "eslint", version: "9.0.0" }),
      "utf8",
    );

    const memberTask = {
      id: "eslint-lint-fix",
      toolId: "eslint",
      toolName: "ESLint",
      capability: "lint",
      executable: "eslint",
      args: ["--fix", "."],
      cwd: path.join(dir, "packages", "a"),
      provisioningCwd: dir,
      resolution: "project-binary",
    } satisfies ExecutionTask;
    const resolved = await provisionTool(memberTask, makeContext(dir));

    // Neither root nor member declares eslint, so provision via pinned npx
    // instead of silently using the root's transitive binary.
    expect(resolved.source).toBe("npx");
    expect(resolved.executable).toBe("npx");
    expect(resolved.executable).not.toBe(binPath(dir, "eslint"));
  });

  it("engine resolves the member binary at execution time even when the root has a copy", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
      "src/index.ts": "export const root = 1;\n",
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
        devDependencies: { eslint: "^8.0.0" },
      }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        devDependencies: { eslint: "^9.0.0" },
      }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });
    writeMemberConfigs(dir);
    writeFakeTool(path.join(dir, "node_modules", ".bin"), "eslint", "root-9");
    writeFakeTool(path.join(dir, "packages", "a", "node_modules", ".bin"), "eslint", "a-8");

    const plan = await planFromDir(dir);
    const task = plan.tasks.find(
      (t) => t.toolId === "eslint" && t.cwd === path.join(dir, "packages", "a"),
    );
    expect(task).toBeDefined();

    const engine = new ExecutionEngine();
    const resolved = await engine.resolveTaskExecutable(task!);
    expect(resolved).toBe(binPath(task!.cwd, "eslint"));
  });
});
