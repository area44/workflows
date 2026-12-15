import fs from "node:fs";
import path from "node:path";

import { collectParentDirs } from "@/utils/directory";
import { isObject } from "@/utils/object";
import {
  discoverProjects,
  type DiscoverProjectsOptions,
  type LanguageProjectInspector,
  type ProjectDiscoveryResult,
} from "@/utils/project-discovery";
import { scanDirectory, type ScanResult } from "@/utils/scan";

import type { PythonProjectContext, ParsedToml } from "./types";

import { parseTomlFile } from "./toml-parser";
import { DEFAULT_EXCLUDED_DIRS, isValidUvWorkspaceConfig } from "./types";
import { findFirstExistingPath, resolveUvLockDir } from "./utils";
import { findWorkspaceRootContext, getWorkspaceConfigInDir } from "./uv-workspace";

export const PYTHON_MANIFEST_FILE_NAMES: readonly string[] = [
  "pyproject.toml",
  "requirements.txt",
  "setup.py",
  "setup.cfg",
  "uv.lock",
  "uv.toml",
];

export const PYTHON_EXCLUDED_DIRS: readonly string[] = DEFAULT_EXCLUDED_DIRS;

export function isPythonSourceFileName(name: string): boolean {
  return name.endsWith(".py") || name.endsWith(".pyi");
}

function hasValidUvProjectConfig(toml: ParsedToml | null | undefined): boolean {
  if (!toml || toml.success !== true) return false;
  const data = toml.data;
  const hasProjectTable = (() => {
    if (!isObject(data.project)) return false;
    const entries = Object.entries(data.project as Record<string, unknown>);
    return entries.length === 0 || entries.some(([, value]) => !isObject(value));
  })();
  const hasBuildSystem = isObject(data["build-system"]);
  if ((hasProjectTable || hasBuildSystem) && isObject(data.tool) && isObject(data.tool.uv)) {
    return true;
  }
  if (!isObject(data.tool) || !isObject(data.tool.uv)) return false;
  const uv = data.tool.uv as Record<string, unknown>;
  return (
    isValidUvWorkspaceConfig(uv.workspace) || Array.isArray(uv["dev-dependencies"])
  );
}

function hasPipProjectConfig(toml: ParsedToml | null | undefined): boolean {
  if (!toml || toml.success !== true) return false;
  const data = toml.data;
  if (!isObject(data.project)) return false;
  const entries = Object.entries(data.project as Record<string, unknown>);
  return entries.length === 0 || entries.some(([, value]) => !isObject(value));
}

export const pythonProjectInspector: LanguageProjectInspector<PythonProjectContext> = {
  language: "python",
  manifestFileNames: PYTHON_MANIFEST_FILE_NAMES,
  excludedDirs: PYTHON_EXCLUDED_DIRS,
  isSourceFile: isPythonSourceFileName,
  inspectProject: (rootDir) => inspectPythonProject(rootDir),
  isWorkspaceRoot: (rootDir) => getWorkspaceConfigInDir(rootDir) !== null,
  isMemberOfWorkspace: (memberDir, memberInspection, workspaceRootDir) =>
    memberDir !== workspaceRootDir &&
    memberInspection.workspaceRootDir === workspaceRootDir,
  getWorkspaceRootDir: (_rootDir, inspection) => inspection.workspaceRootDir,
  classifyProject: ({ rootDir, inspection, hasSource }) => {
    if (hasSource) return true;
    if (inspection.workspaceRootDir) return true;
    if (inspection.projectDir !== rootDir) return false;
    if (
      inspection.hasRequirementsTxt ||
      inspection.hasSetupPy ||
      inspection.hasSetupCfg ||
      inspection.hasUvLock
    ) {
      return true;
    }
    const toml = inspection.pyprojectToml;
    return hasValidUvProjectConfig(toml) || hasPipProjectConfig(toml);
  },
};

export function discoverPythonProjects(
  rootDir: string,
  options: DiscoverProjectsOptions = {},
): ProjectDiscoveryResult<PythonProjectContext>[] {
  return discoverProjects(rootDir, pythonProjectInspector, options);
}

