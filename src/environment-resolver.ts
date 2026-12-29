import * as core from "@actions/core";
import path from "node:path";

import {
  isSupportedRuntime,
  resolveJsEnvironment,
  validateRuntimePackageManagerCompatibility,
  type ResolvedJavaScriptEnvironment,
} from "@/javascript-env";
import {
  resolvePythonEnvironment,
  validateInstallCommands,
  type ResolvedPythonEnvironment,
} from "@/python-env";
import { resolveRustEnvironment, type ResolvedRustEnvironment } from "@/rust-env";
import {
  createSetupPlan,
  type EcosystemSetupPlan,
  type PackageManagerSetupPlan,
  type RustSetupPlan,
  type RustToolchainFileName,
  type SetupPlan,
  type ToolSetupPlan,
} from "@/setup-plan";
import { isMain } from "@/utils/is-main";

export type {
  ResolvedJavaScriptEnvironment,
  ResolvedPythonEnvironment,
  ResolvedRustEnvironment,
  EcosystemSetupPlan,
  PackageManagerSetupPlan,
  RustSetupPlan,
  RustToolchainFileName,
  SetupPlan,
  ToolSetupPlan,
};

export { resolveJsEnvironment, resolvePythonEnvironment, resolveRustEnvironment, createSetupPlan };

export interface ResolvedEnvironment {
  javascript: ResolvedJavaScriptEnvironment;
  python: ResolvedPythonEnvironment;
  rust: ResolvedRustEnvironment;
}

function validateJsEnvironment(js: unknown): void {
  if (!js || typeof js !== "object") {
    throw new Error('Invalid environment: missing or invalid "javascript" section');
  }

  const jsObj = js as Record<string, unknown>;

  if (typeof jsObj.detected !== "boolean") {
    throw new Error('Invalid JavaScript environment: "detected" must be a boolean');
  }

  const runtimeObj = jsObj.runtime as Record<string, unknown> | undefined;
  if (!runtimeObj || typeof runtimeObj !== "object") {
    throw new Error('Invalid JavaScript environment: "runtime" must be an object');
  }

  const runtimeName = runtimeObj.name;
  if (typeof runtimeName !== "string" || !isSupportedRuntime(runtimeName)) {
    throw new Error(`Invalid resolved runtime: "${String(runtimeName)}"`);
  }

  const pmObj = jsObj.packageManager as Record<string, unknown> | undefined;
  if (!pmObj || typeof pmObj !== "object" || typeof pmObj.name !== "string" || !pmObj.name) {
    throw new Error("Invalid resolved package manager");
  }

  if (jsObj.toolchain !== undefined && jsObj.toolchain !== "vite-plus") {
    const val =
      typeof jsObj.toolchain === "string" ? jsObj.toolchain : JSON.stringify(jsObj.toolchain);
    throw new Error(`Invalid resolved toolchain: "${val}"`);
  }

  validateRuntimePackageManagerCompatibility(runtimeName, pmObj.name);
}

function validatePmInfoFields(pmObj: Record<string, unknown>): void {
  if (pmObj.name !== "uv" && pmObj.name !== "pip") {
    throw new Error(`Invalid Python environment: pmInfo name must be "uv" or "pip"`);
  }
  if (typeof pmObj.execPrefix !== "string") {
    throw new Error('Invalid Python environment: "pmInfo.execPrefix" must be a string');
  }
  const optionalStrings = ["lockfile", "configFile", "lockCommand", "syncCommand"];
  for (const field of optionalStrings) {
    if (pmObj[field] !== undefined && typeof pmObj[field] !== "string") {
      throw new Error(`Invalid Python environment: "pmInfo.${field}" must be a string`);
    }
  }
  if (pmObj.isStandalone !== undefined && typeof pmObj.isStandalone !== "boolean") {
    throw new Error('Invalid Python environment: "pmInfo.isStandalone" must be a boolean');
  }
}

function validatePmInfoStandalone(pmObj: Record<string, unknown>): void {
  if (pmObj.isStandalone === true) {
    const installCmds = pmObj.installCommands as unknown[];
    if (installCmds.length > 0) {
      throw new Error(
        'Invalid Python environment: standalone "pmInfo" must have empty installCommands array',
      );
    }
    if (pmObj.lockfile !== undefined || pmObj.configFile !== undefined) {
      throw new Error(
        'Invalid Python environment: standalone "pmInfo" cannot specify lockfile or configFile',
      );
    }
  }
}

function validateUvPmInfoInvariants(pmObj: Record<string, unknown>): void {
  if (pmObj.name === "uv") {
    if (pmObj.lockfile !== undefined && pmObj.lockfile !== "uv.lock") {
      throw new Error(
        'Invalid Python environment: UV lockfile name must be "uv.lock" when present',
      );
    }
    if (pmObj.lockfile === "uv.lock" && pmObj.configFile !== "pyproject.toml") {
      throw new Error(
        'Invalid Python environment: UV lockfile requires configFile "pyproject.toml"',
      );
    }
  }
}

