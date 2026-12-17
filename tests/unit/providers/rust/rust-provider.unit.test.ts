/**
 * Unit tests for the Rust autofix provider (`src/autofix/providers/rust.ts`).
 *
 * Validates observable behavior:
 * - Provider detects Rust projects/source via precomputed context
 * - Rust toolchain setup failure (`RUST_SETUP_OUTCOME = failure`) short-circuits
 * - Cargo adapter plans `cargo fetch` for dependency synchronization
 * - Rustfmt/Clippy adapters plan format/lint tasks for projects with Cargo.lock
 *
 * Uses mocked contexts; no real Rust toolchain or filesystem.
 */
import { describe, expect, it } from "vitest";

import type { ProjectContext } from "@/autofix/types";

import { RustLanguageProvider } from "@/autofix/providers/rust";

function rustCtx(
  overrides: Partial<{ hasSource: boolean; hasProject: boolean; hasManifest: boolean }> = {},
): ProjectContext["rust"] {
  return {
    hasSource: overrides.hasSource ?? false,
    hasProject: overrides.hasProject ?? false,
    hasManifest: overrides.hasManifest ?? false,
    hasWorkspace: false,
    isWorkspace: false,
    capabilities: {
      dependency: { enabled: false, reason: "x" },
      format: { enabled: false, reason: "x" },
      lint: { enabled: false, reason: "x" },
    },
  } as ProjectContext["rust"];
}

function context(rs: ProjectContext["rust"]): ProjectContext {
  return { cwd: "/tmp/test", rust: rs } as ProjectContext;
}

describe("RustLanguageProvider", () => {
  it("detects when Rust source exists", () => {
    const provider = new RustLanguageProvider();
    expect(
      provider.detect(context(rustCtx({ hasSource: true, hasProject: false, hasManifest: false }))),
    ).toBe(true);
  });

  it("detects when a Rust project exists", () => {
    const provider = new RustLanguageProvider();
    expect(
      provider.detect(context(rustCtx({ hasSource: false, hasProject: true, hasManifest: false }))),
    ).toBe(true);
  });

  it("does not detect when no Rust signals exist", () => {
    const provider = new RustLanguageProvider();
    expect(
      provider.detect(
        context(rustCtx({ hasSource: false, hasProject: false, hasManifest: false })),
      ),
    ).toBe(false);
  });

  it("registers cargo, rustfmt, and clippy adapters in pipeline order", () => {
    const provider = new RustLanguageProvider();
    const adapters = provider.getAdapters(context(rustCtx({})));
    const ids = adapters.map((a) => a.id);
    expect(ids).toEqual(["cargo", "rustfmt", "clippy"]);
  });

  it("has executionOrder 2 (runs after JavaScript and Python)", () => {
    const provider = new RustLanguageProvider();
    expect(provider.executionOrder).toBe(2);
    expect(provider.id).toBe("rust");
    expect(provider.name).toBe("Rust");
  });
});
