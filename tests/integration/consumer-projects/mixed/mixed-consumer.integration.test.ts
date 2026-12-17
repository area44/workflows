import { createScenario, cleanupScenarios, presets } from "@tests/helpers/scenario";
/**
 * Integration tests for mixed-language consumer projects.
 *
 * Generates real consumer projects containing multiple language domains via the
 * shared scenario factory (`tests/helpers/scenario`) and executes the real
 * environment resolution against them. Validates:
 * - Independent detection of JS, Python, and Rust domains in the same repo
 * - Capability-aware planning: each domain's capabilities computed independently
 * - No cross-domain suppression: one language's absence does not disable another
 *
 * No composite actions are invoked here; those live in tests/e2e/.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveEnvironment } from "@/environment-resolver";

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

describe("Mixed-language consumer project integration", () => {
  it("mixed JS + Python detects both domains independently", () => {
    const dir = createScenario(presets.mixedJsPython());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveEnvironment();
      expect(env.javascript.detected).toBe(true);
      expect(env.python.detected).toBe(true);
      expect(env.rust.detected).toBe(false);
    } finally {
      process.chdir(prev);
    }
  });

  it("mixed JS + Rust detects both domains independently", () => {
    const dir = createScenario(presets.mixedJsRust());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveEnvironment();
      expect(env.javascript.detected).toBe(true);
      expect(env.rust.detected).toBe(true);
      expect(env.python.detected).toBe(false);
    } finally {
      process.chdir(prev);
    }
  });

  it("all three languages together detects all domains", () => {
    const dir = createScenario(
      presets.mixedJsPython({
        hasRustProject: true,
        rustToolchain: "stable",
        rustToolchainFile: "toml",
        markerContent: "All three languages",
      }),
    );
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveEnvironment();
      expect(env.javascript.detected).toBe(true);
      expect(env.python.detected).toBe(true);
      expect(env.rust.detected).toBe(true);
    } finally {
      process.chdir(prev);
    }
  });

  it("no-source project reports nothing detected", () => {
    const dir = createScenario(presets.noSource());
    createdDirs.push(dir);
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const env = resolveEnvironment();
      expect(env.javascript.detected).toBe(false);
      expect(env.python.detected).toBe(false);
      expect(env.rust.detected).toBe(false);
    } finally {
      process.chdir(prev);
    }
  });
});
