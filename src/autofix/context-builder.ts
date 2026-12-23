import path from "node:path";

import type { ProjectContext } from "@/autofix/types";
import type { PythonPackageManagerInfo } from "@/python-env";

import { resolveVitePlusState } from "@/autofix/adapters/javascript/tools";
import {
  computeJsCapabilities,
  computePythonCapabilities,
  computeRustCapabilities,
} from "@/autofix/capabilities";
import { resolveJsPm } from "@/autofix/providers/javascript";
import {
  hasJsWorkspace,
  inspectJsProjectEnvironment,
  type SupportedPackageManager,
} from "@/javascript-env";
import { jsProjectInspector } from "@/javascript-env/project-inspector";
import { detectPythonPackageManagerFromContext } from "@/python-env";
import { pythonProjectInspector } from "@/python-env/project-inspector";
import { rustProjectInspector } from "@/rust-env/project-inspector";
import { discoverRepositoryProjects } from "@/utils/project-discovery";

function sortRootDirs(roots: string[]): string[] {
  return [...roots].sort((a, b) => {
    const depthA = a.split(path.sep).filter(Boolean).length;
    const depthB = b.split(path.sep).filter(Boolean).length;
    return depthA !== depthB ? depthA - depthB : a.localeCompare(b);
  });
}

function resolvePackageManagerName(
  env: ReturnType<typeof inspectJsProjectEnvironment>,
): SupportedPackageManager | undefined {
  try {
    return resolveJsPm({ javascript: { env } });
  } catch {
    return undefined;
  }
}

export async function buildProjectContexts(
  cwdInput: string = process.cwd(),
): Promise<ProjectContext[]> {
  const cwd = path.resolve(cwdInput);

  const repositoryDiscovery = discoverRepositoryProjects(cwd, {
    javascript: jsProjectInspector,
    python: pythonProjectInspector,
    rust: rustProjectInspector,
  });

  const jsResults = repositoryDiscovery.javascript;
  const pyResults = repositoryDiscovery.python;
  const rustResults = repositoryDiscovery.rust;

  const jsByRoot = new Map(jsResults.map((result) => [result.rootDir, result]));
  const pyByRoot = new Map(pyResults.map((result) => [result.rootDir, result]));
  const rustByRoot = new Map(rustResults.map((result) => [result.rootDir, result]));

  const rootSet = new Set<string>([...jsByRoot.keys(), ...pyByRoot.keys(), ...rustByRoot.keys()]);
  if (rootSet.size === 0) {
    rootSet.add(cwd);
  }
  const roots = sortRootDirs([...rootSet]);

  const contexts: ProjectContext[] = [];

  for (const rootDir of roots) {
    const jsResult = jsByRoot.get(rootDir);
    const pyResult = pyByRoot.get(rootDir);
    const rustResult = rustByRoot.get(rootDir);

    const jsEnv = jsResult?.inspection ?? inspectJsProjectEnvironment(rootDir);
    const jsHasManifest = jsResult?.hasManifest ?? jsEnv.hasPackageJson;
    const jsHasSource = jsResult?.hasSource ?? false;
    const jsSourceScanResult = jsResult?.sourceScanResult ?? {
      found: jsHasSource,
      complete: true,
      visited: 0,
    };
    const jsPackageManager = jsEnv.hasPackageJson ? resolvePackageManagerName(jsEnv) : undefined;
    const vitePlusState =
      jsEnv.hasPackageJson || jsHasSource
        ? await resolveVitePlusState({ cwd: rootDir, javascript: { env: jsEnv } })
        : undefined;

    const javascript: ProjectContext["javascript"] = {
      env: jsEnv,
      packageManager: jsPackageManager,
      vitePlusState,
      hasSource: jsHasSource,
      sourceFiles: jsResult?.sourceFiles,
      sourceScanResult: jsSourceScanResult,
      hasManifest: jsHasManifest,
      hasWorkspace: jsResult?.hasWorkspace ?? hasJsWorkspace(jsEnv.packageJson),
      memberDirs: jsResult?.memberDirs,
      capabilities: computeJsCapabilities({
        hasSource: jsHasSource,
        hasManifest: jsHasManifest,
        hasWorkspace: jsResult?.hasWorkspace ?? hasJsWorkspace(jsEnv.packageJson),
        sourceScanResult: jsSourceScanResult,
        packageManager: jsPackageManager ?? null,
        env: jsEnv,
      }),
    };

    let pyPackageManager: PythonPackageManagerInfo | null = null;
    if (pyResult && (pyResult.hasManifest || pyResult.hasProject)) {
      try {
        pyPackageManager =
          detectPythonPackageManagerFromContext(
            pyResult.inspection,
            pyResult.inspection.pyprojectToml ?? undefined,
          ) ?? null;
      } catch {
        pyPackageManager = null;
      }
    }

    const python: ProjectContext["python"] = {
      hasSource: pyResult?.hasSource ?? false,
      sourceFiles: pyResult?.sourceFiles,
      sourceScanResult: pyResult?.sourceScanResult ?? {
        found: false,
        complete: true,
        visited: 0,
      },
      hasProject: pyResult?.hasProject ?? false,
      hasManifest: pyResult?.hasManifest ?? false,
      hasWorkspace: pyResult?.hasWorkspace ?? false,
      inspection: pyResult?.inspection,
      packageManager: pyPackageManager,
      capabilities: computePythonCapabilities({
        hasSource: pyResult?.hasSource ?? false,
        hasProject: pyResult?.hasProject ?? false,
        hasManifest: pyResult?.hasManifest ?? false,
        hasWorkspace: pyResult?.hasWorkspace ?? false,
        sourceScanResult: pyResult?.sourceScanResult,
        packageManager: pyPackageManager,
      }),
    };

    const rustInspection = rustResult
      ? {
          ...rustResult.inspection,
          hasSource: rustResult.hasSource,
          sourceFiles: rustResult.sourceFiles ?? rustResult.inspection.sourceFiles ?? [],
          sourceScanResult: rustResult.sourceScanResult,
        }
      : undefined;

    const rust: ProjectContext["rust"] = {
      hasSource: rustResult?.hasSource ?? false,
      hasProject: rustResult?.hasProject ?? false,
      hasManifest: rustResult?.hasManifest ?? false,
      hasWorkspace: rustResult?.hasWorkspace ?? false,
      isWorkspace: rustResult?.inspection.isWorkspace ?? false,
      inspection: rustInspection,
      capabilities: computeRustCapabilities({
        hasSource: rustResult?.hasSource ?? false,
        hasProject: rustResult?.hasProject ?? false,
        hasManifest: rustResult?.hasManifest ?? false,
        hasWorkspace: rustResult?.hasWorkspace ?? false,
        sourceScanResult: rustResult?.sourceScanResult,
        hasCargoLock: rustInspection?.hasCargoLock ?? false,
        edition: rustInspection?.edition,
      }),
    };

    contexts.push({ cwd: rootDir, javascript, python, rust });
  }

  return contexts;
}
