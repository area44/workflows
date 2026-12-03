import * as exec from "@actions/exec";
import * as io from "@actions/io";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { CargoAdapter } from "@/autofix/adapters/rust/cargo";
import { ClippyAdapter } from "@/autofix/adapters/rust/clippy";
import { RustfmtAdapter } from "@/autofix/adapters/rust/rustfmt";
import { ExecutionEngine } from "@/autofix/engine";
import { planExecution } from "@/autofix/planner/index";
import { RustLanguageProvider } from "@/autofix/providers/rust";
import { defaultRegistry } from "@/autofix/registry";
import { inspectRustProject } from "@/rust-env";

vi.mock("@actions/exec");
vi.mock("@actions/io");

const originalCwd = process.cwd();

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.spyOn(io, "which").mockResolvedValue("/usr/bin/cargo");
  vi.mocked(exec.exec).mockResolvedValue(0);
  process.chdir(originalCwd);
});

afterEach(() => {
  process.chdir(originalCwd);
  const tempDirs = (globalThis as unknown as { __kiloTempDirs?: string[] }).__kiloTempDirs ?? [];
  for (const dir of tempDirs) {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rust-cargo-"));
  (globalThis as unknown as { __kiloTempDirs?: string[] }).__kiloTempDirs = [
    ...((globalThis as unknown as { __kiloTempDirs?: string[] }).__kiloTempDirs ?? []),
    dir,
  ];
  return dir;
}

function writeFile(dir: string, name: string, content: string): void {
  fs.writeFileSync(path.join(dir, name), content, "utf8");
}

function makeContext(cwd: string, inspection = true) {
  const ctx = inspection ? inspectRustProject(cwd) : undefined;
  return {
    cwd,
    rust: {
      hasSource: Boolean(ctx?.hasSource),
      hasProject: Boolean(ctx?.cargoTomlDir || ctx?.isWorkspace),
      isWorkspace: Boolean(ctx?.isWorkspace),
      inspection: ctx,
    },
  };
}

describe("CargoAdapter", () => {
  describe("detect", () => {
    it("returns false when there is no Cargo project", () => {
      const dir = makeTempDir();
      const adapter = new CargoAdapter();
      const result = adapter.detect({ cwd: dir });
      expect(result.detected).toBe(false);
    });

    it("returns true when a Cargo.toml is present", () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      const adapter = new CargoAdapter();
      const result = adapter.detect({ cwd: dir });
      expect(result.detected).toBe(true);
    });
  });

  describe("plan", () => {
    it("returns no tasks when there is no Cargo project", async () => {
      const dir = makeTempDir();
      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: dir }, "fix");
      expect(tasks).toEqual([]);
    });

    it("returns no tasks in check mode", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: dir }, "check");
      expect(tasks).toEqual([]);
    });

    it("plans a single cargo check task for a root Cargo project", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      writeFile(dir, "Cargo.lock", "");
      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: dir }, "fix");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].executable).toBe("cargo");
      expect(tasks[0].args).toEqual(["check"]);
      expect(tasks[0].cwd).toBe(dir);
    });

    it("skips synchronization when Cargo.lock is missing", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: dir }, "fix");
      expect(tasks).toEqual([]);
    });

    it("runs cargo check rather than cargo update when Cargo.lock already exists", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      writeFile(dir, "Cargo.lock", "");
      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: dir }, "fix");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].args).toEqual(["check"]);
    });

    it("does not run cargo generate-lockfile or cargo update", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      writeFile(dir, "Cargo.lock", "");
      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: dir }, "fix");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].args).not.toContain("update");
      expect(tasks[0].args).not.toContain("generate-lockfile");
    });

    it("runs cargo check from the workspace root for a workspace member", async () => {
      const wsDir = makeTempDir();
      const memberDir = path.join(wsDir, "member-a");
      fs.mkdirSync(memberDir, { recursive: true });
      writeFile(wsDir, "Cargo.toml", '[workspace]\nmembers = ["member-a"]\n');
      writeFile(wsDir, "Cargo.lock", "");
      writeFile(memberDir, "Cargo.toml", '[package]\nname = "member-a"\nversion = "0.1.0"\n');

      const ctx = inspectRustProject(memberDir);
      expect(ctx.workspaceRootDir).toBe(wsDir);
      expect(ctx.isWorkspace).toBe(true);

      const adapter = new CargoAdapter();
      const tasks = await adapter.plan(
        { cwd: memberDir, rust: { ...makeContext(memberDir).rust, inspection: ctx } },
        "fix",
      );
      expect(tasks).toHaveLength(1);
      expect(tasks[0].executable).toBe("cargo");
      expect(tasks[0].args).toEqual(["check"]);
      expect(tasks[0].cwd).toBe(wsDir);
    });

    it("runs cargo check from a nested project directory", async () => {
      const nestedDir = makeTempDir();
      const subDir = path.join(nestedDir, "backend");
      fs.mkdirSync(subDir, { recursive: true });
      writeFile(subDir, "Cargo.toml", '[package]\nname = "backend"\nversion = "0.1.0"\n');
      writeFile(subDir, "Cargo.lock", "");

      const adapter = new CargoAdapter();
      const tasks = await adapter.plan(makeContext(subDir), "fix");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].cwd).toBe(subDir);
    });

    it("plans one cargo task per independent project via planExecution (monorepo)", async () => {
      const root = makeTempDir();
      const aDir = path.join(root, "backend-a");
      const bDir = path.join(root, "backend-b");
      fs.mkdirSync(aDir, { recursive: true });
      fs.mkdirSync(bDir, { recursive: true });
      writeFile(aDir, "Cargo.toml", '[package]\nname = "backend-a"\nversion = "0.1.0"\n');
      writeFile(aDir, "Cargo.lock", "");
      writeFile(bDir, "Cargo.toml", '[package]\nname = "backend-b"\nversion = "0.1.0"\n');
      writeFile(bDir, "Cargo.lock", "");

      const ctx = inspectRustProject(root);
      const plan = await planExecution(
        defaultRegistry,
        {
          cwd: root,
          rust: { hasProject: true, hasSource: false, isWorkspace: false, inspection: ctx },
        },
        "fix",
      );

      const cargoTasks = plan.tasks.filter((t) => t.toolId === "cargo");
      expect(cargoTasks).toHaveLength(2);
      expect(cargoTasks.map((t) => t.cwd).sort()).toEqual([aDir, bDir]);
      expect(cargoTasks.map((t) => t.id).sort()).toEqual([
        `cargo-check:${aDir}`,
        `cargo-check:${bDir}`,
      ]);
      for (const task of cargoTasks) {
        expect(task.executable).toBe("cargo");
        expect(task.args).toEqual(["check"]);
      }
    });

    it("plans one task per workspace root plus one per independent project via planExecution", async () => {
      const root = makeTempDir();
      const memberDir = path.join(root, "crates", "app");
      const standaloneDir = path.join(root, "tools", "standalone");
      fs.mkdirSync(memberDir, { recursive: true });
      fs.mkdirSync(standaloneDir, { recursive: true });
      writeFile(root, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
      writeFile(root, "Cargo.lock", "");
      writeFile(memberDir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(standaloneDir, "Cargo.toml", '[package]\nname = "standalone"\nversion = "0.1.0"\n');
      writeFile(standaloneDir, "Cargo.lock", "");

      const ctx = inspectRustProject(root);
      const plan = await planExecution(
        defaultRegistry,
        { cwd: root, rust: { ...makeContext(root).rust, inspection: ctx } },
        "fix",
      );

      const cargoTasks = plan.tasks.filter((t) => t.toolId === "cargo");
      // Workspace root syncs once; member is deduplicated; independent project gets its own task.
      expect(cargoTasks).toHaveLength(2);
      expect(cargoTasks.map((t) => t.cwd).sort()).toEqual([root, standaloneDir]);
      expect(cargoTasks.map((t) => t.id).sort()).toEqual([
        `cargo-check:${root}`,
        `cargo-check:${standaloneDir}`,
      ]);
      for (const task of cargoTasks) {
        expect(task.executable).toBe("cargo");
        expect(task.args).toEqual(["check"]);
      }
    });
  });
});

