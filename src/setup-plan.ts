import type { ResolvedEnvironment } from "@/environment-resolver";
import type { ResolvedJavaScriptEnvironment } from "@/javascript-env";
import type { ResolvedPythonEnvironment } from "@/python-env";
import type { ResolvedRustEnvironment } from "@/rust-env";

export interface ToolSetupPlan {
  shouldSetup: boolean;
}

export interface PackageManagerSetupPlan {
  shouldSetup: boolean;
  name: string | null;
  version?: string;
  cache: string | null;
}

export interface EcosystemSetupPlan {
  shouldSetup: boolean;
  runtime: ToolSetupPlan;
  packageManager: PackageManagerSetupPlan;
}

export interface RustSetupPlan {
  shouldSetup: boolean;
  toolchain?: { channel?: string; fileName?: RustToolchainFileName };
}

export type RustToolchainFileName = "rust-toolchain.toml" | "rust-toolchain";

export interface SetupPlan {
  javascript: EcosystemSetupPlan;
  python: EcosystemSetupPlan;
  rust: RustSetupPlan;
}

/**
 * Plans JavaScript setup: resolves both the runtime (Node or Bun) and the package
 * manager (npm, pnpm, bun) in a single place so the downstream action.yml only
 * consumes the plan without re-deriving ecosystem logic.
 */
export function planJavaScriptSetup(js: ResolvedJavaScriptEnvironment): EcosystemSetupPlan {
  const runtimeName = js.runtime.name;
  const pmName = js.packageManager.name;

  const runtime: ToolSetupPlan =
    runtimeName === "node"
      ? { shouldSetup: js.detected && pmName !== "pnpm" }
      : { shouldSetup: js.detected && pmName === "bun" };

  const packageManager: PackageManagerSetupPlan =
    pmName === "npm"
      ? {
          shouldSetup: js.detected,
          name: "npm",
          version: js.packageManager.version,
          cache: js.detected ? "npm" : null,
        }
      : pmName === "pnpm"
        ? {
            shouldSetup: js.detected,
            name: "pnpm",
            version: js.packageManager.version,
            cache: js.detected ? "pnpm" : null,
          }
        : {
            shouldSetup: js.detected,
            name: "bun",
            version: js.packageManager.version,
            cache: js.detected ? null : null,
          };

  return {
    shouldSetup: js.detected,
    runtime,
    packageManager,
  };
}

/**
 * Plans Python setup: provision Python whenever a Python project or source is detected.
 * The package manager (uv or pip) determines which downstream setup action to run.
 */
export function planPythonSetup(python: ResolvedPythonEnvironment): EcosystemSetupPlan {
  const shouldSetup = python.detected;
  const packageManager: PackageManagerSetupPlan = python.packageManager
    ? {
        shouldSetup,
        name: python.packageManager.name,
        cache: python.packageManager.name === "uv" ? "uv" : null,
      }
    : { shouldSetup: false, name: null, cache: null };

  return {
    shouldSetup,
    runtime: { shouldSetup },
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
    toolchain: rust.toolchain
      ? { channel: rust.toolchain.channel, fileName: rust.toolchain.fileName }
      : undefined,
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
    javascript: planJavaScriptSetup(env.javascript),
    python: planPythonSetup(env.python),
    rust: planRustSetup(env.rust),
  };
}
