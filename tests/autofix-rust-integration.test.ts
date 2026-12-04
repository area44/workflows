import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { CargoAdapter } from "@/autofix/adapters/rust/cargo";
import { disabledCapabilities } from "@/autofix/capabilities";
import { ExecutionEngine } from "@/autofix/engine";
import { planExecution } from "@/autofix/planner/index";
import { RustLanguageProvider } from "@/autofix/providers/rust";
import { defaultRegistry } from "@/autofix/registry";
import { inspectRustProject } from "@/rust-env";

const originalCwd = process.cwd();

beforeEach(() => {
  process.chdir(originalCwd);
});

afterEach(() => {
  process.chdir(originalCwd);
});

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rust-cargo-integ-"));
}

function writeFile(dir: string, name: string, content: string): void {
  fs.writeFileSync(path.join(dir, name), content, "utf8");
}

function readLockfile(dir: string): string | null {
  const lockPath = path.join(dir, "Cargo.lock");
  return fs.existsSync(lockPath) ? fs.readFileSync(lockPath, "utf8") : null;
}

function cargoFetchSync(dir: string): { ok: boolean; error: string | null } {
  try {
    execSync("cargo fetch", { cwd: dir, stdio: "pipe", windowsHide: true });
    return { ok: true, error: null };
  } catch (error) {
    return { ok: false, error: String((error as Error).message) };
  }
}

async function runCargoTasks(dir: string): Promise<{ errors: Error[]; lockfile: string | null }> {
  const adapter = new CargoAdapter();
  const tasks = await adapter.plan({ cwd: dir }, "fix");
  const engine = new ExecutionEngine();
  const errors = await new RustLanguageProvider().run({ cwd: dir }, tasks, engine);
  return { errors, lockfile: readLockfile(dir) };
}

