import {
  createConsumerProject,
  generateConsumerProjectFiles,
} from "@tests/helpers/consumer-project";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Shared scenario factory for integration, e2e, and security tests.
 *
 * All consumer projects are generated via `createConsumerProject` from
 * `tests/helpers/consumer-project/generate-consumer-project.ts`, which is the
 * single source of truth for templates, manifests, lockfiles, and overwrite
   protection. Tests in this repo must not duplicate fixture-generation logic.
 */
export interface ScenarioOptions {
  /** Base name for the generated project directory (a unique suffix is appended). */
  name?: string;
  /** Parent directory for the scenario. Defaults to a fresh temp dir per call. */
  dir?: string;
  /** Whether to clean up the scenario directory after the test. Default true. */
  cleanup?: boolean;
  /** Passed through to `createConsumerProject`. */
  action?: string;
  /** Passed through to `createConsumerProject`. */
  runtime?: string;
  /** Passed through to `createConsumerProject`. */
  pm?: string;
  /** Passed through to `createConsumerProject`. */
  packageManager?: string;
  /** Passed through to `createConsumerProject`. */
  toolchain?: string;
  /** Passed through to `createConsumerProject`. */
  type?: string;
  /** Passed through to `createConsumerProject`. */
  hasJsProject?: boolean | string;
  /** Passed through to `createConsumerProject`. */
  hasPythonSource?: boolean | string;
  /** Passed through to `createConsumerProject`. */
  hasRustProject?: boolean | string;
  /** Passed through to `createConsumerProject`. */
  rustToolchain?: string;
  /** Passed through to `createConsumerProject`. */
  rustToolchainFile?: string;
  /** Passed through to `createConsumerProject`. */
  rustSubdir?: boolean | string;
  /** Passed through to `createConsumerProject`. */
  pythonPm?: string;
  /** Passed through to `createConsumerProject`. */
  pythonVersion?: string;
  /** Passed through to `createConsumerProject`. */
  ruffVersion?: string;
  /** Passed through to `createConsumerProject`. */
  markerContent?: string;
  /** Inline files to merge into the generated project (overrides generated files). */
  files?: Record<string, string>;
  /** Overwrite colliding files instead of refusing. */
  overwrite?: boolean;
  /** Allow generating into a non-empty directory without overwriting. */
  allowNonEmpty?: boolean;
}

let createdScenarioDirs: string[] = [];

/**
 * Generate a consumer project scenario and return its absolute path.
 *
 * When `dir` is omitted, a fresh `mkdtemp` directory under the OS temp dir is
 * created and registered for automatic cleanup via `cleanupScenarios()`.
 * When `dir` is provided, the caller owns the directory lifetime.
 */
export function createScenario(options: ScenarioOptions = {}): string {
  const target =
    options.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), `workflows-scenario-${process.pid}-`));
  fs.mkdirSync(target, { recursive: true });

  if (options.dir === undefined) {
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
    // Resolve the canonical path of a directory by walking up until an
    // existing ancestor is found, then following symlinks. This prevents
    // symlink traversal where a directory inside root is a symlink to
    // a location outside root.
    function getCanonicalParent(dir: string): string {
      let current = dir;
      while (true) {
        try {
          return fs.realpathSync(current);
        } catch {
          const parent = path.dirname(current);
          if (parent === current) {
            return current; // Reached filesystem root
          }
          current = parent;
        }
      }
    }
    for (const [rel, content] of Object.entries(options.files)) {
      const filePath = path.resolve(root, rel);
      if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) {
        throw new Error(`Scenario file path escapes project root: ${rel}`);
      }
      // Canonical check: resolve symlinks in the parent chain to prevent
      // symlink traversal where a directory inside root points outside root.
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
      if (!fs.existsSync(parent)) {
        fs.mkdirSync(parent, { recursive: true });
      }
      fs.writeFileSync(filePath, content, "utf8");
    }
  }

  return target;
}

/**
 * Generate consumer project files in memory without touching the filesystem.
 */
export function generateScenarioFiles(
  options: Record<string, unknown> = {},
): Record<string, string> {
  return generateConsumerProjectFiles(
    options as Parameters<typeof generateConsumerProjectFiles>[0],
  );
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
      // Best-effort cleanup; do not fail tests on cleanup errors.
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

/**
 * Registers automatic cleanup of all created scenarios when `vitest`'s
 * `afterAll` is invoked by the importing test file. Importing files should call
 * `cleanupScenarios()` in their own `afterAll`/`afterEach` as appropriate.
 */
export { createConsumerProject, generateConsumerProjectFiles };
