import fs from "node:fs";
import path from "node:path";

import { createConsumerProject } from "./consumer-project";
import { createWorkspace } from "./workspace";

let createdScenarioDirs: string[] = [];

export interface ScenarioOptions {
  /** Base name for the generated project directory (a unique suffix is appended). */
  name?: string;
  /** Parent directory for the scenario. Defaults to a fresh temp dir per call. */
  dir?: string;
  /** Whether to clean up the scenario directory after the test. Default true. */
  cleanup?: boolean;
  /** Passed through to `createConsumerProject`. */
  action?: string;
  runtime?: string;
  pm?: string;
  packageManager?: string;
  toolchain?: string;
  type?: string;
  hasJsProject?: boolean | string;
  hasPythonSource?: boolean | string;
  hasRustProject?: boolean | string;
  rustToolchain?: string;
  rustToolchainFile?: string;
  rustSubdir?: boolean | string;
  pythonPm?: string;
  pythonVersion?: string;
  ruffVersion?: string;
  markerContent?: string;
  /** Inline files to merge into the generated project (overrides generated files). */
  files?: Record<string, string>;
  /** Overwrite colliding files instead of refusing. */
  overwrite?: boolean;
  /** Allow generating into a non-empty directory without overwriting. */
  allowNonEmpty?: boolean;
}

/**
 * Generate a consumer project scenario and return its absolute path.
 *
 * When `dir` is omitted, a fresh `mkdtemp` directory under the OS temp dir is
 * created (via `createWorkspace`, which auto-registers it) and cleaned up via
 * `cleanupScenarios()`. When `dir` is provided, the caller owns the directory
 * lifetime.
 */
export function createScenario(options: ScenarioOptions = {}): string {
  const target =
    options.dir ??
    createWorkspace({ name: `workflows-scenario-${process.pid}`, autoCleanup: false });
  fs.mkdirSync(target, { recursive: true });

  if (options.dir === undefined && options.cleanup !== false) {
    createdScenarioDirs.push(target);
  }

  createConsumerProject(target, {
    action: options.action,
    runtime: options.runtime,
    pm: options.pm,
    packageManager: options.packageManager,
    toolchain: options.toolchain,
    type: options.type,
    hasJsProject: options.hasJsProject,
    hasPythonSource: options.hasPythonSource,
    hasRustProject: options.hasRustProject,
    rustToolchain: options.rustToolchain,
    rustToolchainFile: options.rustToolchainFile,
    rustSubdir: options.rustSubdir,
    pythonPm: options.pythonPm,
    pythonVersion: options.pythonVersion,
    ruffVersion: options.ruffVersion,
    markerContent: options.markerContent,
    overwrite: options.overwrite,
    allowNonEmpty: options.allowNonEmpty,
  });

  if (options.files) {
    const root = path.resolve(target);
    const rootReal = fs.realpathSync(root);
    function getCanonicalParent(dir: string): string {
      let current = dir;
      while (true) {
        try {
          return fs.realpathSync(current);
        } catch {
          const parent = path.dirname(current);
          if (parent === current) return current;
          current = parent;
        }
      }
    }
    for (const [rel, content] of Object.entries(options.files)) {
      const filePath = path.resolve(root, rel);
      if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) {
        throw new Error(`Scenario file path escapes project root: ${rel}`);
      }
      const parentReal = getCanonicalParent(path.dirname(filePath));
      const canonicalFilePath = path.join(
        parentReal,
        path.relative(path.dirname(filePath), filePath),
      );
      if (
        canonicalFilePath !== rootReal &&
        !canonicalFilePath.startsWith(`${rootReal}${path.sep}`)
      ) {
        throw new Error(`Scenario file path escapes project root via symlink: ${rel}`);
      }
      const parent = path.dirname(filePath);
      if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
      fs.writeFileSync(filePath, content, "utf8");
    }
  }

  return target;
}

/**
 * Remove every scenario directory created by `createScenario` in this process
 * (those where `dir` was omitted). Safe to call multiple times.
 */