function validatePythonPmInfo(pmInfo: unknown): void {
  if (!pmInfo || typeof pmInfo !== "object" || Array.isArray(pmInfo)) {
    throw new Error('Invalid Python environment: "pmInfo" must be an object when present');
  }
  const pmObj = pmInfo as Record<string, unknown>;
  validatePmInfoFields(pmObj);

  if (!("installCommands" in pmObj) || pmObj.installCommands === undefined) {
    throw new Error('Invalid Python environment: "pmInfo.installCommands" must be an array');
  }
  validateInstallCommands(pmObj.installCommands);
  validatePmInfoStandalone(pmObj);
  validateUvPmInfoInvariants(pmObj);
}

function validateNoPythonSourceEnv(pyObj: Record<string, unknown>): void {
  if (pyObj.packageManager !== null) {
    throw new Error(
      'Invalid Python environment: "packageManager" must be null when detected is false',
    );
  }
}

function validatePythonEnvironment(python: unknown): void {
  if (!python || typeof python !== "object") {
    throw new Error('Invalid environment: missing or invalid "python" section');
  }

  const pyObj = python as Record<string, unknown>;

  if (typeof pyObj.detected !== "boolean") {
    throw new Error('Invalid Python environment: "detected" must be a boolean');
  }
  if (!("packageManager" in pyObj) || pyObj.packageManager === undefined) {
    throw new Error('Invalid Python environment: "packageManager" property is required');
  }

  if (!pyObj.detected) {
    validateNoPythonSourceEnv(pyObj);
  } else {
    if (pyObj.packageManager === null) {
      throw new Error(
        'Invalid Python environment: "packageManager" cannot be null when detected is true',
      );
    }
    validatePythonPmInfo(pyObj.packageManager);
  }
}

function validateRustToolchain(toolchain: unknown): void {
  if (toolchain === undefined) {
    return;
  }
  if (!toolchain || typeof toolchain !== "object" || Array.isArray(toolchain)) {
    throw new Error('Invalid Rust environment: "toolchain" must be an object when present');
  }
  const tc = toolchain as Record<string, unknown>;
  if (typeof tc.path !== "string" || !tc.path) {
    throw new Error('Invalid Rust environment: "toolchain.path" must be a non-empty string');
  }
  if (tc.fileName !== "rust-toolchain.toml" && tc.fileName !== "rust-toolchain") {
    throw new Error(
      'Invalid Rust environment: "toolchain.fileName" must be "rust-toolchain.toml" or "rust-toolchain"',
    );
  }
  if (tc.channel !== undefined && typeof tc.channel !== "string") {
    throw new Error('Invalid Rust environment: "toolchain.channel" must be a string when present');
  }
}

function validateRustEnvironment(rust: unknown): void {
  if (!rust || typeof rust !== "object") {
    throw new Error('Invalid environment: missing or invalid "rust" section');
  }

  const rustObj = rust as Record<string, unknown>;

  if (typeof rustObj.detected !== "boolean") {
    throw new Error('Invalid Rust environment: "detected" must be a boolean');
  }
  if (typeof rustObj.hasSource !== "boolean") {
    throw new Error('Invalid Rust environment: "hasSource" must be a boolean');
  }
  if (typeof rustObj.hasProject !== "boolean") {
    throw new Error('Invalid Rust environment: "hasProject" must be a boolean');
  }
  if (typeof rustObj.isWorkspace !== "boolean") {
    throw new Error('Invalid Rust environment: "isWorkspace" must be a boolean');
  }

  validateRustToolchain(rustObj.toolchain);
}

/**
 * Validation
 * Basic sanity check on resolved aggregate environment before returning.
 */
export function validateEnvironment(env: ResolvedEnvironment): ResolvedEnvironment {
  if (!env || typeof env !== "object") {
    throw new Error("Invalid environment: must be a non-null object");
  }

  validateJsEnvironment(env.javascript);
  validatePythonEnvironment(env.python);
  validateRustEnvironment(env.rust);

  return env;
}

/**
 * Computes the toolchain file's directory relative to the repository root (cwd),
 * using forward slashes. Returns an empty string when the file sits at the root.
 * The composite action consumes this as `rust-src-dir` so it reads the correct
 * toolchain file regardless of where it lives in the workspace.
 */
function relativeToolchainDir(toolchainPath: string): string {
  const rel = path.relative(process.cwd(), path.dirname(toolchainPath));
  if (rel === "" || rel === ".") return "";
  return rel.split(path.sep).join("/");
}

/**
 * Writes the resolved environment values and tool setup parameters to GitHub Actions outputs.
 * Setup plan is derived directly from the supplied environment to guarantee environment/plan consistency.
 */
