import fs from "node:fs";
import path from "node:path";

import { isDirectoryMatchedByGlobs } from "@/utils/glob";
import {
  discoverProjects,
  type DiscoverProjectsOptions,
  type LanguageProjectInspector,
  type ProjectDiscoveryResult,
} from "@/utils/project-discovery";
import { scanDirectory, type ScanResult } from "@/utils/scan";

import type { JsPackageManifest, JsProjectEnvironment } from "./types";

/**
 * Low upper bound on directories scanned for source-only detection when NO JavaScript project
 * manifest (package.json) is found. Keeps the cost of running detection on non-JavaScript
 * repositories low while still detecting JavaScript source in typical trees.
 */
export const DEFAULT_NO_PROJECT_SCAN_DIRS = 5_000;

function resolveFilePath(filename: string, cwd: string): string {
  return path.join(cwd, filename);
}

function inspectPackageJson(cwd: string): {
  hasPackageJson: boolean;
  packageJson?: JsPackageManifest;
  packageJsonError?: string;
  packageJsonErrorType?: "read" | "parse";
  packageJsonErrorCause?: unknown;
} {
  const packageJsonPath = resolveFilePath("package.json", cwd);
  const hasPackageJson = fs.existsSync(packageJsonPath);
  if (!hasPackageJson) {
    return { hasPackageJson: false };
  }

  let rawContent: string;
  try {
    rawContent = fs.readFileSync(packageJsonPath, "utf8");
  } catch (readErr) {
    const msg = readErr instanceof Error ? readErr.message : String(readErr);
    return {
      hasPackageJson: true,
      packageJsonError: `Failed to read package.json: ${msg}`,
      packageJsonErrorType: "read",
      packageJsonErrorCause: readErr,
    };
  }

  try {
    const packageJson = JSON.parse(rawContent);
    return { hasPackageJson: true, packageJson };
  } catch (parseErr) {
    const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
    return {
      hasPackageJson: true,
      packageJsonError: `Failed to parse package.json: ${msg}`,
      packageJsonErrorType: "parse",
      packageJsonErrorCause: parseErr,
    };
  }
}

function detectLockfiles(cwd: string): {
  hasPnpmLock: boolean;
  hasPackageLock: boolean;
  hasBunLock: boolean;
} {
  let hasPnpmLock = false;
  let hasPackageLock = false;
  let hasBunLock = false;

  try {
    hasPnpmLock = fs.existsSync(resolveFilePath("pnpm-lock.yaml", cwd));
    hasPackageLock = fs.existsSync(resolveFilePath("package-lock.json", cwd));
    hasBunLock = fs.existsSync(resolveFilePath("bun.lock", cwd));
  } catch {
    // Ignore detection errors
  }

  return { hasPnpmLock, hasPackageLock, hasBunLock };
}

export function inspectJsProjectEnvironment(
  cwd: string = process.cwd(),
): import("./types").JsProjectEnvironment {
  const pkgInfo = inspectPackageJson(cwd);
  const lockfiles = detectLockfiles(cwd);
  const hasBunVersionFile = fs.existsSync(resolveFilePath(".bun-version", cwd));
  const hasNvmRc = fs.existsSync(resolveFilePath(".nvmrc", cwd));
  const hasNodeVersion = fs.existsSync(resolveFilePath(".node-version", cwd));
  const hasNodeVersionFile = hasNvmRc || hasNodeVersion;
  const nodeFileVersionFile = hasNvmRc ? ".nvmrc" : hasNodeVersion ? ".node-version" : undefined;

  return {
    hasPackageJson: pkgInfo.hasPackageJson,
    packageJson: pkgInfo.packageJson,
    packageJsonError: pkgInfo.packageJsonError,
    packageJsonErrorType: pkgInfo.packageJsonErrorType,
    packageJsonErrorCause: pkgInfo.packageJsonErrorCause,
    hasBunVersionFile,
    hasNodeVersionFile,
    nodeFileVersionFile,
    hasPnpmLock: lockfiles.hasPnpmLock,
    hasPackageLock: lockfiles.hasPackageLock,
    hasBunLock: lockfiles.hasBunLock,
  };
}

export { resolveFilePath };

/** JavaScript/TypeScript source file extensions recognized for source detection. */
export const JS_SOURCE_EXTENSIONS: readonly string[] = [
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
] as const;

function isJsSourceFile(name: string): boolean {
  return JS_SOURCE_EXTENSIONS.some((ext) => name.endsWith(ext));
}