export function cleanupScenarios(): void {
  for (const dir of createdScenarioDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
  createdScenarioDirs = [];
}

/**
 * Common, reusable scenario presets. Each returns the options to pass to
 * `createScenario`/`generateScenarioFiles`.
 */
export const presets = {
  /** Basic JS project: package.json + npm + package-lock.json + build script. */
  jsBasicNpm: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "autofix",
    runtime: "node",
    pm: "npm",
    type: "basic",
    markerContent: "Basic JS npm project",
    ...overrides,
  }),

  /** JS project with pnpm + pnpm-lock.yaml. */
  jsBasicPnpm: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "autofix",
    runtime: "node",
    pm: "pnpm",
    type: "basic",
    markerContent: "Basic JS pnpm project",
    ...overrides,
  }),

  /** JS project with bun + bun.lock. */
  jsBasicBun: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "autofix",
    runtime: "bun",
    pm: "bun",
    type: "basic",
    markerContent: "Basic JS bun project",
    ...overrides,
  }),

  /** Pages project: Astro build, npm, basic. */
  pagesBasicAstroNpm: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "pages",
    runtime: "node",
    pm: "npm",
    type: "basic",
    markerContent: "Pages basic Astro npm project",
    ...overrides,
  }),

  /** Pages project: Vite build, npm. */
  pagesViteNpm: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "pages",
    runtime: "node",
    pm: "npm",
    type: "vite",
    markerContent: "Pages Vite npm project",
    ...overrides,
  }),

  /** Pages project: Vite+ build, npm. */
  pagesVitePlusNpm: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "pages",
    runtime: "node",
    pm: "npm",
    toolchain: "vite-plus",
    type: "vite-plus",
    markerContent: "Pages Vite+ npm project",
    ...overrides,
  }),

  /** Pages project: Bun runtime, bun pm, basic. */
  pagesBasicBun: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "pages",
    runtime: "bun",
    pm: "bun",
    type: "basic",
    markerContent: "Pages basic bun project",
    ...overrides,
  }),

  /** Python uv project with source. */
  pythonUv: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "autofix",
    type: "python-uv",
    pythonPm: "uv",
    pythonVersion: "3.12",
    ruffVersion: "0.17.2",
    markerContent: "Python uv project",
    ...overrides,
  }),

  /** Python pip project with source. */
  pythonPip: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "autofix",
    type: "python-pip",
    pythonPm: "pip",
    pythonVersion: "3.12",
    ruffVersion: "",
    markerContent: "Python pip project",
    ...overrides,
  }),

  /** Rust Cargo project. */
  rustBasic: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "autofix",
    type: "rust-basic",
    markerContent: "Rust basic project",
    ...overrides,
  }),

  /** Mixed JS + Python project. */
  mixedJsPython: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "autofix",
    runtime: "node",
    pm: "npm",
    type: "mixed",
    hasJsProject: true,
    hasPythonSource: true,
    pythonPm: "pip",
    pythonVersion: "3.12",
    ruffVersion: "0.17.2",
    markerContent: "Mixed JS + Python project",
    ...overrides,
  }),

  /** Mixed JS + Rust project. */
  mixedJsRust: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "autofix",
    runtime: "node",
    pm: "npm",
    type: "mixed-rust",
    hasJsProject: true,
    hasPythonSource: false,
    hasRustProject: true,
    pythonPm: "pip",
    pythonVersion: "3.12",
    ruffVersion: "0.17.2",
    rustToolchain: "stable",
    rustToolchainFile: "toml",
    markerContent: "Mixed JS + Rust project",
    ...overrides,
  }),

  /** No-source project (empty README only). */
  noSource: (overrides: Partial<ScenarioOptions> = {}): ScenarioOptions => ({
    action: "autofix",
    type: "basic",
    hasJsProject: false,
    hasPythonSource: false,
    hasRustProject: false,
    markerContent: "No source project",
    ...overrides,
  }),
} as const;

// ScenarioOptions is exported via `export interface ScenarioOptions` above.