function cargoAvailableSync(): boolean {
  try {
    execSync("cargo --version", { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

const CARGO_AVAILABLE = cargoAvailableSync();

describe.skipIf(!CARGO_AVAILABLE)("Cargo integration (real `cargo fetch`)", () => {
  it("does not synchronize when Cargo.lock is missing (no auto-creation)", async () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      writeFile(
        dir,
        "Cargo.toml",
        '[package]\nname = "integ-demo"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      const { errors } = await runCargoTasks(dir);
      expect(errors).toEqual([]);
      expect(readLockfile(dir)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates Cargo.lock via a direct `cargo fetch`, then Autofix reconciles it", async () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      writeFile(
        dir,
        "Cargo.toml",
        '[package]\nname = "integ-demo"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      // The test harness creates the lockfile directly; Autofix itself does not auto-create.
      expect(cargoFetchSync(dir).ok).toBe(true);
      expect(readLockfile(dir)).not.toBeNull();

      const { errors, lockfile } = await runCargoTasks(dir);
      expect(errors).toEqual([]);
      expect(lockfile).not.toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);

  it("reconciles Cargo.lock when a dependency is added then removed", async () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");

      const base =
        '[package]\nname = "integ-demo"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n';
      fs.writeFileSync(path.join(dir, "Cargo.toml"), base, "utf8");
      expect(cargoFetchSync(dir).ok).toBe(true);
      const lockBase = readLockfile(dir);
      expect(lockBase).not.toBeNull();

      const withRand =
        '[package]\nname = "integ-demo"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nrand = "0.8"\n';
      fs.writeFileSync(path.join(dir, "Cargo.toml"), withRand, "utf8");
      const { errors: errs1, lockfile: lockWithRand } = await runCargoTasks(dir);
      expect(errs1).toEqual([]);
      expect(lockWithRand).toContain('name = "rand"');

      // After removing the dependency, `rand` must disappear and unrelated dependencies
      // must keep their locked versions. The resulting lockfile should match the base.
      fs.writeFileSync(path.join(dir, "Cargo.toml"), base, "utf8");
      const { errors: errs2, lockfile: lockAfterRemove } = await runCargoTasks(dir);
      expect(errs2).toEqual([]);
      expect(lockAfterRemove).not.toContain('name = "rand"');
      expect(lockAfterRemove).toBe(lockBase);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);

  it("runs once per independent project in a monorepo (not per workspace member)", async () => {
    const root = makeTempDir();
    try {
      const aDir = path.join(root, "backend-a");
      const bDir = path.join(root, "backend-b");
      fs.mkdirSync(aDir, { recursive: true });
      fs.mkdirSync(bDir, { recursive: true });
      fs.mkdirSync(path.join(aDir, "src"), { recursive: true });
      fs.mkdirSync(path.join(bDir, "src"), { recursive: true });
      writeFile(aDir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      writeFile(bDir, "src/lib.rs", "pub fn sub(a: i32, b: i32) -> i32 { a - b }\n");
      writeFile(
        aDir,
        "Cargo.toml",
        '[package]\nname = "backend-a"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      writeFile(
        bDir,
        "Cargo.toml",
        '[package]\nname = "backend-b"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      expect(cargoFetchSync(aDir).ok).toBe(true);
      expect(cargoFetchSync(bDir).ok).toBe(true);

      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: root }, "fix");
      expect(tasks.map((t) => t.cwd).sort()).toEqual([aDir, bDir]);
      // Unique task ids: the planner must not dedupe the two projects into one.
      expect(tasks.map((t) => t.id).sort()).toEqual([`cargo-fetch:${aDir}`, `cargo-fetch:${bDir}`]);
      for (const task of tasks) {
        expect(task.args).toEqual(["fetch"]);
        expect(task.args).not.toContain("update");
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("finds an independent Cargo project nested under a standalone root project", async () => {
    const root = makeTempDir();
    try {
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      fs.mkdirSync(path.join(root, "tools"), { recursive: true });
      fs.mkdirSync(path.join(root, "tools", "src"), { recursive: true });
      writeFile(root, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      writeFile(root, "tools/src/lib.rs", "pub fn sub(a: i32, b: i32) -> i32 { a - b }\n");
      writeFile(
        root,
        "Cargo.toml",
        '[package]\nname = "root-pkg"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      writeFile(
        path.join(root, "tools"),
        "Cargo.toml",
        '[package]\nname = "tools-pkg"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      expect(cargoFetchSync(root).ok).toBe(true);
      expect(cargoFetchSync(path.join(root, "tools")).ok).toBe(true);

      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: root }, "fix");
      expect(tasks.map((t) => t.cwd).sort()).toEqual([path.join(root, "tools"), root].sort());
      expect(tasks.map((t) => t.id).sort()).toEqual([
        `cargo-fetch:${root}`,
        `cargo-fetch:${path.join(root, "tools")}`,
      ]);
      for (const task of tasks) {
        expect(task.args).toEqual(["fetch"]);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("synchronizes workspace root once plus an independent project outside members", async () => {
    const root = makeTempDir();
    try {
      const memberDir = path.join(root, "crates", "app");
      const standaloneDir = path.join(root, "tools", "standalone");
      fs.mkdirSync(memberDir, { recursive: true });
      fs.mkdirSync(path.join(memberDir, "src"), { recursive: true });
      fs.mkdirSync(standaloneDir, { recursive: true });
      fs.mkdirSync(path.join(standaloneDir, "src"), { recursive: true });
      writeFile(memberDir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      writeFile(standaloneDir, "src/lib.rs", "pub fn sub(a: i32, b: i32) -> i32 { a - b }\n");
      writeFile(root, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\nexclude = ["tools/*"]\n');
      writeFile(
        memberDir,
        "Cargo.toml",
        '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      writeFile(
        standaloneDir,
        "Cargo.toml",
        '[package]\nname = "standalone"\nversion = "0.1.0"\nedition = "2021"\n\n[workspace]\n',
      );
      expect(cargoFetchSync(root).ok).toBe(true);
      expect(cargoFetchSync(standaloneDir).ok).toBe(true);

      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: root }, "fix");
      expect(tasks.map((t) => t.cwd).sort()).toEqual([root, standaloneDir]);
      expect(tasks.map((t) => t.id).sort()).toEqual([
        `cargo-fetch:${root}`,
        `cargo-fetch:${standaloneDir}`,
      ]);
      for (const task of tasks) {
        expect(task.args).toEqual(["fetch"]);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("runs once from workspace root for a workspace (not per member)", async () => {
    const wsDir = makeTempDir();
    try {
      const memberDir = path.join(wsDir, "member-a");
      fs.mkdirSync(memberDir, { recursive: true });
      fs.mkdirSync(path.join(memberDir, "src"), { recursive: true });
      writeFile(memberDir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      writeFile(wsDir, "Cargo.toml", '[workspace]\nmembers = ["member-a"]\n');
      writeFile(
        memberDir,
        "Cargo.toml",
        '[package]\nname = "member-a"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      expect(cargoFetchSync(wsDir).ok).toBe(true);

      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: memberDir }, "fix");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].cwd).toBe(wsDir);
      expect(tasks[0].args).toEqual(["fetch"]);
    } finally {
      fs.rmSync(wsDir, { recursive: true, force: true });
    }
  });

  it("reports failure when Cargo.toml is invalid", async () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      writeFile(
        dir,
        "Cargo.toml",
        '[package]\nname = "integ-demo"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      expect(cargoFetchSync(dir).ok).toBe(true);
      expect(readLockfile(dir)).not.toBeNull();
      // Break the manifest; lockfile still exists so Autofix still plans a task.
      fs.writeFileSync(path.join(dir, "Cargo.toml"), "[[invalid toml\n", "utf8");
      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: dir }, "fix");
      expect(tasks).toHaveLength(1);
      const engine = new ExecutionEngine();
      const errors = await new RustLanguageProvider().run({ cwd: dir }, tasks, engine);
      expect(errors.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not delete Cargo.lock after a failed run", async () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      writeFile(
        dir,
        "Cargo.toml",
        '[package]\nname = "integ-demo"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      expect(cargoFetchSync(dir).ok).toBe(true);
      expect(readLockfile(dir)).not.toBeNull();

      const { lockfile: _lockGood } = await runCargoTasks(dir);
      expect(_lockGood).not.toBeNull();
      // Break the manifest; the lockfile must survive a failed run.
      fs.writeFileSync(path.join(dir, "Cargo.toml"), "[[broken toml\n", "utf8");
      const { errors: errs2 } = await runCargoTasks(dir);
      expect(errs2.length).toBeGreaterThan(0);
      expect(fs.existsSync(path.join(dir, "Cargo.lock"))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not synchronize a nested workspace without its own Cargo.lock", async () => {
    const root = makeTempDir();
    try {
      // Outer project with its own Cargo.lock.
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      writeFile(root, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      writeFile(
        root,
        "Cargo.toml",
        '[package]\nname = "outer"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      expect(cargoFetchSync(root).ok).toBe(true);
      expect(readLockfile(root)).not.toBeNull();

      // Nested workspace without Cargo.lock. Must not synchronize even though
      // an ancestor (root) has a Cargo.lock.
      const wsDir = path.join(root, "tools", "workspace");
      const memberDir = path.join(wsDir, "crates", "app");
      fs.mkdirSync(memberDir, { recursive: true });
      fs.mkdirSync(path.join(memberDir, "src"), { recursive: true });
      writeFile(memberDir, "src/lib.rs", "pub fn sub(a: i32, b: i32) -> i32 { a - b }\n");
      writeFile(wsDir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
      writeFile(
        memberDir,
        "Cargo.toml",
        '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n',
      );

      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: memberDir }, "fix");
      expect(tasks).toHaveLength(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("never creates Cargo.lock when the project has none (cargo/clippy lockfile policy)", async () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      writeFile(
        dir,
        "Cargo.toml",
        '[package]\nname = "integ-demo"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      expect(readLockfile(dir)).toBeNull();

      // Plan the full Rust pipeline (cargo + rustfmt + clippy) and run the provider lifecycle.
      const ctx = inspectRustProject(dir);
      const plan = await planExecution(
        defaultRegistry,
        {
          cwd: dir,
          rust: {
            hasSource: true,
            hasProject: true,
            isWorkspace: false,
            inspection: ctx,
            hasManifest: false,
            hasWorkspace: false,
            capabilities: disabledCapabilities(),
          },
        },
        "fix",
      );
      const engine = new ExecutionEngine();
      const errors = await new RustLanguageProvider().run({ cwd: dir }, plan.tasks, engine);

      expect(errors).toEqual([]);
      // No dependency-resolving task (cargo/clippy) may run without a lockfile, so none is created.
      expect(readLockfile(dir)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);
});
