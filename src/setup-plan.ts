import type { ResolvedEnvironment } from "@/environment-resolver";
import type { ResolvedJavaScriptEnvironment } from "@/javascript-env";
import type { ResolvedPythonEnvironment } from "@/python-env";
import type { ResolvedRustEnvironment } from "@/rust-env";

export interface NodeSetupPlan {
  shouldSetup: boolean;
  cache: string;
}

export interface BunSetupPlan {
  shouldSetup: boolean;
}

export interface PnpmSetupPlan {
  shouldSetup: boolean;
}

export interface PythonSetupPlan {
  shouldSetup: boolean;
  packageManager: "uv" | "pip" | null;
}

export interface RustSetupPlan {
  shouldSetup: boolean;
}

export interface SetupPlan {
  node: NodeSetupPlan;
  bun: BunSetupPlan;
  pnpm: PnpmSetupPlan;
  python: PythonSetupPlan;
  rust: RustSetupPlan;
}

export function planNodeSetup(js: ResolvedJavaScriptEnvironment): NodeSetupPlan {
  const shouldSetup =
    js.detected && js.packageManager.name !== "pnpm" && js.runtime.name === "node";
  return {
    shouldSetup,
    cache: js.detected && js.packageManager.name === "npm" ? "npm" : "",
  };
}

export function planBunSetup(js: ResolvedJavaScriptEnvironment): BunSetupPlan {
  const shouldSetup = js.detected && js.packageManager.name !== "pnpm" && js.runtime.name === "bun";
  return {
    shouldSetup,
  };
}

export function planPnpmSetup(js: ResolvedJavaScriptEnvironment): PnpmSetupPlan {
  const shouldSetup = js.detected && js.packageManager.name === "pnpm";
  return {
    shouldSetup,
  };
}

/**
 * Plans Python setup: provision Python whenever a Python project or source is detected.
 * The package manager (uv or pip) determines which downstream setup action to run.
 */
export function planPythonSetup(python: ResolvedPythonEnvironment): PythonSetupPlan {
  const shouldSetup = python.detected;
  const packageManager = python.packageManager ? python.packageManager.name : null;
  return {
    shouldSetup,
    packageManager,
  };
}

/**
 * Plans Rust setup: only provision the Rust toolchain when a Rust/Cargo project is actually
 * detected (source alone without a Cargo.toml manifest is not a provisionable project).
 * Respects the project's declared toolchain (channel is carried on the resolved environment
 * and applied by the downstream setup-rust step).
 */
export function planRustSetup(rust: ResolvedRustEnvironment): RustSetupPlan {
  return {
    shouldSetup: rust.detected && rust.hasProject,
  };
}

/**
 * Pure, deterministic function that constructs a complete SetupPlan from a ResolvedEnvironment.
 *
 * Requirements:
 * - Has no filesystem access.
 * - Has no GitHub Actions side effects.
 * - Does not perform environment detection.
 * - Does not duplicate logic already owned by environment resolvers.
 */
export function createSetupPlan(env: ResolvedEnvironment): SetupPlan {
  return {
    node: planNodeSetup(env.javascript),
    bun: planBunSetup(env.javascript),
    pnpm: planPnpmSetup(env.javascript),
    python: planPythonSetup(env.python),
    rust: planRustSetup(env.rust),
  };
}
