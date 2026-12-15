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

/**
 * Classify a single language's projects from pre-collected manifest paths and source files.
 * Shared by both single-language and repository-wide discovery so the traversal can be reused.
 */
export function discoverLanguageProjects<TInspection>(
  rootDirInput: string,
  inspector: LanguageProjectInspector<TInspection>,
  manifestPaths: string[],
  sourceFiles: string[],
  scanComplete: boolean,
  visited: number,
): ProjectDiscoveryResult<TInspection>[] {
  const rootDir = path.resolve(rootDirInput);
  const allSourceFiles = [...sourceFiles].sort();

  const byDir = new Map<string, string[]>();
  for (const manifestPath of manifestPaths) {
    const dir = path.dirname(manifestPath);
    const list = byDir.get(dir) ?? [];
    list.push(manifestPath);
    byDir.set(dir, list);
  }

  const entries = [...byDir.entries()]
    .sort(([a], [b]) => sortRoots(a, b))
    .map(([dir, paths]) => ({
      dir,
      manifestPaths: [...paths].sort(),
      inspection: inspector.inspectProject(dir),
    }));

  const sourceScan = {
    found: allSourceFiles.length > 0,
    complete: scanComplete,
    visited,
  };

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
        inspector.isMemberOfWorkspace?.(entry.dir, entry.inspection, ws.dir, ws.inspection),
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

    const groupManifestPaths = groupEntries
      .flatMap((entry) => entry.manifestPaths)
      .sort((a, b) => a.localeCompare(b));
    const hasManifest = groupManifestPaths.length > 0;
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
        manifestPaths: groupManifestPaths,
      }) ?? hasManifest;

    results.push({
      rootDir: groupRoot,
      manifestPaths: groupManifestPaths,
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

export function discoverProjects<TInspection>(
  rootDirInput: string,
  inspector: LanguageProjectInspector<TInspection>,
  options: DiscoverProjectsOptions = {},
): ProjectDiscoveryResult<TInspection>[] {
  const rootDir = path.resolve(rootDirInput);
  const maxDirs = options.maxDirs ?? DEFAULT_MAX_DIRS;

  const manifestNames = new Set(inspector.manifestFileNames);
  const collected = collectDirectoryMatches<{ kind: "manifest" | "source"; path: string }>(
    rootDir,
    {
      excludedDirs: inspector.excludedDirs,
      maxDirs,
      collect: (entries, currentDir) => {
        const out: { kind: "manifest" | "source"; path: string }[] = [];
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          const fullPath = path.join(currentDir, entry.name);
          if (manifestNames.has(entry.name)) out.push({ kind: "manifest", path: fullPath });
          else if (inspector.isSourceFile(entry.name)) out.push({ kind: "source", path: fullPath });
        }
        return out;
      },
    },
  );

  const manifestPaths = collected.matches.filter((m) => m.kind === "manifest").map((m) => m.path);
  const sourceFiles = collected.matches.filter((m) => m.kind === "source").map((m) => m.path);

  return discoverLanguageProjects(
    rootDir,
    inspector,
    manifestPaths,
    sourceFiles,
    collected.complete,
    collected.visited,
  );
}

type LanguageInspectors = {
  javascript: LanguageProjectInspector<any>;
  python: LanguageProjectInspector<any>;
  rust: LanguageProjectInspector<any>;
};

interface RepositoryDiscoverySnapshot {
  javascript: { manifests: string[]; sources: string[] };
  python: { manifests: string[]; sources: string[] };
  rust: { manifests: string[]; sources: string[] };
  complete: boolean;
  visited: number;
}

export function scanRepository(
  rootDirInput: string,
  inspectors: LanguageInspectors,
  options: DiscoverProjectsOptions = {},
): RepositoryDiscoverySnapshot {
  const rootDir = path.resolve(rootDirInput);
  const maxDirs = options.maxDirs ?? DEFAULT_MAX_DIRS;

  const allInspectors = [inspectors.javascript, inspectors.python, inspectors.rust];
  const manifestNameToLang = new Map<string, string>();
  for (const insp of allInspectors) {
    for (const name of insp.manifestFileNames) {
      manifestNameToLang.set(name, insp.language);
    }
  }

  const collected = collectDirectoryMatches<{
    lang: string;
    kind: "manifest" | "source";
    path: string;
  }>(rootDir, {
    excludedDirs: Array.from(new Set(allInspectors.flatMap((i) => [...i.excludedDirs]))),
    maxDirs,
    collect: (entries, currentDir) => {
      const out: { lang: string; kind: "manifest" | "source"; path: string }[] = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const fullPath = path.join(currentDir, entry.name);
        const lang = manifestNameToLang.get(entry.name);
        if (lang) {
          out.push({ lang, kind: "manifest", path: fullPath });
        } else {
          for (const insp of allInspectors) {
            if (insp.isSourceFile(entry.name)) {
              out.push({ lang: insp.language, kind: "source", path: fullPath });
              break;
            }
          }
        }
      }
      return out;
    },
  });

  const result: RepositoryDiscoverySnapshot = {
    javascript: { manifests: [], sources: [] },
    python: { manifests: [], sources: [] },
    rust: { manifests: [], sources: [] },
    complete: collected.complete,
    visited: collected.visited,
  };

  for (const match of collected.matches) {
    const bucket =
      result[
        match.lang as keyof Pick<RepositoryDiscoverySnapshot, "javascript" | "python" | "rust">
      ];
    if (!bucket) continue;
    if (match.kind === "manifest") bucket.manifests.push(match.path);
    else bucket.sources.push(match.path);
  }
  result.javascript.sources.sort();
  result.python.sources.sort();
  result.rust.sources.sort();

  return result;
}

export function discoverRepositoryProjects(
  rootDirInput: string,
  inspectors: LanguageInspectors,
  options: DiscoverProjectsOptions = {},
): {
  javascript: ProjectDiscoveryResult<any>[];
  python: ProjectDiscoveryResult<any>[];
  rust: ProjectDiscoveryResult<any>[];
} {
  const rootDir = path.resolve(rootDirInput);
  const snapshot = scanRepository(rootDir, inspectors, options);

  return {
    javascript: discoverLanguageProjects(
      rootDir,
      inspectors.javascript,
      snapshot.javascript.manifests,
      snapshot.javascript.sources,
      snapshot.complete,
      snapshot.visited,
    ),
    python: discoverLanguageProjects(
      rootDir,
      inspectors.python,
      snapshot.python.manifests,
      snapshot.python.sources,
      snapshot.complete,
      snapshot.visited,
    ),
    rust: discoverLanguageProjects(
      rootDir,
      inspectors.rust,
      snapshot.rust.manifests,
      snapshot.rust.sources,
      snapshot.complete,
      snapshot.visited,
    ),
  };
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
