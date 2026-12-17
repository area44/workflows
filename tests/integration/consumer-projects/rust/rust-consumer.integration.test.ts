import { createScenario, cleanupScenarios, presets } from "@tests/helpers/scenario";
/**
 * Integration tests for Rust consumer projects.
 *
 * Generates real consumer projects via the shared scenario factory
 * (`tests/helpers/scenario`) and executes the real Rust environment resolution
 * against them. Validates:
 * - Detected environment (Cargo project, source, toolchain)
 * - Workspace detection
 * - Toolchain file resolution (rust-toolchain.toml vs rust-toolchain)
 *
 * No composite actions or real `cargo` invocations here; those live in tests/e2e/.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveRustEnvironment } from "@/rust-env";

let createdDirs: string[] = [];

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  for (const dir of createdDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  createdDirs = [];
  cleanupScenarios();
});

describe("Rust consumer project integration", () => {
  it("basic Rust Cargo project is detected with source and project", () => {
    const dir = createScenario(presets.rustBasic());
    createdDirs.push(dir);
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

  it("rust-toolchain.toml resolves channel and fileName", () => {
    const dir = createScenario(
      presets.rustBasic({ rustToolchain: "stable", rustToolchainFile: "toml" }),
    );
    createdDirs.push(dir);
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

  it("plain rust-toolchain file resolves fileName", () => {
    const dir = createScenario(
      presets.rustBasic({ rustToolchain: "nightly-2024-01-01", rustToolchainFile: "plain" }),
    );
    createdDirs.push(dir);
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

  it("source-only Rust (no Cargo.toml) reports hasSource but not hasProject", () => {
    const dir = createScenario(
      presets.rustBasic({
        files: {
          "Cargo.toml": "",
          "src/main.rs": "fn main() {}\n",
        },
      }),
    );
    createdDirs.push(dir);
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
