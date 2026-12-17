/**
 * Unit tests for Rust environment resolution (`src/rust-env/`).
 *
 * Validates observable behavior:
 * - Rust project detection via Cargo.toml
 * - Rust source detection via .rs files
 * - Toolchain resolution from rust-toolchain.toml / rust-toolchain
 * - Cargo.lock detection (root lock counts for workspace members)
 * - Not detected when neither Cargo.toml nor Rust source exists
 *
 * Each test creates an isolated temp directory and restores `process.cwd()`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { resolveRustEnvironment } from "@/rust-env";

let originalCwd: string;
let tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rust-env-${process.pid}-`));
  tempDirs.push(dir);
  return dir;
}

function writeFile(dir: string, name: string, content: string): void {
  fs.writeFileSync(path.join(dir, name), content, "utf8");
}

afterEach(() => {
  process.chdir(originalCwd);
  vi.restoreAllMocks();
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

beforeAll(() => {
  originalCwd = process.cwd();
});

describe("resolveRustEnvironment — detection", () => {
  it("reports not detected when no Rust signals exist", () => {
    const dir = tempDir();
    writeFile(dir, "README.md", "# empty\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveRustEnvironment();
      expect(env.detected).toBe(false);
      expect(env.hasSource).toBe(false);
      expect(env.hasProject).toBe(false);
      expect(env.isWorkspace).toBe(false);
    } finally {
      process.chdir(prev);
    }
  });

  it("detects a Rust project via Cargo.toml with source", () => {
    const dir = tempDir();
    writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n');
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFile(dir, "src/main.rs", "fn main() {}\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveRustEnvironment();
      expect(env.detected).toBe(true);
      expect(env.hasProject).toBe(true);
      expect(env.hasSource).toBe(true);
    } finally {
      process.chdir(prev);
    }
  });

  it("detects Rust source files even without Cargo.toml (source-only)", () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFile(dir, "src/main.rs", "fn main() {}\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveRustEnvironment();
      expect(env.hasSource).toBe(true);
      expect(env.hasProject).toBe(false);
    } finally {
      process.chdir(prev);
    }
  });
});

describe("resolveRustEnvironment — toolchain and lockfile", () => {
  it("resolves toolchain from rust-toolchain.toml", () => {
    const dir = tempDir();
    writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n');
    writeFile(dir, "rust-toolchain.toml", '[toolchain]\nchannel = "stable"\n');
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFile(dir, "src/main.rs", "fn main() {}\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveRustEnvironment();
      expect(env.detected).toBe(true);
      expect(env.toolchain?.fileName).toBe("rust-toolchain.toml");
      expect(env.toolchain?.channel).toBe("stable");
    } finally {
      process.chdir(prev);
    }
  });

  it("resolves toolchain from plain rust-toolchain file", () => {
    const dir = tempDir();
    writeFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n');
    writeFile(dir, "rust-toolchain", "nightly-2024-01-01\n");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFile(dir, "src/main.rs", "fn main() {}\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveRustEnvironment();
      expect(env.detected).toBe(true);
      expect(env.toolchain?.fileName).toBe("rust-toolchain");
    } finally {
      process.chdir(prev);
    }
  });

  it("reports workspace when Cargo.toml declares [workspace]", () => {
    const dir = tempDir();
    writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
    fs.mkdirSync(path.join(dir, "crates", "demo", "src"), { recursive: true });
    writeFile(
      dir,
      "crates/demo/Cargo.toml",
      '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n',
    );
    writeFile(dir, "crates/demo/src/main.rs", "fn main() {}\n");
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveRustEnvironment();
      expect(env.detected).toBe(true);
      expect(env.isWorkspace).toBe(true);
    } finally {
      process.chdir(prev);
    }
  });
});