describe("RustfmtAdapter", () => {
  describe("detect", () => {
    it("returns false when there is no Cargo project", () => {
      const dir = makeTempDir();
      const result = new RustfmtAdapter().detect({ cwd: dir });
      expect(result.detected).toBe(false);
    });

    it("returns true when a Cargo.toml is present", () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      const result = new RustfmtAdapter().detect({ cwd: dir });
      expect(result.detected).toBe(true);
    });
  });

  describe("plan", () => {
    it("returns no tasks when there is no Rust source", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      const tasks = new RustfmtAdapter().plan(makeContext(dir), "fix");
      expect(tasks).toEqual([]);
    });

    it("plans cargo fmt --all from the project root", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn f() {}\n");
      const tasks = new RustfmtAdapter().plan(makeContext(dir), "fix");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].executable).toBe("cargo");
      expect(tasks[0].args).toEqual(["fmt", "--all"]);
      expect(tasks[0].capability).toBe("format");
      expect(tasks[0].cwd).toBe(dir);
    });

    it("always runs cargo fmt --all even in check mode", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn f() {}\n");
      const tasks = new RustfmtAdapter().plan(makeContext(dir), "check");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].args).toEqual(["fmt", "--all"]);
      expect(tasks[0].args).not.toContain("--check");
    });

    it("runs once from the workspace root for a workspace member", async () => {
      const wsDir = makeTempDir();
      const memberDir = path.join(wsDir, "member-a");
      fs.mkdirSync(path.join(memberDir, "src"), { recursive: true });
      writeFile(wsDir, "Cargo.toml", '[workspace]\nmembers = ["member-a"]\n');
      writeFile(memberDir, "Cargo.toml", '[package]\nname = "member-a"\nversion = "0.1.0"\n');
      writeFile(memberDir, "src/lib.rs", "pub fn f() {}\n");

      const tasks = new RustfmtAdapter().plan(makeContext(memberDir), "fix");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].cwd).toBe(wsDir);
      expect(tasks[0].args).toEqual(["fmt", "--all"]);
    });
  });
});

