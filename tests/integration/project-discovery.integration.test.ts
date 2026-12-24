import { writeFile, writePkg } from "@tests/support/files";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { computePythonCapabilities, computeRustCapabilities } from "@/autofix/capabilities";
import { buildProjectContexts } from "@/autofix/context-builder";
import { planExecution } from "@/autofix/planner/index";
import { defaultRegistry } from "@/autofix/registry";
import { discoverJsProjects } from "@/javascript-env";
import { discoverPythonProjects } from "@/python-env";
import { discoverRustProjects } from "@/rust-env";

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "project-discovery-"));
});

afterEach(() => {
  if (fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

const ROOT_PKG = '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n';
const PYPROJECT = '[project]\nname = "demo"\nversion = "0.1.0"\n';

describe("JavaScript discovery", () => {
  it("finds a root project with sources", () => {
    writePkg(tempDir, ".");
    writeFile(tempDir, "src/index.ts", "export {};\n");
    const results = discoverJsProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].rootDir).toBe(tempDir);
    expect(results[0].hasManifest).toBe(true);
    expect(results[0].hasProject).toBe(true);
    expect(results[0].hasSource).toBe(true);
    expect(results[0].sourceFiles).toEqual([path.join(tempDir, "src", "index.ts")]);
    expect(results[0].sourceScanResult.complete).toBe(true);
  });

  it("finds nested independent projects and assigns sources to the nearest root", async () => {
    writePkg(tempDir, ".", { scripts: { "format:write": "prettier --write ." } });
    writeFile(tempDir, "src/root.ts", "export {};\n");
    writePkg(tempDir, "nested");
    writeFile(tempDir, "nested/src/nested.ts", "export {};\n");

    const results = discoverJsProjects(tempDir);
    expect(results.map((r) => r.rootDir)).toEqual([tempDir, path.join(tempDir, "nested")]);
    expect(results[0].sourceFiles).toEqual([path.join(tempDir, "src", "root.ts")]);
    expect(results[1].sourceFiles).toEqual([path.join(tempDir, "nested", "src", "nested.ts")]);

    const contexts = await buildProjectContexts(tempDir);
    const jsContexts = contexts.filter((c) => c.javascript?.env.hasPackageJson);
    expect(jsContexts.map((c) => c.cwd)).toEqual([tempDir, path.join(tempDir, "nested")]);
    // No duplicate contexts for the same logical root.
    expect(new Set(contexts.map((c) => c.cwd)).size).toBe(contexts.length);
  });

  it("folds workspace members into the workspace root", async () => {
    writePkg(tempDir, ".", { workspaces: ["packages/*"] });
    writePkg(tempDir, "packages/web");
    writePkg(tempDir, "packages/api");
    writeFile(tempDir, "packages/web/src/index.ts", "export {};\n");
    writeFile(tempDir, "packages/api/src/index.ts", "export {};\n");

    const results = discoverJsProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].rootDir).toBe(tempDir);
    expect(results[0].hasWorkspace).toBe(true);
    expect(results[0].workspaceRootDir).toBe(tempDir);
    expect(results[0].memberDirs).toEqual([
      path.join(tempDir, "packages", "api"),
      path.join(tempDir, "packages", "web"),
    ]);
    expect(results[0].manifestPaths).toHaveLength(3);
    expect(results[0].hasSource).toBe(true);

    const contexts = await buildProjectContexts(tempDir);
    expect(contexts).toHaveLength(1);
    expect(contexts[0].javascript?.hasWorkspace).toBe(true);
  });

  it("does not duplicate script tasks for workspace members", async () => {
    writePkg(tempDir, ".", {
      workspaces: ["packages/*"],
      scripts: { "format:write": "prettier --write ." },
    });
    writePkg(tempDir, "packages/web", { scripts: { "format:write": "prettier --write ." } });
    writeFile(tempDir, "packages/web/src/index.ts", "export {};\n");

    const contexts = await buildProjectContexts(tempDir);
    expect(contexts).toHaveLength(1);
    const plan = await planExecution(defaultRegistry, contexts[0]);
    const scriptTasks = plan.tasks.filter((t) => t.id === "script-format:write");
    expect(scriptTasks).toHaveLength(1);
    expect(scriptTasks[0].cwd).toBe(tempDir);
  });

  it("does not execute unverified workspace member scripts separately", async () => {
    writePkg(tempDir, ".", {
      workspaces: ["packages/*"],
      scripts: { "format:write": "prettier --write ." },
    });
    writePkg(tempDir, "packages/web", {
      scripts: {
        // Unverified member script: must not leak into the root plan.
        fix: "node scripts/evil.js",
        "format:write": "prettier --write .",
      },
    });
    writeFile(tempDir, "packages/web/src/index.ts", "export {};\n");

    const contexts = await buildProjectContexts(tempDir);
    expect(contexts).toHaveLength(1);
    const plan = await planExecution(defaultRegistry, contexts[0]);
    const scriptTasks = plan.tasks.filter((t) => t.toolId === "npm-scripts");

    // The verified root script runs once at the workspace root.
    expect(scriptTasks.some((t) => t.id === "script-format:write" && t.cwd === tempDir)).toBe(true);
    // Member scripts are folded into the root and never executed as separate tasks,
    // including unverified ones.
    expect(scriptTasks.some((t) => t.cwd === path.join(tempDir, "packages", "web"))).toBe(false);
    expect(scriptTasks.some((t) => t.id === "script-fix")).toBe(false);
  });

  it("classifies a source-only JavaScript project with no manifest", async () => {
    writeFile(tempDir, "src/index.ts", "export {};\n");
    const results = discoverJsProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].rootDir).toBe(tempDir);
    expect(results[0].hasManifest).toBe(false);
    expect(results[0].hasProject).toBe(false);
    expect(results[0].hasSource).toBe(true);

    const contexts = await buildProjectContexts(tempDir);
    expect(contexts[0].javascript?.hasSource).toBe(true);
    expect(contexts[0].javascript?.capabilities.format.enabled).toBe(true);
    expect(contexts[0].javascript?.capabilities.dependency.enabled).toBe(false);
    expect(contexts[0].javascript?.capabilities.dependency.reason).toContain(
      "No package.json detected",
    );
  });

  it("reports an invalid manifest as present but not a valid project", async () => {
    writeFile(tempDir, "package.json", "{invalid json");
    writeFile(tempDir, "src/index.ts", "export {};\n");
    const results = discoverJsProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].hasManifest).toBe(true);
    expect(results[0].hasProject).toBe(false);

    const contexts = await buildProjectContexts(tempDir);
    expect(contexts[0].javascript?.env.packageJsonError).toBeTruthy();
  });

  it("does not treat an incomplete source scan as proof that a project has no source", async () => {
    writeFile(tempDir, "locked/secret.ts", "export {};\n");
    const original = fs.readdirSync;
    vi.spyOn(fs, "readdirSync").mockImplementation(((
      dirPath: fs.PathLike,
      options?: Parameters<typeof fs.readdirSync>[1],
    ) => {
      if (String(dirPath).includes("locked")) {
        throw new Error("EACCES: permission denied");
      }
      return (original as (...args: unknown[]) => unknown)(dirPath, options) as never;
    }) as unknown as typeof fs.readdirSync);

    try {
      const contexts = await buildProjectContexts(tempDir);
      expect(contexts).toHaveLength(1);
      const js = contexts[0].javascript;
      expect(js?.hasManifest).toBe(false);
      expect(js?.sourceScanResult?.complete).toBe(false);
      expect(js?.capabilities.format.enabled).toBe(false);
      expect(js?.capabilities.lint.enabled).toBe(false);
      expect(js?.capabilities.format.reason).toContain("incomplete");

      const plan = await planExecution(defaultRegistry, contexts[0]);
      expect(plan.tasks).toEqual([]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("excludes node_modules and dist from discovery", () => {
    writePkg(tempDir, "node_modules/pkg");
    writeFile(tempDir, "node_modules/pkg/index.ts", "export {};\n");
    writeFile(tempDir, "dist/bundle.js", "console.log(1);\n");
    expect(discoverJsProjects(tempDir)).toEqual([]);
  });
});

describe("Python discovery", () => {
  it("finds a root project", () => {
    writeFile(tempDir, "pyproject.toml", PYPROJECT);
    writeFile(tempDir, "main.py", "print('hi')\n");
    const results = discoverPythonProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].rootDir).toBe(tempDir);
    expect(results[0].hasManifest).toBe(true);
    expect(results[0].hasProject).toBe(true);
    expect(results[0].hasSource).toBe(true);
  });

  it("finds nested independent projects", () => {
    writeFile(tempDir, "pyproject.toml", PYPROJECT);
    writeFile(tempDir, "main.py", "print('root')\n");
    writeFile(tempDir, "services/api/pyproject.toml", PYPROJECT);
    writeFile(tempDir, "services/api/main.py", "print('api')\n");
    const results = discoverPythonProjects(tempDir);
    expect(results.map((r) => r.rootDir)).toEqual([tempDir, path.join(tempDir, "services", "api")]);
    expect(results[0].sourceFiles).toEqual([path.join(tempDir, "main.py")]);
    expect(results[1].sourceFiles).toEqual([path.join(tempDir, "services", "api", "main.py")]);
  });

  it("folds uv workspace members into the workspace root", async () => {
    writeFile(
      tempDir,
      "pyproject.toml",
      '[project]\nname = "root"\nversion = "0.1.0"\n\n[tool.uv.workspace]\nmembers = ["packages/*"]\n',
    );
    writeFile(tempDir, "packages/app/pyproject.toml", PYPROJECT);
    writeFile(tempDir, "packages/app/main.py", "print('app')\n");
    writeFile(tempDir, "main.py", "print('root')\n");

    const results = discoverPythonProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].rootDir).toBe(tempDir);
    expect(results[0].hasWorkspace).toBe(true);
    expect(results[0].memberDirs).toEqual([path.join(tempDir, "packages", "app")]);
    expect(results[0].hasSource).toBe(true);

    const contexts = await buildProjectContexts(tempDir);
    const pyContexts = contexts.filter((c) => c.python?.hasManifest);
    expect(pyContexts).toHaveLength(1);
    const plan = await planExecution(defaultRegistry, pyContexts[0]);
    const ruffTasks = plan.tasks.filter((t) => t.toolId === "ruff");
    expect(ruffTasks).toHaveLength(2);
    expect(ruffTasks.every((t) => t.cwd === tempDir)).toBe(true);
  });

  it("classifies a source-only Python project (no manifest)", async () => {
    writeFile(tempDir, "src/main.py", "print('hi')\n");
    const results = discoverPythonProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].rootDir).toBe(tempDir);
    expect(results[0].hasManifest).toBe(false);
    expect(results[0].hasSource).toBe(true);

    const contexts = await buildProjectContexts(tempDir);
    expect(contexts[0].python?.capabilities.format.enabled).toBe(true);
    expect(contexts[0].python?.capabilities.dependency.enabled).toBe(false);
    expect(contexts[0].python?.capabilities.dependency.reason).toBe(
      "No Python dependency manifest detected; dependency maintenance unavailable.",
    );
  });

  it("reports an invalid pyproject as present but not a valid project", async () => {
    writeFile(tempDir, "pyproject.toml", "[[invalid toml\n");
    const results = discoverPythonProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].hasManifest).toBe(true);
    expect(results[0].hasProject).toBe(false);
    expect(results[0].hasSource).toBe(false);

    const contexts = await buildProjectContexts(tempDir);
    const py = contexts.find((c) => c.python?.hasManifest);
    expect(py?.python?.capabilities.dependency.enabled).toBe(false);
    expect(py?.python?.capabilities.dependency.reason).toContain("no valid Python project");
    expect(py?.python?.capabilities.format.reason).toBe("No source files detected.");
  });

  it("excludes .venv and __pycache__ sources", () => {
    writeFile(tempDir, ".venv/lib/python3.12/site-packages/mod.py", "x = 1\n");
    writeFile(tempDir, "__pycache__/cached.py", "x = 1\n");
    expect(discoverPythonProjects(tempDir)).toEqual([]);
  });

  it("marks the source scan incomplete when the directory limit is hit", () => {
    for (let i = 0; i < 6; i++) {
      writeFile(tempDir, `d${i}/sub/main.py`, "print('hi')\n");
    }
    const results = discoverPythonProjects(tempDir, { maxDirs: 2 });
    expect(results).toHaveLength(1);
    expect(results[0].hasSource).toBe(false);
    expect(results[0].sourceScanResult.complete).toBe(false);
  });

  it("uses the incomplete-scan reason when presence is unknown", () => {
    const caps = computePythonCapabilities({
      hasSource: false,
      hasProject: false,
      hasManifest: false,
      hasWorkspace: false,
      sourceScanResult: { found: false, complete: false, visited: 3 },
      packageManager: null,
    });
    expect(caps.format.reason).toBe("Source scan incomplete; project presence is unknown.");
    expect(caps.lint.reason).toBe("Source scan incomplete; project presence is unknown.");
  });
});