/**
 * Upper bound on directories visited by {@link hasPythonSource} when a Python project
 * (manifest, workspace, or source) has been detected. This bounds the cost on very large
 * repositories while remaining far above the directory count of typical projects.
 */
export const DEFAULT_MAX_SCAN_DIRS = 200_000;

/**
 * Low upper bound on directories scanned for source-only detection when NO Python project
 * manifest is found. Keeps the cost of running detection on non-Python repositories low
 * (a few thousand synchronous `readdirSync` calls at most) while still detecting Python
 * source in typical trees.
 * Configurable via {@link InspectPythonOptions.maxScanDirsNoProject}.
 */
export const DEFAULT_NO_PROJECT_SCAN_DIRS = 5_000;

export interface InspectPythonOptions {
  /**
   * Max directory reads for source-only detection when no Python project manifest is present.
   * Defaults to {@link DEFAULT_NO_PROJECT_SCAN_DIRS}. Has no effect when a Python project
   * (pyproject.toml, requirements.txt, setup.py, setup.cfg, uv.lock, or uv.toml) is detected
   * (those use the scoped, generous {@link DEFAULT_MAX_SCAN_DIRS} bound).
   */
  maxScanDirsNoProject?: number;
}

function hasOwnManifestFiles(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, "pyproject.toml")) ||
    fs.existsSync(path.join(dir, "requirements.txt")) ||
    fs.existsSync(path.join(dir, "setup.py")) ||
    fs.existsSync(path.join(dir, "setup.cfg")) ||
    fs.existsSync(path.join(dir, "uv.lock"))
  );
}

function readPyprojectToml(dir: string): ParsedToml | null {
  return parseTomlFile(path.join(dir, "pyproject.toml"));
}

function findSelfManifestContext(resolvedCwd: string, dirs: string[]): PythonProjectContext | null {
  if (!hasOwnManifestFiles(resolvedCwd)) {
    return null;
  }

  const pyprojectToml = readPyprojectToml(resolvedCwd);
  const pyprojectDir = pyprojectToml ? resolvedCwd : undefined;
  const ws = findWorkspaceRootContext(dirs, resolvedCwd, 1);

  const allowedDirs = ws.dir ? dirs.slice(0, dirs.indexOf(ws.dir) + 1) : [resolvedCwd];

  const uvTomlPath = findFirstExistingPath(allowedDirs, "uv.toml");
  const uvToml = uvTomlPath ? parseTomlFile(uvTomlPath) : null;
  const uvLockDir = resolveUvLockDir(dirs, resolvedCwd, pyprojectDir);

  const hasRequirementsTxt = fs.existsSync(path.join(resolvedCwd, "requirements.txt"));
  const hasSetupPy = fs.existsSync(path.join(resolvedCwd, "setup.py"));
  const hasSetupCfg = fs.existsSync(path.join(resolvedCwd, "setup.cfg"));

  return {
    cwd: resolvedCwd,
    projectDir: resolvedCwd,
    pyprojectToml,
    pyprojectDir,
    workspaceRootToml: ws.toml,
    workspaceRootDir: ws.dir,
    uvToml,
    uvTomlDir: uvTomlPath ? path.dirname(uvTomlPath) : undefined,
    hasUvLock: Boolean(uvLockDir),
    uvLockDir,
    hasRequirementsTxt,
    requirementsDir: hasRequirementsTxt ? resolvedCwd : undefined,
    hasSetupPy,
    setupPyDir: hasSetupPy ? resolvedCwd : undefined,
    hasSetupCfg,
    setupCfgDir: hasSetupCfg ? resolvedCwd : undefined,
  };
}