describe("ClippyAdapter", () => {
  describe("detect", () => {
    it("returns false when there is no Cargo project", () => {
      const dir = makeTempDir();
      const result = new ClippyAdapter().detect({ cwd: dir });
      expect(result.detected).toBe(false);
    });

    it("returns true when a Cargo.toml is present", () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      const result = new ClippyAdapter().detect({ cwd: dir });
      expect(result.detected).toBe(true);
    });
  });

  describe("plan", () => {
    it("returns no tasks when there is no Rust source", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      const tasks = new ClippyAdapter().plan(makeContext(dir), "fix");
      expect(tasks).toEqual([]);
    });

    it("plans clippy --fix with workspace and all-targets from the project root", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      writeFile(dir, "Cargo.lock", "");
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn f() {}\n");
      const tasks = new ClippyAdapter().plan(makeContext(dir), "fix");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].executable).toBe("cargo");
      expect(tasks[0].args).toEqual([
        "clippy",
        "--fix",
        "--workspace",
        "--all-targets",
        "--allow-dirty",
        "--allow-staged",
      ]);
      expect(tasks[0].capability).toBe("lint");
      expect(tasks[0].args).not.toContain("--all-features");
    });

    it("always runs clippy --fix even in check mode", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      writeFile(dir, "Cargo.lock", "");
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn f() {}\n");
      const tasks = new ClippyAdapter().plan(makeContext(dir), "check");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].args).toEqual([
        "clippy",
        "--fix",
        "--workspace",
        "--all-targets",
        "--allow-dirty",
        "--allow-staged",
      ]);
      expect(tasks[0].args).toContain("--fix");
    });

    it("skips projects without a Cargo.lock (never creates one)", async () => {
      const dir = makeTempDir();
      writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn f() {}\n");
      const tasks = new ClippyAdapter().plan(makeContext(dir), "fix");
      expect(tasks).toEqual([]);
    });

    it("runs once from the workspace root for a workspace member", async () => {
      const wsDir = makeTempDir();
      const memberDir = path.join(wsDir, "member-a");
      fs.mkdirSync(path.join(memberDir, "src"), { recursive: true });
      writeFile(wsDir, "Cargo.toml", '[workspace]\nmembers = ["member-a"]\n');
      writeFile(wsDir, "Cargo.lock", "");
      writeFile(memberDir, "Cargo.toml", '[package]\nname = "member-a"\nversion = "0.1.0"\n');
      writeFile(memberDir, "src/lib.rs", "pub fn f() {}\n");

      const tasks = new ClippyAdapter().plan(makeContext(memberDir), "fix");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].cwd).toBe(wsDir);
    });
  });
});