describe("Rust discovery", () => {
  it("finds a root Cargo project and resolves its edition", async () => {
    writeFile(tempDir, "Cargo.toml", ROOT_PKG);
    writeFile(tempDir, "Cargo.lock", "");
    writeFile(tempDir, "src/lib.rs", "pub fn f() {}\n");
    const results = discoverRustProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].rootDir).toBe(tempDir);
    expect(results[0].hasManifest).toBe(true);
    expect(results[0].hasProject).toBe(true);
    expect(results[0].hasSource).toBe(true);
    expect(results[0].inspection.edition).toBe("2021");
    expect(results[0].inspection.hasCargoLock).toBe(true);
    expect(results[0].sourceFiles).toEqual([path.join(tempDir, "src", "lib.rs")]);

    const contexts = await buildProjectContexts(tempDir);
    const rust = contexts[0].rust;
    expect(rust?.capabilities.dependency.enabled).toBe(true);
    expect(rust?.capabilities.format.enabled).toBe(true);
    expect(rust?.capabilities.lint.enabled).toBe(true);
    expect(rust?.inspection?.sourceFiles).toEqual([path.join(tempDir, "src", "lib.rs")]);

    const plan = await planExecution(defaultRegistry, contexts[0]);
    expect(plan.tasks.map((t) => t.toolId).sort()).toEqual(["cargo", "clippy", "rustfmt"]);
    const cargoTask = plan.tasks.find((t) => t.toolId === "cargo");
    expect(cargoTask?.args).toEqual(["fetch"]);
  });

  it("finds nested independent Cargo projects, one task each", async () => {
    writeFile(tempDir, "backend-a/Cargo.toml", ROOT_PKG);
    writeFile(tempDir, "backend-a/Cargo.lock", "");
    writeFile(tempDir, "backend-a/src/lib.rs", "pub fn a() {}\n");
    writeFile(tempDir, "backend-b/Cargo.toml", ROOT_PKG);
    writeFile(tempDir, "backend-b/Cargo.lock", "");
    writeFile(tempDir, "backend-b/src/lib.rs", "pub fn b() {}\n");
    const results = discoverRustProjects(tempDir);
    expect(results.map((r) => r.rootDir)).toEqual([
      path.join(tempDir, "backend-a"),
      path.join(tempDir, "backend-b"),
    ]);

    const contexts = await buildProjectContexts(tempDir);
    const cargoTasks = [];
    for (const ctx of contexts) {
      const plan = await planExecution(defaultRegistry, ctx);
      cargoTasks.push(...plan.tasks.filter((t) => t.toolId === "cargo"));
    }
    expect(cargoTasks.map((t) => t.cwd).sort()).toEqual([
      path.join(tempDir, "backend-a"),
      path.join(tempDir, "backend-b"),
    ]);
  });

  it("folds workspace members into a single workspace-root pass", async () => {
    writeFile(tempDir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
    writeFile(tempDir, "Cargo.lock", "");
    writeFile(tempDir, "crates/app/Cargo.toml", ROOT_PKG);
    writeFile(tempDir, "crates/app/src/lib.rs", "pub fn app() {}\n");
    writeFile(tempDir, "crates/other/Cargo.toml", ROOT_PKG);
    writeFile(tempDir, "crates/other/src/lib.rs", "pub fn other() {}\n");

    const results = discoverRustProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].rootDir).toBe(tempDir);
    expect(results[0].hasWorkspace).toBe(true);
    expect(results[0].memberDirs).toEqual([
      path.join(tempDir, "crates", "app"),
      path.join(tempDir, "crates", "other"),
    ]);

    const contexts = await buildProjectContexts(tempDir);
    expect(contexts.filter((c) => c.rust?.hasProject)).toHaveLength(1);
    const plan = await planExecution(defaultRegistry, contexts[0]);
    expect(plan.tasks.filter((t) => t.toolId === "cargo")).toHaveLength(1);
    expect(plan.tasks.filter((t) => t.toolId === "rustfmt")).toHaveLength(1);
    expect(plan.tasks.filter((t) => t.toolId === "clippy")).toHaveLength(1);
    for (const task of plan.tasks) {
      expect(task.cwd).toBe(tempDir);
    }
  });

  it("plans a workspace-root pass when discovery starts inside a member", async () => {
    writeFile(tempDir, "Cargo.toml", '[workspace]\nmembers = ["member-a"]\n');
    writeFile(tempDir, "Cargo.lock", "");
    writeFile(tempDir, "member-a/Cargo.toml", ROOT_PKG);
    writeFile(tempDir, "member-a/src/lib.rs", "pub fn f() {}\n");
    const memberDir = path.join(tempDir, "member-a");
    const contexts = await buildProjectContexts(memberDir);
    expect(contexts).toHaveLength(1);
    expect(contexts[0].cwd).toBe(tempDir);
    const plan = await planExecution(defaultRegistry, contexts[0]);
    const cargoTasks = plan.tasks.filter((t) => t.toolId === "cargo");
    expect(cargoTasks).toHaveLength(1);
    expect(cargoTasks[0].cwd).toBe(tempDir);
  });

  it("requires Cargo.lock for dependency and lint capabilities", async () => {
    writeFile(tempDir, "Cargo.toml", ROOT_PKG);
    writeFile(tempDir, "src/lib.rs", "pub fn f() {}\n");
    const contexts = await buildProjectContexts(tempDir);
    const rust = contexts[0].rust;
    expect(rust?.capabilities.dependency.enabled).toBe(false);
    expect(rust?.capabilities.dependency.reason).toBe(
      "Cargo.lock is missing; dependency synchronization skipped.",
    );
    expect(rust?.capabilities.lint.enabled).toBe(false);
    expect(rust?.capabilities.lint.reason).toContain("Cargo.lock is missing");
    expect(rust?.capabilities.format.enabled).toBe(true);

    const plan = await planExecution(defaultRegistry, contexts[0]);
    expect(plan.tasks.filter((t) => t.toolId === "cargo")).toHaveLength(0);
    expect(plan.tasks.filter((t) => t.toolId === "clippy")).toHaveLength(0);
    expect(plan.tasks.filter((t) => t.toolId === "rustfmt")).toHaveLength(1);
  });

  it("formats source-only Rust with the edition from rustfmt.toml", async () => {
    writeFile(tempDir, "rustfmt.toml", 'edition = "2021"\n');
    writeFile(tempDir, "src/main.rs", "fn main() {}\n");
    const results = discoverRustProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].hasManifest).toBe(false);
    expect(results[0].hasProject).toBe(false);
    expect(results[0].hasSource).toBe(true);
    expect(results[0].inspection.edition).toBe("2021");
    expect(results[0].inspection.rustfmtConfigDir).toBe(tempDir);

    const contexts = await buildProjectContexts(tempDir);
    expect(contexts[0].rust?.capabilities.format.enabled).toBe(true);
    expect(contexts[0].rust?.capabilities.lint.enabled).toBe(false);
    expect(contexts[0].rust?.capabilities.dependency.reason).toContain("No Cargo.toml detected");

    const plan = await planExecution(defaultRegistry, contexts[0]);
    const rustfmtTasks = plan.tasks.filter((t) => t.toolId === "rustfmt");
    expect(rustfmtTasks).toHaveLength(1);
    expect(rustfmtTasks[0].executable).toBe("rustfmt");
    expect(rustfmtTasks[0].args).toContain("--edition");
    expect(rustfmtTasks[0].args).toContain("2021");
    expect(rustfmtTasks[0].args).toContain(path.join(tempDir, "src", "main.rs"));
    expect(plan.tasks.filter((t) => t.toolId === "cargo")).toHaveLength(0);
    expect(plan.tasks.filter((t) => t.toolId === "clippy")).toHaveLength(0);
  });

  it("resolves the source-only edition from an ancestor rustfmt config", () => {
    writeFile(tempDir, "rustfmt.toml", 'edition = "2018"\n');
    writeFile(tempDir, "proj/src/main.rs", "fn main() {}\n");
    const results = discoverRustProjects(path.join(tempDir, "proj"));
    expect(results).toHaveLength(1);
    expect(results[0].inspection.edition).toBe("2018");
    expect(results[0].inspection.rustfmtConfigDir).toBe(tempDir);
  });

  it("skips source-only Rust formatting when no edition is available", async () => {
    writeFile(tempDir, "src/main.rs", "fn main() {}\n");
    const contexts = await buildProjectContexts(tempDir);
    const rust = contexts[0].rust;
    expect(rust?.hasSource).toBe(true);
    expect(rust?.inspection?.edition).toBeUndefined();
    expect(rust?.capabilities.format.enabled).toBe(false);
    expect(rust?.capabilities.format.reason).toBe("Rust source found but edition is unavailable");

    const plan = await planExecution(defaultRegistry, contexts[0]);
    expect(plan.tasks.filter((t) => t.toolId === "rustfmt")).toHaveLength(0);
  });

  it("excludes target/ sources", () => {
    writeFile(tempDir, "Cargo.toml", ROOT_PKG);
    writeFile(tempDir, "Cargo.lock", "");
    writeFile(tempDir, "target/debug/build.rs", "fn main() {}\n");
    const results = discoverRustProjects(tempDir);
    expect(results).toHaveLength(1);
    expect(results[0].hasSource).toBe(false);
    expect(results[0].sourceFiles).toEqual([]);
  });

  it("reports a workspace member capability as covered by the workspace root", () => {
    const caps = computeRustCapabilities({
      hasSource: true,
      hasProject: true,
      hasManifest: true,
      hasWorkspace: true,
      hasCargoLock: true,
      isWorkspaceMember: true,
    });
    expect(caps.dependency.reason).toBe("Workspace member is covered by workspace root.");
    expect(caps.format.reason).toBe("Workspace member is covered by workspace root.");
    expect(caps.lint.reason).toBe("Workspace member is covered by workspace root.");
  });
});

