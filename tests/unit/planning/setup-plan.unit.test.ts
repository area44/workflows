/**
 * Unit tests for setup plan derivation (`src/setup-plan.ts`).
 *
 * `createSetupPlan` is a pure, deterministic transform: no filesystem, no
 * GitHub Actions side effects, no detection logic. These tests pass plain
 * `ResolvedEnvironment` objects and assert the derived `SetupPlan`.
 */
import { describe, expect, it } from "vitest";

import type { ResolvedEnvironment } from "@/environment-resolver";

import { createSetupPlan } from "@/setup-plan";

function env(overrides: {
  js?: { detected: boolean; runtime: "node" | "bun"; packageManager: "npm" | "pnpm" | "bun" };
  python?: {
    detected: boolean;
    packageManager: { name: string; installCommands: string[]; execPrefix: string } | null;
  };
  rust?: { detected: boolean; hasProject: boolean };
}): ResolvedEnvironment {
  return {
    javascript: {
      detected: overrides.js?.detected ?? false,
      runtime: { name: (overrides.js?.runtime ?? "node") as "node" | "bun" },
      packageManager: { name: (overrides.js?.packageManager ?? "npm") as "npm" | "pnpm" | "bun" },
    },
    python: {
      detected: overrides.python?.detected ?? false,
      hasSource: false,
      packageManager: overrides.python?.packageManager
        ? {
            ...overrides.python.packageManager,
            name: overrides.python.packageManager.name as "uv" | "pip",
            installCommands: [],
          }
        : null,
    },
    rust: {
      detected: overrides.rust?.detected ?? false,
      hasSource: false,
      hasProject: overrides.rust?.hasProject ?? false,
      isWorkspace: false,
    },
  };
}

describe("createSetupPlan — JavaScript", () => {
  it("plans runtime setup for node when not pnpm", () => {
    const plan = createSetupPlan(
      env({ js: { detected: true, runtime: "node", packageManager: "npm" } }),
    );
    expect(plan.javascript.runtime.shouldSetup).toBe(true);
    expect(plan.javascript.packageManager.name).toBe("npm");
    expect(plan.javascript.packageManager.cache).toBe("npm");
  });

  it("skips runtime setup for node when pnpm (pnpm/setup provisions runtime)", () => {
    const plan = createSetupPlan(
      env({ js: { detected: true, runtime: "node", packageManager: "pnpm" } }),
    );
    expect(plan.javascript.runtime.shouldSetup).toBe(false);
    expect(plan.javascript.packageManager.name).toBe("pnpm");
    expect(plan.javascript.packageManager.cache).toBe("pnpm");
  });

  it("plans runtime setup for bun only when package manager is bun", () => {
    const plan = createSetupPlan(
      env({ js: { detected: true, runtime: "bun", packageManager: "bun" } }),
    );
    expect(plan.javascript.runtime.shouldSetup).toBe(true);
    expect(plan.javascript.packageManager.name).toBe("bun");
  });

  it("plans no JS setup when not detected", () => {
    const plan = createSetupPlan(
      env({ js: { detected: false, runtime: "node", packageManager: "npm" } }),
    );
    expect(plan.javascript.shouldSetup).toBe(false);
    expect(plan.javascript.runtime.shouldSetup).toBe(false);
    expect(plan.javascript.packageManager.shouldSetup).toBe(false);
  });
});

describe("createSetupPlan — Python", () => {
  it("plans Python setup when detected with uv", () => {
    const plan = createSetupPlan(
      env({
        python: {
          detected: true,
          packageManager: { name: "uv" as "uv" | "pip", installCommands: [], execPrefix: "" },
        },
      }),
    );
    expect(plan.python.shouldSetup).toBe(true);
    expect(plan.python.packageManager.name).toBe("uv");
    expect(plan.python.packageManager.cache).toBe("uv");
  });

  it("plans Python setup when detected with pip", () => {
    const plan = createSetupPlan(
      env({
        python: {
          detected: true,
          packageManager: { name: "pip" as "uv" | "pip", installCommands: [], execPrefix: "" },
        },
      }),
    );
    expect(plan.python.shouldSetup).toBe(true);
    expect(plan.python.packageManager.name).toBe("pip");
    expect(plan.python.packageManager.cache).toBeNull();
  });

  it("plans no Python setup when not detected", () => {
    const plan = createSetupPlan(env({ python: { detected: false, packageManager: null } }));
    expect(plan.python.shouldSetup).toBe(false);
    expect(plan.python.packageManager.shouldSetup).toBe(false);
  });
});

describe("createSetupPlan — Rust", () => {
  it("plans Rust setup only when a Cargo project exists (source alone is not enough)", () => {
    const plan = createSetupPlan(env({ rust: { detected: true, hasProject: true } }));
    expect(plan.rust.shouldSetup).toBe(true);
  });

  it("skips Rust setup when Rust source exists but no Cargo project", () => {
    const plan = createSetupPlan(env({ rust: { detected: true, hasProject: false } }));
    expect(plan.rust.shouldSetup).toBe(false);
  });

  it("skips Rust setup when nothing detected", () => {
    const plan = createSetupPlan(env({ rust: { detected: false, hasProject: false } }));
    expect(plan.rust.shouldSetup).toBe(false);
  });
});

describe("createSetupPlan — purity and consistency", () => {
  it("is deterministic: same input yields same output", () => {
    const e = env({
      js: { detected: true, runtime: "bun", packageManager: "bun" },
      python: {
        detected: true,
        packageManager: { name: "uv" as "uv" | "pip", installCommands: [], execPrefix: "" },
      },
      rust: { detected: true, hasProject: true },
    });
    expect(createSetupPlan(e)).toEqual(createSetupPlan(e));
  });

  it("derives plan from environment without side effects", () => {
    const e = env({ js: { detected: true, runtime: "node", packageManager: "npm" } });
    const before = createSetupPlan(e);
    // Mutating the input after the first call must not change the prior result.
    e.javascript.detected = false;
    expect(createSetupPlan(e)).not.toEqual(before);
    expect(before.javascript.shouldSetup).toBe(true);
  });
});