/**
 * Detects whether `cwd` contains supported JavaScript/TypeScript source files.
 * The walk is bounded by `maxDirs` and skips dependency, build, cache, and VCS directories.
 * Returns a `ScanResult` so callers can distinguish a complete negative from an incomplete scan.
 */
export function hasJsSource(
  cwd: string = process.cwd(),
  excludedDirs: readonly string[] = [
    "node_modules",
    ".git",
    "dist",
    "build",
    "out",
    ".next",
    ".astro",
    ".venv",
    "venv",
    "env",
    "site-packages",
    "__pycache__",
    "target",
    "vendor",
    ".yarn",
  ],
  maxDirs: number = 200_000,
): ScanResult {
  return scanDirectory(cwd, {
    excludedDirs,
    maxDirs,
    match: (entries) =>
      entries.some((entry) => entry.isFile() && isJsSourceFile(entry.name)) as boolean | "prune",
    shouldDescend: (entry) => !excludedDirs.includes(entry.name),
  });
}

/**
 * Whether a package.json declares a `workspaces` field (npm/yarn workspaces).
 */
export function hasJsWorkspace(pkg: JsPackageManifest | undefined): boolean {
  if (!pkg) return false;
  const workspaces = pkg.workspaces;
  if (Array.isArray(workspaces) && workspaces.length > 0) return true;
  if (workspaces && typeof workspaces === "object" && !Array.isArray(workspaces)) {
    const w = workspaces as { packages?: string[] };
    return Array.isArray(w.packages) && w.packages.length > 0;
  }
  return false;
}

export const JS_EXCLUDED_DIRS: readonly string[] = [
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".astro",
  ".venv",
  "venv",
  "env",
  "site-packages",
  "__pycache__",
  "target",
  "vendor",
  ".yarn",
];

export function isJsSourceFileName(name: string): boolean {
  return isJsSourceFile(name);
}

function jsWorkspacePatterns(pkg: JsPackageManifest | undefined): string[] {
  if (!pkg) return [];
  const workspaces = pkg.workspaces;
  if (Array.isArray(workspaces)) {
    return workspaces.filter((pattern): pattern is string => typeof pattern === "string");
  }
  if (workspaces && typeof workspaces === "object") {
    const packages = (workspaces as { packages?: unknown }).packages;
    if (Array.isArray(packages)) {
      return packages.filter((pattern): pattern is string => typeof pattern === "string");
    }
  }
  return [];
}

export function resolveJsWorkspaceRoot(startDir: string): string | undefined {
  const resolvedStart = path.resolve(startDir);
  let current = path.dirname(resolvedStart);
  while (current && current !== path.dirname(current)) {
    try {
      const env = inspectJsProjectEnvironment(current);
      if (env.hasPackageJson && hasJsWorkspace(env.packageJson)) {
        const patterns = jsWorkspacePatterns(env.packageJson);
        const rel = path.relative(current, resolvedStart);
        if (rel && !rel.startsWith("..") && isDirectoryMatchedByGlobs(rel, patterns)) {
          return current;
        }
      }
    } catch {
      // ignore
    }
    current = path.dirname(current);
  }
  return undefined;
}

export const jsProjectInspector: LanguageProjectInspector<JsProjectEnvironment> = {
  language: "javascript",
  manifestFileNames: ["package.json"],
  excludedDirs: JS_EXCLUDED_DIRS,
  isSourceFile: isJsSourceFileName,
  inspectProject: (rootDir) => inspectJsProjectEnvironment(rootDir),
  isWorkspaceRoot: (_rootDir, env) => hasJsWorkspace(env.packageJson),
  isMemberOfWorkspace: (memberDir, _memberEnv, workspaceRootDir, workspaceEnv) => {
    if (memberDir === workspaceRootDir) return false;
    const patterns = jsWorkspacePatterns(workspaceEnv.packageJson);
    if (patterns.length === 0) return false;
    const rel = path.relative(workspaceRootDir, memberDir);
    if (!rel || rel.startsWith("..")) return false;
    return isDirectoryMatchedByGlobs(rel, patterns);
  },
  getWorkspaceRootDir: (rootDir) => resolveJsWorkspaceRoot(rootDir),
  classifyProject: ({ inspection }) =>
    Boolean(inspection.hasPackageJson && !inspection.packageJsonError),
};

export function discoverJsProjects(
  rootDir: string,
  options: DiscoverProjectsOptions = {},
): ProjectDiscoveryResult<JsProjectEnvironment>[] {
  const resolved = path.resolve(rootDir);
  const workspaceRoot = resolveJsWorkspaceRoot(resolved);
  const scanRoot = workspaceRoot ?? resolved;
  return discoverProjects(scanRoot, jsProjectInspector, options);
}