function findAncestorManifestContext(resolvedCwd: string, dirs: string[]): PythonProjectContext {
  for (let i = 1; i < dirs.length; i++) {
    const pDir = dirs[i];
    if (hasOwnManifestFiles(pDir)) {
      const pyprojectToml = readPyprojectToml(pDir);
      const pyprojectDir = pyprojectToml ? pDir : undefined;
      const ws = findWorkspaceRootContext(dirs, pDir, i + 1);

      const allowedDirs = ws.dir ? dirs.slice(0, dirs.indexOf(ws.dir) + 1) : dirs.slice(0, i + 1);

      const uvTomlPath = findFirstExistingPath(allowedDirs, "uv.toml");
      const uvToml = uvTomlPath ? parseTomlFile(uvTomlPath) : null;
      const uvLockDir = resolveUvLockDir(dirs.slice(i), pDir, pyprojectDir);
      const hasRequirementsTxt = fs.existsSync(path.join(pDir, "requirements.txt"));
      const hasSetupPy = fs.existsSync(path.join(pDir, "setup.py"));
      const hasSetupCfg = fs.existsSync(path.join(pDir, "setup.cfg"));

      return {
        cwd: resolvedCwd,
        projectDir: pDir,
        pyprojectToml,
        pyprojectDir,
        workspaceRootToml: ws.toml,
        workspaceRootDir: ws.dir,
        uvToml,
        uvTomlDir: uvTomlPath ? path.dirname(uvTomlPath) : undefined,
        hasUvLock: Boolean(uvLockDir),
        uvLockDir,
        hasRequirementsTxt,
        requirementsDir: hasRequirementsTxt ? pDir : undefined,
        hasSetupPy,
        setupPyDir: hasSetupPy ? pDir : undefined,
        hasSetupCfg,
        setupCfgDir: hasSetupCfg ? pDir : undefined,
      };
    }
  }

  const uvTomlPath = findFirstExistingPath(dirs, "uv.toml");
  const uvToml = uvTomlPath ? parseTomlFile(uvTomlPath) : null;
  const ws = findWorkspaceRootContext(dirs, resolvedCwd, 0);
  const uvLockDir = resolveUvLockDir(dirs, resolvedCwd, undefined);

  return {
    cwd: resolvedCwd,
    projectDir: resolvedCwd,
    pyprojectToml: null,
    pyprojectDir: undefined,
    workspaceRootToml: ws.toml,
    workspaceRootDir: ws.dir,
    uvToml,
    uvTomlDir: uvTomlPath ? path.dirname(uvTomlPath) : undefined,
    hasUvLock: Boolean(uvLockDir),
    uvLockDir,
    hasRequirementsTxt: false,
    requirementsDir: undefined,
    hasSetupPy: false,
    setupPyDir: undefined,
    hasSetupCfg: false,
    setupCfgDir: undefined,
  };
}

export function inspectPythonProject(cwd: string = process.cwd()): PythonProjectContext {
  const resolvedCwd = path.resolve(cwd);
  const parentDirs = collectParentDirs(resolvedCwd);

  const selfCtx = findSelfManifestContext(resolvedCwd, parentDirs);
  if (selfCtx) {
    return selfCtx;
  }
  return findAncestorManifestContext(resolvedCwd, parentDirs);
}

/**
 * Recursively checks if directory contains Python source files (.py or .pyi),
 * while skipping excluded dependency, cache, and build directories.
 * The walk is bounded by `maxDirs` directory reads so a very large non-Python
 * repository cannot trigger an unbounded full-tree scan; if the bound is
 * reached before any `.py`/`.pyi` is found, `complete` is false and the result
 * is best-effort.
 */
export function hasPythonSource(
  cwd: string = process.cwd(),
  excludedDirs: readonly string[] = DEFAULT_EXCLUDED_DIRS,
  maxDirs: number = DEFAULT_MAX_SCAN_DIRS,
): ScanResult {
  return scanDirectory(cwd, {
    excludedDirs,
    maxDirs,
    match: (entries) =>
      entries.some((entry) => entry.isFile() && isPythonSourceFileName(entry.name)),
    shouldDescend: (entry) => !entry.name.endsWith(".egg-info"),
  });
}

export function findPythonProjectContext(cwd: string = process.cwd()): PythonProjectContext {
  return inspectPythonProject(cwd);
}
