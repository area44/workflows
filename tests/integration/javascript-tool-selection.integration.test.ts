/**
 * Integration tests for JavaScript tool selection and Vite+ fallback behavior.
 *
 * These tests plan real projects through the default registry with the real
 * filesystem/discovery path (`planExecution` on a `{ cwd }` context), then assert
 * the resulting tasks: one tool per capability, the expected tool, and the correct
 * working directory (workspace root vs. members).
 *
 * Scenarios covered:
 *  - npm/yarn workspace folding with member-only source
 *  - Vite+ declared only in the workspace root
 *  - Prettier-only projects (format by Prettier, lint by Vite+)
 *  - ESLint-only projects (lint by ESLint, format by Vite+)
 *  - No configured tools (Vite+ default fallback via npx)
 *  - Tools declared only in workspace members (per-member tasks, root binary resolution)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { planExecution } from "@/autofix/planner/index";
import { defaultRegistry } from "@/autofix/registry";

interface PlannedTask {
  id: string;
  toolId: string;
  capability: string;
  executable: string;
  args: string[];
  cwd: string;
  provisioningCwd?: string;
}

interface Planned {
  tasks: PlannedTask[];
  selectedTools: Array<{ id: string; name: string }>;
  skippedTools: Array<{ id: string; name: string; reason: string }>;
}

let originalCwd: string;
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `js-tool-selection-${process.pid}-`));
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

async function planFromDir(dir: string): Promise<Planned> {
  return (await planExecution(defaultRegistry, { cwd: dir })) as unknown as Planned;
}

function capabilities(plan: Planned, toolId: string): string[] {
  return plan.tasks.filter((task) => task.toolId === toolId).map((task) => task.capability);
}

function toolIsVitePlus(task: PlannedTask): boolean {
  return task.toolId === "vite-plus";
}

function expectOneTaskPerCapability(plan: Planned, toolId: string): void {
  const counts = new Map<string, number>();
  for (const task of plan.tasks.filter((entry) => entry.toolId === toolId)) {
    counts.set(task.capability, (counts.get(task.capability) ?? 0) + 1);
  }
  for (const [capability, count] of counts) {
    expect(count, `expected exactly one ${capability} task from ${toolId}`).toBe(1);
  }
}

describe("JavaScript tool selection and Vite+ fallback", () => {
  beforeAll(() => {
    originalCwd = process.cwd();
  });

  afterAll(() => {
    process.chdir(originalCwd);
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("folds npm workspace members into a single root plan", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { prettier: "^3.0.0" },
      }),
      ".prettierrc": "{}",
      "packages/a/package.json": JSON.stringify({ name: "a", private: true }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({ name: "b", private: true }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });

    const plan = await planFromDir(dir);
    // Root-level Prettier covers format at the root scope only; members are independent scopes
    // and receive the Vite+ fallback for capabilities they lack.
    expect(plan.tasks).toHaveLength(5);
    expect(plan.tasks.some((t) => t.id === "prettier-format" && t.cwd === dir)).toBe(true);
    for (const memberDir of [path.join(dir, "packages", "a"), path.join(dir, "packages", "b")]) {
      expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === memberDir)).toBe(true);
      expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === memberDir)).toBe(
        true,
      );
    }
    expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === dir)).toBe(false);
    expect(plan.selectedTools.map((t) => t.id).sort()).toEqual(["prettier", "vite-plus"]);
  });

  it("plans a root without source from member source at the folded root", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { prettier: "^3.0.0" },
      }),
      ".prettierrc": "{}",
      "packages/a/package.json": JSON.stringify({ name: "a", private: true }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({ name: "b", private: true }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });
    // Root intentionally has no source files.

    const plan = await planFromDir(dir);
    // Root-level Prettier covers format at the root scope only; members are independent scopes
    // and receive the Vite+ fallback for capabilities they lack.
    expect(plan.tasks).toHaveLength(5);
    expect(plan.tasks.some((t) => t.id === "prettier-format" && t.cwd === dir)).toBe(true);
    for (const memberDir of [path.join(dir, "packages", "a"), path.join(dir, "packages", "b")]) {
      expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === memberDir)).toBe(true);
      expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === memberDir)).toBe(
        true,
      );
    }
    expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === dir)).toBe(false);
    expect(plan.tasks.every((t) => t.capability === "format" || t.capability === "lint")).toBe(
      true,
    );
  });

  it("uses a Vite+ declaration in the workspace root instead of npx per member", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { "vite-plus": "^1.0.0" },
      }),
      "packages/a/package.json": JSON.stringify({ name: "a", private: true }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({ name: "b", private: true }),
      "packages/b/src/index.ts": "export const b = 2;\n",
    });

    const plan = await planFromDir(dir);
    expect(plan.tasks.length).toBe(2);
    expect(plan.tasks.every((task) => task.cwd === dir)).toBe(true);
    expect(plan.tasks.map((task) => task.toolId)).toEqual(["vite-plus", "vite-plus"]);
    expect(plan.tasks.map((task) => task.capability).sort()).toEqual(["format", "lint"]);
    expect(plan.tasks.every((task) => task.executable === "vp")).toBe(true);
    expect(plan.selectedTools.some((tool) => tool.id === "vite-plus")).toBe(true);
  });

  it("uses Prettier for format and Vite+ for the remaining lint capability", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "single",
        devDependencies: { prettier: "^3.0.0" },
      }),
      ".prettierrc": "{}",
      "src/index.ts": "export const value = 1;\n",
    });

    const plan = await planFromDir(dir);
    expect(capabilities(plan, "prettier")).toEqual(["format"]);
    expect(capabilities(plan, "vite-plus")).toEqual(["lint"]);
    expect(plan.tasks.some((task) => task.toolId === "biome")).toBe(false);
    expect(plan.tasks.some((task) => task.toolId === "oxfmt")).toBe(false);
    expectOneTaskPerCapability(plan, "prettier");
    expectOneTaskPerCapability(plan, "vite-plus");
  });

  it("uses ESLint for lint and Vite+ for the remaining format capability", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "single",
        devDependencies: { eslint: "^9.0.0" },
      }),
      "eslint.config.js": "export default [];\n",
      "src/index.ts": "export const value = 1;\n",
    });

    const plan = await planFromDir(dir);
    expect(capabilities(plan, "eslint")).toEqual(["lint"]);
    expect(capabilities(plan, "vite-plus")).toEqual(["format"]);
    expect(plan.tasks.some((task) => task.toolId === "biome")).toBe(false);
    expect(plan.tasks.some((task) => task.toolId === "prettier")).toBe(false);
    expectOneTaskPerCapability(plan, "eslint");
    expectOneTaskPerCapability(plan, "vite-plus");
  });

  it("uses Biome for both capabilities when it is the only configured tool", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "biome-only",
        devDependencies: { "@biomejs/biome": "^2.0.0" },
      }),
      "biome.json": JSON.stringify({
        formatter: { enabled: true },
        linter: { enabled: true },
      }),
      "src/index.ts": "export const value = 1;\n",
    });

    const plan = await planFromDir(dir);
    expect(plan.tasks.some((task) => task.id === "biome-format-fix")).toBe(true);
    expect(plan.tasks.some((task) => task.id === "biome-lint-fix")).toBe(true);
    expect(plan.tasks.some((task) => toolIsVitePlus(task))).toBe(false);
    expect(plan.tasks.filter((task) => task.capability === "format")).toHaveLength(1);
    expect(plan.tasks.filter((task) => task.capability === "lint")).toHaveLength(1);
    expect(plan.selectedTools.map((tool) => tool.id)).toEqual(["biome"]);
  });

  it("uses Prettier and ESLint for their respective capabilities without Vite+", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "prettier-eslint",
        devDependencies: { prettier: "^3.0.0", eslint: "^9.0.0" },
      }),
      ".prettierrc": "{}",
      "eslint.config.js": "export default [];\n",
      "src/index.ts": "export const value = 1;\n",
    });

    const plan = await planFromDir(dir);
    expect(plan.tasks.some((task) => task.id === "prettier-format")).toBe(true);
    expect(plan.tasks.some((task) => task.id === "eslint-lint-fix")).toBe(true);
    expect(plan.tasks.some((task) => toolIsVitePlus(task))).toBe(false);
    expect(plan.tasks.filter((task) => task.capability === "format")).toHaveLength(1);
    expect(plan.tasks.filter((task) => task.capability === "lint")).toHaveLength(1);
    expect(plan.selectedTools.map((tool) => tool.id).sort()).toEqual(["eslint", "prettier"]);
  });

  it("does not let an ineligible configured tool disable the other capability", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "partial-tools",
        devDependencies: { prettier: "^3.0.0" },
      }),
      ".prettierrc": "{}",
      // ESLint is configured but neither installed nor declared: ineligible, but must not
      // block Prettier from covering format or Vite+ from covering lint.
      "eslint.config.js": "export default [];\n",
      "src/index.ts": "export const value = 1;\n",
    });

    const plan = await planFromDir(dir);
    expect(plan.tasks.some((task) => task.id === "prettier-format")).toBe(true);
    expect(plan.tasks.some((task) => task.id === "vite-plus-lint-fix")).toBe(true);
    expect(plan.tasks.filter((task) => task.capability === "format")).toHaveLength(1);
    expect(plan.tasks.filter((task) => task.capability === "lint")).toHaveLength(1);
  });

  it("uses tools declared in individual workspace members", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
        devDependencies: { prettier: "^3.0.0", eslint: "^9.0.0" },
      }),
      "packages/a/.prettierrc": "{}",
      "packages/a/eslint.config.js": "export default [];\n",
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        devDependencies: { prettier: "^3.0.0", eslint: "^9.0.0" },
      }),
      "packages/b/.prettierrc": "{}",
      "packages/b/eslint.config.js": "export default [];\n",
      "packages/b/src/index.ts": "export const b = 2;\n",
    });

    const plan = await planFromDir(dir);
    const memberDirs = [path.join(dir, "packages", "a"), path.join(dir, "packages", "b")];
    expect(plan.tasks).toHaveLength(4);
    for (const taskId of ["prettier-format", "eslint-lint-fix"]) {
      const memberTasks = plan.tasks.filter((task) => task.id === taskId);
      expect(memberTasks).toHaveLength(2);
      expect(memberTasks.map((task) => task.cwd).sort()).toEqual([...memberDirs].sort());
      expect(memberTasks.every((task) => task.provisioningCwd === dir)).toBe(true);
    }
    expect(plan.tasks.some((task) => toolIsVitePlus(task))).toBe(false);
  });

  it("plans no Autofix tasks when the project has none", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "read-only",
        scripts: { lint: "eslint ." },
      }),
    });

    const plan = await planFromDir(dir);
    expect(plan.tasks).toEqual([]);
    expect(plan.selectedTools).toEqual([]);
  });

  it("falls back to Vite+ for both capabilities when no tool is configured", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({ name: "bare", devDependencies: {} }),
      "src/index.ts": "export const value = 1;\n",
    });

    const plan = await planFromDir(dir);
    expect(plan.tasks).toHaveLength(2);
    expect(plan.tasks.every((task) => task.toolId === "vite-plus")).toBe(true);
    expect(plan.tasks.every((task) => task.cwd === dir)).toBe(true);
    expect(plan.tasks.map((task) => task.capability).sort()).toEqual(["format", "lint"]);
    expect(plan.tasks.find((task) => task.id === "vite-plus-fmt")?.args).toEqual(["fmt"]);
    expect(plan.tasks.find((task) => task.id === "vite-plus-lint-fix")?.args).toEqual([
      "lint",
      "--fix",
    ]);
    expect(plan.selectedTools.some((tool) => tool.id === "vite-plus")).toBe(true);
  });

  it("scopes Biome to the configured formatter section", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "biome-format-only",
        devDependencies: { "@biomejs/biome": "^2.0.0", eslint: "^9.0.0" },
      }),
      "biome.json": JSON.stringify({
        formatter: { enabled: true },
        linter: { enabled: false },
        assist: { enabled: false },
      }),
      "eslint.config.js": "export default [];\n",
      "src/index.ts": "export const value = 1;\n",
    });

    const plan = await planFromDir(dir);
    expect(plan.tasks.some((task) => task.id === "biome-format-fix")).toBe(true);
    expect(plan.tasks.some((task) => task.id === "biome-lint-fix")).toBe(false);
    expect(plan.tasks.some((task) => task.id === "biome-assist-fix")).toBe(false);
    expect(plan.tasks.some((task) => task.toolId === "eslint" && task.capability === "lint")).toBe(
      true,
    );
    expect(plan.tasks.filter((task) => task.capability === "lint")).toHaveLength(1);
    expect(plan.tasks.filter((task) => task.capability === "format")).toHaveLength(1);
  });

  it("scopes Biome to the configured linter section", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "biome-lint-only",
        devDependencies: { "@biomejs/biome": "^2.0.0", prettier: "^3.0.0" },
      }),
      "biome.json": JSON.stringify({
        linter: { enabled: true },
        formatter: { enabled: false },
        assist: { enabled: false },
      }),
      ".prettierrc": "{}",
      "src/index.ts": "export const value = 1;\n",
    });

    const plan = await planFromDir(dir);
    expect(plan.tasks.some((task) => task.id === "biome-lint-fix")).toBe(true);
    expect(plan.tasks.some((task) => task.id === "biome-format-fix")).toBe(false);
    expect(plan.tasks.some((task) => task.id === "biome-assist-fix")).toBe(false);
    expect(
      plan.tasks.some((task) => task.toolId === "prettier" && task.capability === "format"),
    ).toBe(true);
    expect(plan.tasks.filter((task) => task.capability === "format")).toHaveLength(1);
    expect(plan.tasks.filter((task) => task.capability === "lint")).toHaveLength(1);
  });

  it("includes the Biome assist task only when assist is enabled", async () => {
    const dir = tempDir();
    writeTree(dir, {
      "package.json": JSON.stringify({
        name: "biome-assist",
        devDependencies: { "@biomejs/biome": "^2.0.0" },
      }),
      "biome.json": JSON.stringify({
        assist: { enabled: true },
        formatter: { enabled: false },
        linter: { enabled: false },
      }),
      "src/index.ts": "export const value = 1;\n",
    });

    const plan = await planFromDir(dir);
    expect(plan.tasks.some((task) => task.id === "biome-assist-fix")).toBe(true);
    expect(plan.tasks.some((task) => task.id === "biome-format-fix")).toBe(false);
    expect(plan.tasks.some((task) => task.id === "biome-lint-fix")).toBe(false);
    // The uncovered format/lint capabilities fall back to Vite+.
    expect(plan.tasks.filter((task) => task.capability === "format")).toHaveLength(1);
    expect(plan.tasks.filter((task) => task.capability === "lint")).toHaveLength(1);
    expect(plan.tasks.some((task) => task.toolId === "vite-plus")).toBe(true);
  });

  describe("workspace member capability coverage", () => {
    const memberRoot = (dir: string) => [
      path.join(dir, "packages", "a"),
      path.join(dir, "packages", "b"),
    ];

    it("prettier only in member A; member B gets fallback formatting", async () => {
      const dir = tempDir();
      const [a, b] = memberRoot(dir);
      writeTree(dir, {
        "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
        "packages/a/package.json": JSON.stringify({
          name: "a",
          private: true,
          devDependencies: { prettier: "^3.0.0" },
        }),
        "packages/a/.prettierrc": "{}",
        "packages/a/src/index.ts": "export const a = 1;\n",
        "packages/b/package.json": JSON.stringify({ name: "b", private: true }),
        "packages/b/src/index.ts": "export const b = 2;\n",
      });

      const plan = await planFromDir(dir);
      expect(plan.tasks.some((t) => t.id === "prettier-format" && t.cwd === a)).toBe(true);
      // Member B has no configured tool, so it receives the Vite+ fallback.
      expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === b)).toBe(true);
      // Member A is covered by Prettier, so it must not get a duplicate fallback.
      expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === a)).toBe(false);
      expect(plan.selectedTools.map((t) => t.id).sort()).toEqual(["prettier", "vite-plus"]);
    });

    it("eslint only in member A; member B gets fallback linting", async () => {
      const dir = tempDir();
      const [a, b] = memberRoot(dir);
      writeTree(dir, {
        "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
        "packages/a/package.json": JSON.stringify({
          name: "a",
          private: true,
          devDependencies: { eslint: "^9.0.0" },
        }),
        "packages/a/eslint.config.js": "export default [];\n",
        "packages/a/src/index.ts": "export const a = 1;\n",
        "packages/b/package.json": JSON.stringify({ name: "b", private: true }),
        "packages/b/src/index.ts": "export const b = 2;\n",
      });

      const plan = await planFromDir(dir);
      expect(plan.tasks.some((t) => t.id === "eslint-lint-fix" && t.cwd === a)).toBe(true);
      // Member B has no configured tool, so it receives the Vite+ fallback.
      expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === b)).toBe(true);
      // Member A is covered by ESLint, so it must not get a duplicate fallback.
      expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === a)).toBe(false);
      expect(plan.selectedTools.map((t) => t.id).sort()).toEqual(["eslint", "vite-plus"]);
    });

    it("both members have the same tool; no duplicate fallback", async () => {
      const dir = tempDir();
      const [a, b] = memberRoot(dir);
      const memberPkg = (name: string) =>
        JSON.stringify({
          name,
          private: true,
          devDependencies: { prettier: "^3.0.0", eslint: "^9.0.0" },
        });
      writeTree(dir, {
        "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
        "packages/a/package.json": memberPkg("a"),
        "packages/a/.prettierrc": "{}",
        "packages/a/eslint.config.js": "export default [];\n",
        "packages/a/src/index.ts": "export const a = 1;\n",
        "packages/b/package.json": memberPkg("b"),
        "packages/b/.prettierrc": "{}",
        "packages/b/eslint.config.js": "export default [];\n",
        "packages/b/src/index.ts": "export const b = 2;\n",
      });

      const plan = await planFromDir(dir);
      expect(plan.tasks).toHaveLength(4);
      for (const taskId of ["prettier-format", "eslint-lint-fix"]) {
        const memberTasks = plan.tasks.filter((t) => t.id === taskId);
        expect(memberTasks).toHaveLength(2);
        expect(memberTasks.map((t) => t.cwd).sort()).toEqual([a, b].sort());
      }
      expect(plan.tasks.some((t) => toolIsVitePlus(t))).toBe(false);
      expect(plan.selectedTools.map((t) => t.id).sort()).toEqual(["eslint", "prettier"]);
    });

    it("a root-level tool covers the entire workspace", async () => {
      const dir = tempDir();
      writeTree(dir, {
        "package.json": JSON.stringify({
          name: "root",
          private: true,
          workspaces: ["packages/*"],
          devDependencies: { prettier: "^3.0.0", eslint: "^9.0.0" },
        }),
        ".prettierrc": "{}",
        "eslint.config.js": "export default [];\n",
        "src/index.ts": "export const root = 1;\n",
        "packages/a/package.json": JSON.stringify({ name: "a", private: true }),
        "packages/a/src/index.ts": "export const a = 1;\n",
        "packages/b/package.json": JSON.stringify({ name: "b", private: true }),
        "packages/b/src/index.ts": "export const b = 2;\n",
      });

      const plan = await planFromDir(dir);
      // Root-level Prettier/ESLint cover root scope only; members are independent scopes and
      // receive the Vite+ fallback for capabilities they lack.
      expect(plan.tasks).toHaveLength(6);
      expect(plan.tasks.some((t) => t.id === "prettier-format" && t.cwd === dir)).toBe(true);
      expect(plan.tasks.some((t) => t.id === "eslint-lint-fix" && t.cwd === dir)).toBe(true);
      const memberDirs2 = [path.join(dir, "packages", "a"), path.join(dir, "packages", "b")];
      for (const memberDir of memberDirs2) {
        expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === memberDir)).toBe(true);
        expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === memberDir)).toBe(
          true,
        );
      }
      expect(plan.selectedTools.map((t) => t.id).sort()).toEqual([
        "eslint",
        "prettier",
        "vite-plus",
      ]);
    });

    it("a configured-but-ineligible member tool does not block fallback", async () => {
      const dir = tempDir();
      const [a, b] = memberRoot(dir);
      writeTree(dir, {
        "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
        // Member A declares Oxlint config but no dependency/executable: ineligible.
        "packages/a/package.json": JSON.stringify({ name: "a", private: true }),
        "packages/a/.oxlintrc.json": "{}",
        "packages/a/src/index.ts": "export const a = 1;\n",
        // Member B has Oxlint installed and configured.
        "packages/b/package.json": JSON.stringify({
          name: "b",
          private: true,
          devDependencies: { oxlint: "^1.0.0" },
        }),
        "packages/b/.oxlintrc.json": "{}",
        "packages/b/src/index.ts": "export const b = 2;\n",
      });

      // Isolate PATH so eligibility never depends on an oxlint binary that
      // happens to be installed on the CI runner (project-local, workspace-root,
      // and global resolution must all be exercised deterministically).
      const originalPath = process.env.PATH;
      const emptyBinDir = path.join(dir, ".empty-bin");
      fs.mkdirSync(emptyBinDir, { recursive: true });
      process.env.PATH = emptyBinDir;
      try {
        const plan = await planFromDir(dir);
        // Member A falls back to Vite+; the ineligible config does not block it.
        expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === a)).toBe(true);
        // Member B uses Oxlint.
        expect(plan.tasks.some((t) => t.id === "oxlint-lint-fix" && t.cwd === b)).toBe(true);
        expect(plan.tasks.some((t) => t.id === "oxlint-lint-fix" && t.cwd === a)).toBe(false);
        expect(plan.selectedTools.map((t) => t.id).sort()).toEqual(["oxlint", "vite-plus"]);
      } finally {
        process.env.PATH = originalPath;
      }
    });

    it("multiple members use different tools", async () => {
      const dir = tempDir();
      const [a, b] = memberRoot(dir);
      writeTree(dir, {
        "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
        "packages/a/package.json": JSON.stringify({
          name: "a",
          private: true,
          devDependencies: { prettier: "^3.0.0" },
        }),
        "packages/a/.prettierrc": "{}",
        "packages/a/src/index.ts": "export const a = 1;\n",
        "packages/b/package.json": JSON.stringify({
          name: "b",
          private: true,
          devDependencies: { eslint: "^9.0.0" },
        }),
        "packages/b/eslint.config.js": "export default [];\n",
        "packages/b/src/index.ts": "export const b = 2;\n",
      });

      const plan = await planFromDir(dir);
      expect(plan.tasks.some((t) => t.id === "prettier-format" && t.cwd === a)).toBe(true);
      expect(plan.tasks.some((t) => t.id === "eslint-lint-fix" && t.cwd === b)).toBe(true);
      // Each member still needs the capability the other member's tool provides.
      expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === a)).toBe(true);
      expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === b)).toBe(true);
      expect(plan.tasks).toHaveLength(4);
      expect(plan.selectedTools.map((t) => t.id).sort()).toEqual([
        "eslint",
        "prettier",
        "vite-plus",
      ]);
    });

    it("root source and member source both get Vite+ fallback when no tool is configured", async () => {
      const dir = tempDir();
      const [a, b] = memberRoot(dir);
      writeTree(dir, {
        "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
        "src/index.ts": "export const root = 1;\n",
        "packages/a/package.json": JSON.stringify({ name: "a", private: true }),
        "packages/a/src/index.ts": "export const a = 1;\n",
        "packages/b/package.json": JSON.stringify({ name: "b", private: true }),
        "packages/b/src/index.ts": "export const b = 2;\n",
      });

      const plan = await planFromDir(dir);
      // Root source gets Vite+ format and lint at the workspace root.
      expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === dir)).toBe(true);
      expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === dir)).toBe(true);
      // Each member source gets its own Vite+ format and lint tasks.
      for (const memberDir of [a, b]) {
        expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === memberDir)).toBe(true);
        expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === memberDir)).toBe(
          true,
        );
      }
      expect(plan.tasks).toHaveLength(6);
      expect(plan.selectedTools.map((t) => t.id)).toEqual(["vite-plus"]);
    });

    it("root without source does not receive Vite+ fallback, members do", async () => {
      const dir = tempDir();
      const [a, b] = memberRoot(dir);
      writeTree(dir, {
        "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
        // Root intentionally has no source files.
        "packages/a/package.json": JSON.stringify({ name: "a", private: true }),
        "packages/a/src/index.ts": "export const a = 1;\n",
        "packages/b/package.json": JSON.stringify({ name: "b", private: true }),
        "packages/b/src/index.ts": "export const b = 2;\n",
      });

      const plan = await planFromDir(dir);
      // No Vite+ tasks at the root because there is no root source.
      expect(plan.tasks.some((t) => toolIsVitePlus(t) && t.cwd === dir)).toBe(false);
      // Each member source gets Vite+ format and lint.
      for (const memberDir of [a, b]) {
        expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === memberDir)).toBe(true);
        expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === memberDir)).toBe(
          true,
        );
      }
      expect(plan.tasks).toHaveLength(4);
      expect(plan.selectedTools.map((t) => t.id)).toEqual(["vite-plus"]);
    });

    it("root-level Prettier covers root format; members still get per-member fallback", async () => {
      const dir = tempDir();
      const [a, b] = memberRoot(dir);
      writeTree(dir, {
        "package.json": JSON.stringify({
          name: "root",
          private: true,
          workspaces: ["packages/*"],
          devDependencies: { prettier: "^3.0.0" },
        }),
        ".prettierrc": "{}",
        "src/index.ts": "export const root = 1;\n",
        "packages/a/package.json": JSON.stringify({ name: "a", private: true }),
        "packages/a/src/index.ts": "export const a = 1;\n",
        "packages/b/package.json": JSON.stringify({ name: "b", private: true }),
        "packages/b/src/index.ts": "export const b = 2;\n",
      });

      const plan = await planFromDir(dir);
      // Root format is covered by Prettier at the root; root does not get Vite+ format.
      expect(plan.tasks.some((t) => t.id === "prettier-format" && t.cwd === dir)).toBe(true);
      expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === dir)).toBe(false);
      // Root lint still falls back to Vite+ at the root.
      expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === dir)).toBe(true);
      // Members are independent: members A and B get Vite+ format+lint (root coverage does not
      // suppress per-member fallback).
      for (const memberDir of [a, b]) {
        expect(plan.tasks.some((t) => t.id === "vite-plus-fmt" && t.cwd === memberDir)).toBe(true);
        expect(plan.tasks.some((t) => t.id === "vite-plus-lint-fix" && t.cwd === memberDir)).toBe(
          true,
        );
      }
    });
  });
});