export function writeOutput(env: ResolvedEnvironment): void {
  const js = env.javascript;
  const python = env.python;
  const plan = createSetupPlan(env);

  // Internal setup outputs
  const jsPlan = plan.javascript;
  core.setOutput("setup-javascript-runtime", String(jsPlan.runtime.shouldSetup));
  core.setOutput(
    "setup-javascript-runtime-name",
    jsPlan.runtime.shouldSetup ? js.runtime.name : "",
  );
  core.setOutput("setup-javascript-package-manager", String(jsPlan.packageManager.shouldSetup));
  core.setOutput(
    "setup-javascript-package-manager-name",
    jsPlan.packageManager.shouldSetup ? (jsPlan.packageManager.name ?? "") : "",
  );
  core.setOutput("setup-javascript-cache", jsPlan.packageManager.cache ?? "");

  // Package manager version (when declared explicitly in package.json / devEngines).
  // Internal output; downstream composite steps may consume it to provision a pinned
  // package manager version (e.g. pnpm/setup `version`).
  core.setOutput("setup-javascript-package-manager-version", js.packageManager.version ?? "");

  // Bun runtime version (when Bun is the resolved runtime). Used by setup-bun
  // `bun-version` input. Distinct from the package manager version.
  core.setOutput("setup-javascript-runtime-version", js.runtime.version ?? "");

  // Public ecosystem outputs
  core.setOutput("javascript-detected", String(js.detected));
  core.setOutput("javascript-runtime", js.runtime.name);
  core.setOutput("javascript-package-manager", js.packageManager.name);
  core.setOutput("javascript-toolchain", js.toolchain ?? "");

  core.setOutput("python-detected", String(python.detected));
  core.setOutput("python-source-detected", String(python.hasSource));
  core.setOutput("python-package-manager", python.packageManager ? python.packageManager.name : "");

  core.setOutput("setup-python", String(plan.python.shouldSetup));
  core.setOutput("setup-python-package-manager", plan.python.packageManager.name ?? "");

  const rust = env.rust;
  core.setOutput("rust-detected", String(rust.detected));
  core.setOutput("rust-source-detected", String(rust.hasSource));
  core.setOutput("rust-setup", String(plan.rust.shouldSetup));
  core.setOutput("rust-toolchain-channel", rust.toolchain?.channel ?? "");
  core.setOutput("rust-toolchain-file-name", rust.toolchain?.fileName ?? "");
  core.setOutput(
    "rust-toolchain-dir",
    rust.toolchain ? relativeToolchainDir(rust.toolchain.path) : "",
  );
}

function formatJsRuntime(js: ResolvedJavaScriptEnvironment): string {
  return js.runtime.name === "bun" ? "Bun" : "Node.js";
}

export function logResolvedEnvironment(env: ResolvedEnvironment): void {
  const js = env.javascript;
  const py = env.python;
  const rust = env.rust;

  if (!js.detected && !py.detected && !rust.detected) {
    core.info("No JavaScript, Python, or Rust environment detected.");
    return;
  }

  const runtimes: string[] = [];
  if (js.detected) runtimes.push(formatJsRuntime(js));
  if (py.detected) runtimes.push("Python");
  if (rust.detected) runtimes.push("Rust");
  if (runtimes.length > 0) {
    core.info(`Runtime: ${runtimes.join(", ")}`);
  }

  const pms: string[] = [];
  if (js.detected) pms.push(js.packageManager.name);
  if (py.detected && py.packageManager) {
    pms.push(py.packageManager.name);
  }
  if (pms.length > 0) {
    core.info(`Package Manager: ${pms.join(", ")}`);
  }

  if (js.detected && js.toolchain === "vite-plus") {
    core.info("Toolchain: Vite+");
  }

  if (rust.detected && rust.toolchain) {
    core.info(`Rust Toolchain: ${rust.toolchain.channel ?? rust.toolchain.fileName}`);
  }
}

/**
 * Executes the full environment resolution pipeline:
 * Input Parsing -> Language Resolution (JS & Python) -> Validation -> Aggregate Environment
 */
export function resolveEnvironment(
  toolchainInput: string = core.getInput("toolchain"),
): ResolvedEnvironment {
  const javascript = resolveJsEnvironment(toolchainInput);
  const python = resolvePythonEnvironment();
  const rust = resolveRustEnvironment();

  const env: ResolvedEnvironment = {
    javascript,
    python,
    rust,
  };

  const validated = validateEnvironment(env);
  logResolvedEnvironment(validated);

  return validated;
}

export function run(): void {
  try {
    const toolchainInput = core.getInput("toolchain");
    const env = resolveEnvironment(toolchainInput);
    writeOutput(env);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    core.setFailed(`Environment setup failed: ${msg}`);
  }
}

if (process.env.NODE_ENV !== "test" && isMain(import.meta.url)) {
  run();
}
