/**
 * Focused regression tests for Python source discovery and planner integration.
 *
 * Exercises the REAL filesystem discovery path (`planExecution` with a bare `{ cwd }`
 * context, which internally calls `buildProjectContexts`):
 *
 * - A directory containing ONLY `.pyi` files is discovered as a Python source project
 *   (`hasSource === true`) and the planner emits Ruff lint/format tasks.
 * - A directory with a `pyproject.toml` that has no `[project]`/`[build-system]` and no
 *   source is NOT treated as an installable project and produces no Ruff tasks.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { planExecution } from "@/autofix/planner/index";
import { defaultRegistry } from "@/autofix/registry";

let originalCwd: string;
let tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `py-discovery-${process.pid}-`));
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

interface Planned {
  tasks: Array<{
    id: string;
    toolId: string;
    capability: string;
    executable: string;
    args: string[];
    cwd: string;
  }>;
  selectedTools: Array<{ id: string }>;
  skippedTools: Array<{ id: string; reason: string }>;
}

function planFromDir(dir: string): Promise<Planned> {
  // A bare { cwd } context causes the planner to discover/inspect the filesystem.
  return planExecution(defaultRegistry, { cwd: dir }) as unknown as Promise<Planned>;
}

describe("Python .pyi source discovery", () => {
  beforeAll(() => {
    originalCwd = process.cwd();
  });

  afterAll(() => {
    process.chdir(originalCwd);
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
    tempDirs = [];
  });

  it("discovers a directory with only .pyi files as Python source and plans Ruff tasks", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "types.d.tsi": "",
      "stubs/only-pyi.pyi": "export declare function x(): void;\n",
      // No .py files, no pyproject.toml, no requirements.txt.
    });

    const plan = await planFromDir(dir);
    const ruffTasks = plan.tasks.filter((t) => t.toolId === "ruff");
    expect(ruffTasks.length).toBeGreaterThan(0);
    // Expect both lint and format tasks (or at least one of each capability).
    const capabilities = ruffTasks.map((t) => t.capability);
    expect(capabilities).toContain("lint");
    expect(capabilities).toContain("format");
  });

  it("does not treat a pyproject.toml without [project]/[build-system] as an installable project", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "pyproject.toml": '[tool.something]\nfoo = "bar"\n',
      // No .py/.pyi source, no [project] table, no [build-system] table.
    });

    const plan = await planFromDir(dir);
    const ruffTasks = plan.tasks.filter((t) => t.toolId === "ruff");
    expect(ruffTasks).toEqual([]);
  });

  it("requires at least one .pyi or .py for source detection", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "pyproject.toml": '[project]\nname = "demo"\nversion = "0.1.0"\n',
      // Manifest exists but no Python source files.
    });

    const plan = await planFromDir(dir);
    // Project is installable (hasProject true via pyproject [project]) but has no source,
    // so the planner should not emit Ruff tasks (Ruff runs on source only).
    const ruffTasks = plan.tasks.filter((t) => t.toolId === "ruff");
    expect(ruffTasks).toEqual([]);
  });
});
