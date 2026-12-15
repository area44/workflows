import path from "node:path";

import { collectDirectoryMatches, type DirectoryScanResult, type ScanResult } from "@/utils/scan";

export interface ProjectDiscoveryResult<TInspection> {
  rootDir: string;
  manifestPaths: string[];
  hasManifest: boolean;
  hasProject: boolean;
  hasSource: boolean;
  hasWorkspace: boolean;
  workspaceRootDir?: string;
  sourceScanResult: ScanResult;
  sourceFiles?: string[];
  inspection: TInspection;
  memberDirs?: string[];
  isWorkspaceMember?: boolean;
}

export interface ProjectClassificationContext<TInspection> {
  rootDir: string;
  inspection: TInspection;
  hasManifest: boolean;
  hasSource: boolean;
  sourceFiles: string[];
  manifestPaths: string[];
}

export interface LanguageProjectInspector<TInspection> {
  language: string;
  manifestFileNames: readonly string[];
  excludedDirs: readonly string[];
  isSourceFile: (fileName: string) => boolean;
  inspectProject: (rootDir: string) => TInspection;
  isWorkspaceRoot?: (rootDir: string, inspection: TInspection) => boolean;
  isMemberOfWorkspace?: (
    memberDir: string,
    memberInspection: TInspection,
    workspaceRootDir: string,
    workspaceInspection: TInspection,
  ) => boolean;
  getWorkspaceRootDir?: (rootDir: string, inspection: TInspection) => string | undefined;
  getWorkspaceMembers?: (rootDir: string, inspection: TInspection) => string[];
  classifyProject?: (context: ProjectClassificationContext<TInspection>) => boolean;
}

export interface DiscoverProjectsOptions {
  maxDirs?: number;
}

const DEFAULT_MAX_DIRS = 200_000;

function depthOf(dir: string): number {
  return dir.split(path.sep).filter(Boolean).length;
}

function sortRoots(a: string, b: string): number {
  const byDepth = depthOf(a) - depthOf(b);
  return byDepth !== 0 ? byDepth : a.localeCompare(b);
}