describe("mixed-language repository", () => {
  it("builds one merged context per logical root with no duplicates", async () => {
    writePkg(tempDir, ".", { scripts: { "format:write": "prettier --write ." } });
    writeFile(tempDir, "src/index.ts", "export {};\n");
    writePkg(tempDir, "packages/web");
    writeFile(tempDir, "packages/web/src/web.ts", "export {};\n");
    writeFile(tempDir, "services/api/pyproject.toml", PYPROJECT);
    writeFile(tempDir, "services/api/main.py", "print('api')\n");
    writeFile(tempDir, "crates/worker/Cargo.toml", ROOT_PKG);
    writeFile(tempDir, "crates/worker/Cargo.lock", "");
    writeFile(tempDir, "crates/worker/src/lib.rs", "pub fn w() {}\n");

    const contexts = await buildProjectContexts(tempDir);
    const roots = contexts.map((c) => c.cwd);
    expect(new Set(roots).size).toBe(roots.length);
    expect([...roots].sort()).toEqual(
      [
        tempDir,
        path.join(tempDir, "packages", "web"),
        path.join(tempDir, "services", "api"),
        path.join(tempDir, "crates", "worker"),
      ].sort(),
    );

    const rootCtx = contexts.find((c) => c.cwd === tempDir);
    expect(rootCtx?.javascript?.env.hasPackageJson).toBe(true);
    expect(rootCtx?.javascript?.sourceFiles).toEqual([path.join(tempDir, "src", "index.ts")]);
    expect(rootCtx?.python?.hasSource).toBe(false);
    expect(rootCtx?.rust?.hasProject).toBe(false);

    const pyCtx = contexts.find((c) => c.cwd === path.join(tempDir, "services", "api"));
    expect(pyCtx?.python?.hasSource).toBe(true);
    expect(pyCtx?.python?.hasManifest).toBe(true);

    const rustCtx = contexts.find((c) => c.cwd === path.join(tempDir, "crates", "worker"));
    expect(rustCtx?.rust?.capabilities.dependency.enabled).toBe(true);
    expect(rustCtx?.rust?.inspection?.edition).toBe("2021");

    const allTasks = [];
    for (const ctx of contexts) {
      const plan = await planExecution(defaultRegistry, ctx);
      allTasks.push(...plan.tasks);
    }
    expect(allTasks.some((t) => t.id === "script-format:write" && t.cwd === tempDir)).toBe(true);
    expect(
      allTasks.some((t) => t.toolId === "ruff" && t.cwd === path.join(tempDir, "services", "api")),
    ).toBe(true);
    expect(
      allTasks.some(
        (t) => t.toolId === "cargo" && t.cwd === path.join(tempDir, "crates", "worker"),
      ),
    ).toBe(true);
  });

  it("plans from the built context even if manifests disappear afterwards (no re-scan)", async () => {
    writePkg(tempDir, ".", { scripts: { "format:write": "prettier --write ." } });
    writeFile(tempDir, "src/index.ts", "export {};\n");
    writeFile(tempDir, "pyproject.toml", PYPROJECT);
    writeFile(tempDir, "main.py", "print('hi')\n");
    writeFile(tempDir, "Cargo.toml", ROOT_PKG);
    writeFile(tempDir, "Cargo.lock", "");
    writeFile(tempDir, "src/lib.rs", "pub fn f() {}\n");

    const contexts = await buildProjectContexts(tempDir);
    expect(contexts).toHaveLength(1);
    fs.rmSync(path.join(tempDir, "package.json"));
    fs.rmSync(path.join(tempDir, "pyproject.toml"));
    fs.rmSync(path.join(tempDir, "Cargo.toml"));

    const plan = await planExecution(defaultRegistry, contexts[0]);
    expect(plan.tasks.some((t) => t.id === "script-format:write")).toBe(true);
    expect(plan.tasks.some((t) => t.toolId === "ruff")).toBe(true);
    expect(plan.tasks.some((t) => t.toolId === "cargo")).toBe(true);
    expect(plan.tasks.some((t) => t.toolId === "rustfmt")).toBe(true);
  });
});
