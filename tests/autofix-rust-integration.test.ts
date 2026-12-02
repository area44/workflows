import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { CargoAdapter } from "@/autofix/adapters/rust/cargo";
import { ExecutionEngine } from "@/autofix/engine";
import { RustLanguageProvider } from "@/autofix/providers/rust";

const originalCwd = process.cwd();

beforeEach(() => {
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rust-cargo-integ-"));
  (globalThis as unknown as { __kiloTempDirs?: string[] }).__kiloTempDirs = [
    ...((globalThis as unknown as { __kiloTempDirs?: string[] }).__kiloTempDirs ?? []),
    dir,
  ];
  return dir;
}

function writeFile(dir: string, name: string, content: string): void {
  fs.writeFileSync(path.join(dir, name), content, "utf8");
}

function readLockfile(dir: string): string | null {
  const lockPath = path.join(dir, "Cargo.lock");
  return fs.existsSync(lockPath) ? fs.readFileSync(lockPath, "utf8") : null;
}

async function runCargoTasks(
  dir: string,
  toml: string,
): Promise<{ errors: Error[]; lockfile: string | null }> {
  fs.writeFileSync(path.join(dir, "Cargo.toml"), toml, "utf8");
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

describe.skipIf(!CARGO_AVAILABLE)("Cargo integration (real `cargo check`)", () => {
  it("creates Cargo.lock via cargo check when missing", async () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      writeFile(
        dir,
        "Cargo.toml",
        '[package]\nname = "integ-demo"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      const { errors, lockfile } = await runCargoTasks(
        dir,
        fs.readFileSync(path.join(dir, "Cargo.toml"), "utf8"),
      );
      expect(errors).toEqual([]);
      expect(lockfile).not.toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reconciles Cargo.lock when a dependency is added then removed", async () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");

      const base =
        '[package]\nname = "integ-demo"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n';
      const { lockfile: lockBase } = await runCargoTasks(dir, base);

      const withRand =
        '[package]\nname = "integ-demo"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nrand = "0.8"\n';
      const { lockfile: lockWithRand } = await runCargoTasks(dir, withRand);
      expect(lockWithRand).toContain('name = "rand"');

      // After removing the dependency, `rand` must disappear and unrelated dependencies
      // must keep their locked versions. The resulting lockfile should match the base.
      const { lockfile: lockAfterRemove } = await runCargoTasks(dir, base);
      expect(lockAfterRemove).not.toContain('name = "rand"');
      expect(lockAfterRemove).toBe(lockBase);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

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

      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: root }, "fix");
      expect(tasks.map((t) => t.cwd).sort()).toEqual([aDir, bDir]);
      // Unique task ids: the planner must not dedupe the two projects into one.
      expect(tasks.map((t) => t.id).sort()).toEqual([`cargo-check:${aDir}`, `cargo-check:${bDir}`]);
      for (const task of tasks) {
        expect(task.args).toEqual(["check"]);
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

      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: root }, "fix");
      expect(tasks.map((t) => t.cwd).sort()).toEqual([path.join(root, "tools"), root]);
      expect(tasks.map((t) => t.id).sort()).toEqual([
        `cargo-check:${root}`,
        `cargo-check:${path.join(root, "tools")}`,
      ]);
      for (const task of tasks) {
        expect(task.args).toEqual(["check"]);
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

      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: memberDir }, "fix");
      expect(tasks).toHaveLength(1);
      expect(tasks[0].cwd).toBe(wsDir);
      expect(tasks[0].args).toEqual(["check"]);
    } finally {
      fs.rmSync(wsDir, { recursive: true, force: true });
    }
  });

  it("reports failure when Cargo.toml is invalid", async () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFile(dir, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
      fs.writeFileSync(path.join(dir, "Cargo.toml"), "[[invalid toml\n", "utf8");
      const adapter = new CargoAdapter();
      const tasks = await adapter.plan({ cwd: dir }, "fix");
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
      const good = '[package]\nname = "integ-demo"\nversion = "0.1.0"\nedition = "2021"\n';
      const { lockfile: lockGood } = await runCargoTasks(dir, good);
      expect(lockGood).not.toBeNull();

      const { errors } = await runCargoTasks(dir, "[[broken toml\n");
      expect(errors.length).toBeGreaterThan(0);
      expect(fs.existsSync(path.join(dir, "Cargo.lock"))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