describe("RustLanguageProvider", () => {
  it("detects a Rust project", () => {
    const dir = makeTempDir();
    writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
    const provider = new RustLanguageProvider();
    expect(provider.detect({ cwd: dir })).toBe(true);
  });

  it("does not detect a non-Rust project", () => {
    const dir = makeTempDir();
    const provider = new RustLanguageProvider();
    expect(provider.detect({ cwd: dir })).toBe(false);
  });

  it("returns the cargo, rustfmt, and clippy adapters in pipeline order", () => {
    const provider = new RustLanguageProvider();
    const adapters = provider.getAdapters({ cwd: originalCwd });
    expect(adapters.map((a) => a.id)).toEqual(["cargo", "rustfmt", "clippy"]);
  });

  it("fails fast when Rust setup failed", async () => {
    process.env.RUST_SETUP_OUTCOME = "failure";
    const provider = new RustLanguageProvider();
    const engine = new ExecutionEngine();
    const errors = await provider.run(
      { cwd: originalCwd },
      [
        {
          id: "t",
          toolId: "cargo",
          capability: "autofix",
          executable: "cargo",
          args: ["check"],
          cwd: originalCwd,
          mode: "fix",
        },
      ],
      engine,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toBe("Rust toolchain setup failed.");
  });

  it("executes cargo check and reports failure on non-zero exit", async () => {
    process.env.RUST_SETUP_OUTCOME = "success";
    vi.mocked(exec.exec).mockResolvedValue(1);
    const provider = new RustLanguageProvider();
    const engine = new ExecutionEngine();
    const errors = await provider.run(
      { cwd: originalCwd },
      [
        {
          id: "t",
          toolId: "cargo",
          capability: "autofix",
          executable: "cargo",
          args: ["check"],
          cwd: originalCwd,
          mode: "fix",
        },
      ],
      engine,
    );
    expect(errors).toHaveLength(1);
    expect(exec.exec).toHaveBeenCalledWith("/usr/bin/cargo", ["check"], expect.anything());
  });

  it("reports success when cargo check exits zero", async () => {
    process.env.RUST_SETUP_OUTCOME = "success";
    const provider = new RustLanguageProvider();
    const engine = new ExecutionEngine();
    const errors = await provider.run(
      { cwd: originalCwd },
      [
        {
          id: "t",
          toolId: "cargo",
          capability: "autofix",
          executable: "cargo",
          args: ["check"],
          cwd: originalCwd,
          mode: "fix",
        },
      ],
      engine,
    );
    expect(errors).toEqual([]);
    expect(exec.exec).toHaveBeenCalledWith("/usr/bin/cargo", ["check"], expect.anything());
  });
});