function isWithinDir(filePath: string, dir: string): boolean {
  const rel = path.relative(dir, filePath);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

function commonAncestorDir(dirs: string[]): string {
  if (dirs.length === 0) {
    return "";
  }
  let common = dirs[0];
  for (const dir of dirs.slice(1)) {
    while (common && !isWithinDir(dir, common)) {
      common = path.dirname(common);
    }
  }
  return common || path.parse(dirs[0]).root;
}

interface ManifestEntry<TInspection> {
  dir: string;
  manifestPaths: string[];
  inspection: TInspection;
}

function collectManifestEntries<TInspection>(
  rootDir: string,
  inspector: LanguageProjectInspector<TInspection>,
  maxDirs: number,
): { entries: ManifestEntry<TInspection>[]; scanComplete: boolean } {
  const manifestNames = new Set(inspector.manifestFileNames);
  const collected = collectDirectoryMatches<string>(rootDir, {
    excludedDirs: inspector.excludedDirs,
    maxDirs,
    collect: (entries, currentDir) =>
      entries
        .filter((entry) => entry.isFile() && manifestNames.has(entry.name))
        .map((entry) => path.join(currentDir, entry.name)),
  });

  const byDir = new Map<string, string[]>();
  for (const manifestPath of collected.matches) {
    const dir = path.dirname(manifestPath);
    const list = byDir.get(dir) ?? [];
    list.push(manifestPath);
    byDir.set(dir, list);
  }

  const entries = [...byDir.entries()]
    .sort(([a], [b]) => sortRoots(a, b))
    .map(([dir, manifestPaths]) => ({
      dir,
      manifestPaths: [...manifestPaths].sort(),
      inspection: inspector.inspectProject(dir),
    }));

  return { entries, scanComplete: collected.complete };
}

function collectSourceFiles<TInspection>(
  rootDir: string,
  inspector: LanguageProjectInspector<TInspection>,
  maxDirs: number,
): { files: string[]; result: ScanResult } {
  const collected = collectDirectoryMatches<string>(rootDir, {
    excludedDirs: inspector.excludedDirs,
    maxDirs,
    collect: (entries, currentDir) =>
      entries
        .filter((entry) => entry.isFile() && inspector.isSourceFile(entry.name))
        .map((entry) => path.join(currentDir, entry.name)),
  });
  const files = [...collected.matches].sort();
  return {
    files,
    result: {
      found: files.length > 0,
      complete: collected.complete,
      visited: collected.visited,
    },
  };
}

export function discoverProjects<TInspection>(
  rootDirInput: string,
  inspector: LanguageProjectInspector<TInspection>,
  options: DiscoverProjectsOptions = {},
): ProjectDiscoveryResult<TInspection>[] {
  const rootDir = path.resolve(rootDirInput);
  const maxDirs = options.maxDirs ?? DEFAULT_MAX_DIRS;

  const { entries, scanComplete: manifestScanComplete } = collectManifestEntries(
    rootDir,
    inspector,
    maxDirs,
  );
  const { files: allSourceFiles, result: sourceScan } = collectSourceFiles(
    rootDir,
    inspector,
    maxDirs,
  );
  const scanComplete = manifestScanComplete && sourceScan.complete;

  const wsRootEntries = entries.filter((entry) =>
    inspector.isWorkspaceRoot?.(entry.dir, entry.inspection),
  );

  function workspaceRootFor(entry: ManifestEntry<TInspection>): string | undefined {
    if (!inspector.isMemberOfWorkspace) {
      return inspector.getWorkspaceRootDir?.(entry.dir, entry.inspection);
    }
    const candidates = wsRootEntries.filter(
      (ws) =>
        ws.dir !== entry.dir &&
        inspector.isMemberOfWorkspace?.(
          entry.dir,
          entry.inspection,
          ws.dir,
          ws.inspection,
        ),
    );
    if (candidates.length === 0) {
      return inspector.getWorkspaceRootDir?.(entry.dir, entry.inspection);
    }
    candidates.sort((a, b) => depthOf(b.dir) - depthOf(a.dir) || b.dir.localeCompare(a.dir));
    return candidates[0].dir;
  }

  const groups = new Map<string, ManifestEntry<TInspection>[]>();
  for (const entry of entries) {
    const wsRoot = workspaceRootFor(entry);
    const groupRoot = wsRoot ?? entry.dir;
    const list = groups.get(groupRoot) ?? [];
    list.push(entry);
    groups.set(groupRoot, list);
  }

  const assignedSourceDirs = new Set<string>();
  const results: ProjectDiscoveryResult<TInspection>[] = [];

  const manifestDirs = entries.map((entry) => entry.dir);

  function nearestManifestDir(filePath: string): string | undefined {
    let best: string | undefined;
    for (const dir of manifestDirs) {
      if (isWithinDir(filePath, dir) && (!best || depthOf(dir) > depthOf(best))) {
        best = dir;
      }
    }
    return best;
  }

  const entryByDir = new Map(entries.map((entry) => [entry.dir, entry]));

  for (const [groupRoot, groupEntries] of [...groups.entries()].sort(([a], [b]) =>
    sortRoots(a, b),
  )) {
    const rootEntry =
      entryByDir.get(groupRoot) ?? groupEntries.find((e) => e.dir === groupRoot) ?? groupEntries[0];
    const isWorkspaceGroup =
      Boolean(inspector.isWorkspaceRoot?.(groupRoot, rootEntry.inspection)) ||
      groupEntries.some((e) => e.dir !== groupRoot);

    const groupSourceFiles = allSourceFiles.filter((file) => {
      const owner = nearestManifestDir(file);
      if (!owner) {
        return false;
      }
      const ownerEntry = entryByDir.get(owner);
      const ownerGroupRoot = ownerEntry ? (workspaceRootFor(ownerEntry) ?? owner) : owner;
      return ownerGroupRoot === groupRoot;
    });

    for (const file of groupSourceFiles) {
      assignedSourceDirs.add(file);
    }

    const manifestPaths = groupEntries
      .flatMap((entry) => entry.manifestPaths)
      .sort((a, b) => a.localeCompare(b));
    const hasManifest = manifestPaths.length > 0;
    const hasSource = groupSourceFiles.length > 0;
    const memberDirs = groupEntries
      .map((entry) => entry.dir)
      .filter((dir) => dir !== groupRoot)
      .sort();

    const classify =
      inspector.classifyProject?.({
        rootDir: groupRoot,
        inspection: rootEntry.inspection,
        hasManifest,
        hasSource,
        sourceFiles: groupSourceFiles,
        manifestPaths,
      }) ?? hasManifest;

    results.push({
      rootDir: groupRoot,
      manifestPaths,
      hasManifest,
      hasProject: classify,
      hasSource,
      hasWorkspace: isWorkspaceGroup,
      workspaceRootDir: isWorkspaceGroup ? groupRoot : undefined,
      sourceScanResult: {
        found: hasSource,
        complete: scanComplete,
        visited: sourceScan.visited,
      },
      sourceFiles: groupSourceFiles,
      inspection: rootEntry.inspection,
      memberDirs,
      isWorkspaceMember: false,
    });
  }

  const leftoverFiles = allSourceFiles.filter((file) => !assignedSourceDirs.has(file));
  if (leftoverFiles.length > 0) {
    const common = commonAncestorDir(leftoverFiles.map((file) => path.dirname(file)));
    const sourceOnlyRoot = entries.length === 0 ? rootDir : common || rootDir;
    const inspection = inspector.inspectProject(sourceOnlyRoot);
    const ancestorWsRoot = inspector.getWorkspaceRootDir?.(sourceOnlyRoot, inspection);
    const classify =
      inspector.classifyProject?.({
        rootDir: sourceOnlyRoot,
        inspection,
        hasManifest: false,
        hasSource: true,
        sourceFiles: leftoverFiles,
        manifestPaths: [],
      }) ?? false;

    results.push({
      rootDir: sourceOnlyRoot,
      manifestPaths: [],
      hasManifest: false,
      hasProject: classify,
      hasSource: true,
      hasWorkspace: Boolean(ancestorWsRoot),
      workspaceRootDir: ancestorWsRoot,
      sourceScanResult: {
        found: true,
        complete: scanComplete,
        visited: sourceScan.visited,
      },
      sourceFiles: leftoverFiles,
      inspection,
      memberDirs: [],
      isWorkspaceMember: false,
    });
  }

  if (results.length === 0 && !scanComplete) {
    results.push({
      rootDir,
      manifestPaths: [],
      hasManifest: false,
      hasProject: false,
      hasSource: false,
      hasWorkspace: false,
      sourceScanResult: {
        found: false,
        complete: false,
        visited: sourceScan.visited,
      },
      sourceFiles: [],
      inspection: inspector.inspectProject(rootDir),
      memberDirs: [],
      isWorkspaceMember: false,
    });
  }

  return results.sort((a, b) => sortRoots(a.rootDir, b.rootDir));
}

export function enumerateLogicalProjectRoots<TInspection>(
  results: ProjectDiscoveryResult<TInspection>[],
): string[] {
  const roots = new Set<string>();
  for (const result of results) {
    roots.add(result.rootDir);
  }
  return [...roots].sort(sortRoots);
}

export function collectManifestPaths(
  rootDir: string,
  manifestFileNames: readonly string[],
  excludedDirs: readonly string[],
  maxDirs: number = DEFAULT_MAX_DIRS,
): DirectoryScanResult<string> {
  const names = new Set(manifestFileNames);
  return collectDirectoryMatches<string>(path.resolve(rootDir), {
    excludedDirs,
    maxDirs,
    collect: (entries, currentDir) =>
      entries
        .filter((entry) => entry.isFile() && names.has(entry.name))
        .map((entry) => path.join(currentDir, entry.name)),
  });
}

export type { ScanResult };
