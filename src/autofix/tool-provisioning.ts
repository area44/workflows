import * as core from "@actions/core";
import * as io from "@actions/io";
import fs from "node:fs";
import path from "node:path";
import { intersects, satisfies, validRange } from "semver";

import type { ExecutionTask, ProjectContext, ExecutableResolution } from "@/autofix/types";

import { resolveProjectBinary, resolveProjectLocalBinary } from "@/autofix/executable-resolver";
import { hasVitePlusDependency, type JsPackageManifest } from "@/javascript-env";

export type ToolProvisioningSource =
  | "project-binary"
  | "project-dependency"
  | "npx"
  | "path"
  | "action-setup"
  | "runtime-component";

export interface ToolProvisioningRequirement {
  toolId: string;
  toolName: string;
  required: boolean;
  executable: string;
  version?: string;
  packageName?: string;
  requiresProjectDependencies?: boolean;
  resolution?: ExecutableResolution;
  provisioningSource?: ToolProvisioningSource;
}

export interface ResolvedTool {
  toolId: string;
  toolName: string;
  executable: string;
  args: string[];
  source: ToolProvisioningSource;
  version?: string;
  requiresProjectInstall: boolean;
  provisioningCommand?: string;
}

const PINNED_VERSIONS: Record<string, string> = {
  biome: "1.9.4",
  eslint: "9.15.0",
  prettier: "3.4.1",
  oxlint: "0.12.0",
  oxfmt: "0.7.0",
  "vite-plus": "1.8.0",
};

const PACKAGE_NAMES: Record<string, string> = {
  biome: "@biomejs/biome",
  eslint: "eslint",
  prettier: "prettier",
  oxlint: "oxlint",
  oxfmt: "oxfmt",
  "vite-plus": "vite-plus",
};

export function getPinnedVersion(toolId: string): string | undefined {
  return PINNED_VERSIONS[toolId];
}

export function getPackageName(toolId: string): string | undefined {
  return PACKAGE_NAMES[toolId];
}

function hasProjectDependency(pkg: JsPackageManifest | undefined, depName: string): boolean {
  if (!pkg) return false;
  return Boolean(
    pkg.dependencies?.[depName] ||
    pkg.devDependencies?.[depName] ||
    pkg.peerDependencies?.[depName] ||
    pkg.optionalDependencies?.[depName],
  );
}

export function readPackageJson(dir: string): JsPackageManifest | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as JsPackageManifest;
  } catch {
    return undefined;
  }
}

/**
 * A tool declared in any folded workspace member is treated as a project dependency:
 * installing at the workspace root resolves the whole workspace (npm/yarn/pnpm workspaces).
 */
/**
 * Scope-aware dependency detection: a task is considered to declare a dependency
 * only when its own package.json or the folded workspace root (provisioningCwd)
 * declares it. Other workspace members' declarations do not count, because their
 * binaries are not guaranteed to be hoisted to the root node_modules/.bin.
 */
function hasProjectDependencyInScope(
  task: ExecutionTask,
  context: ProjectContext,
  pkgName: string,
): boolean {
  if (hasProjectDependency(readPackageJson(task.cwd), pkgName)) return true;
  if (task.provisioningCwd && task.provisioningCwd !== task.cwd) {
    if (hasProjectDependency(readPackageJson(task.provisioningCwd), pkgName)) return true;
  }
  // The in-memory root manifest (context.javascript.env.packageJson) covers the
  // workspace root even when no provisioningCwd is set or the manifest is not on
  // disk (e.g. unit tests / in-memory contexts).
  if (hasProjectDependency(context.javascript?.env.packageJson, pkgName)) return true;
  return false;
}

function hasVitePlusDependencyInScope(task: ExecutionTask, context: ProjectContext): boolean {
  if (hasVitePlusDependency(readPackageJson(task.cwd))) return true;
  if (task.provisioningCwd && task.provisioningCwd !== task.cwd) {
    if (hasVitePlusDependency(readPackageJson(task.provisioningCwd))) return true;
  }
  if (hasVitePlusDependency(context.javascript?.env.packageJson)) return true;
  return false;
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

/**
 * Returns the declared version range for `depName` in a manifest, or undefined when
 * the package is not declared in any dependency field.
 */
function manifestDependencyRange(
  pkg: JsPackageManifest | undefined,
  depName: string,
): string | undefined {
  if (!pkg) return undefined;
  for (const field of DEPENDENCY_FIELDS) {
    const range = pkg[field]?.[depName];
    if (range) return range;
  }
  return undefined;
}

function manifestDeclares(pkg: JsPackageManifest | undefined, depName: string): boolean {
  return Boolean(manifestDependencyRange(pkg, depName));
}

/**
 * Resolves a relative `file:`/`link:` specifier against the manifest directory that
 * declares it. Remote tarball URLs and non-directory specifiers return undefined so the
 * caller fails closed instead of assuming the root copy is equivalent.
 */
function resolveLocalSpecifierPath(
  specifier: string,
  baseDir: string | undefined,
): string | undefined {
  if (!baseDir) return undefined;
  const match = /^(file|link):(.*)$/.exec(specifier.trim());
  if (!match) return undefined;
  const target = match[2];
  if (!target) return undefined;
  if (target.startsWith(".") || path.isAbsolute(target)) {
    return path.resolve(baseDir, target);
  }
  return undefined;
}

/**
 * Compares non-semver dependency specifiers from two different manifests. A specifier is
 * only considered compatible when both are local `link:` paths that resolve to the same
 * absolute location (link: creates a symlink, so the installed binary IS the source).
 *
 * `file:` specifiers are NOT considered compatible even when paths match: package managers
 * copy file: dependencies into node_modules, and the copy may be stale relative to the
 * source. Without verifying the actually installed package matches the declared source,
 * the root binary cannot be trusted, so we fail closed and require provisioning at the
 * correct scope.
 *
 * `workspace:*`, git URLs, npm aliases, and tarball URLs cannot be proven equivalent from
 * the manifest strings alone, so they fail closed.
 */
function nonSemverSpecifiersCompatible(
  memberRange: string,
  rootRange: string,
  memberScope: string | undefined,
  rootScope: string | undefined,
): boolean {
  const memberMatch = /^(file|link):(.*)$/.exec(memberRange.trim());
  const rootMatch = /^(file|link):(.*)$/.exec(rootRange.trim());
  if (!memberMatch || !rootMatch) return false;

  // file: and link: have different installation semantics; require the same protocol.
  if (memberMatch[1] !== rootMatch[1]) return false;

  // Only link: (symlink) specifiers can be trusted when paths match. file: (copy)
  // specifiers may produce stale copies in node_modules, so fail closed.
  if (memberMatch[1] !== "link") return false;

  const memberPath = resolveLocalSpecifierPath(memberRange, memberScope);
  const rootPath = resolveLocalSpecifierPath(rootRange, rootScope);
  if (!memberPath || !rootPath) return false;

  const normalizedMember = path.resolve(memberPath);
  const normalizedRoot = path.resolve(rootPath);
  return process.platform === "win32"
    ? normalizedMember.toLowerCase() === normalizedRoot.toLowerCase()
    : normalizedMember === normalizedRoot;
}

/**
 * Whether a binary resolved from the folded workspace root may be used for a task that
 * runs in a member. A member that declares its own dependency must not silently use the
 * root's copy when the declared version ranges do not intersect (e.g. member wants
 * ESLint 8, root only provides ESLint 9). Uses semver range intersection so partial
 * overlaps and 0.x ranges are handled correctly.
 *
 * Non-semver specifiers (`workspace:*`, `file:`, `link:`, git URLs) are compared by
 * resolving relative paths against each manifest's directory. Identical strings are not
 * enough: the same relative specifier can point at different directories from the root
 * and a member. When compatibility cannot be established safely, the root binary is not
 * used and the task requires a project install instead.
 */
function readInstalledPackageVersion(
  scope: string | undefined,
  pkgName: string,
): string | undefined {
  if (!scope) return undefined;
  try {
    const pkgPath = path.join(scope, "node_modules", ...pkgName.split("/"), "package.json");
    const manifest = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    return typeof manifest.version === "string" ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

export function rootBinaryIsCompatibleWithMember(
  memberManifest: JsPackageManifest | undefined,
  rootManifest: JsPackageManifest | undefined,
  pkgName: string | undefined,
  rootScope: string | undefined,
  memberScope?: string,
): boolean {
  if (!pkgName) return true; // no declared package to conflict with the root copy
  const memberDeclares = manifestDeclares(memberManifest, pkgName);
  if (!memberDeclares) {
    // Member has no version preference: inherit root's copy only if root actually
    // declares the package and the installed root version satisfies root's own
    // declared range. A binary present only transitively (never declared) must not
    // be used, so fall through to the pinned-version provisioning path.
    if (!rootManifest || !manifestDeclares(rootManifest, pkgName)) return false;
    const rootRange = manifestDependencyRange(rootManifest, pkgName);
    const installedVersion = readInstalledPackageVersion(rootScope, pkgName);
    if (!rootRange || !installedVersion) return false;
    return satisfies(installedVersion, rootRange);
  }
  if (!rootManifest || !manifestDeclares(rootManifest, pkgName)) return false;

  const memberRange = manifestDependencyRange(memberManifest, pkgName);
  const rootRange = manifestDependencyRange(rootManifest, pkgName);
  if (!memberRange || !rootRange) return false;

  // Only compare with semver when both specifiers are valid semver ranges. For
  // workspace/file/link/git specifiers semver cannot decide, so resolve local paths
  // against their declaring manifests and fail closed when equivalence cannot be shown.
  if (!validRange(memberRange) || !validRange(rootRange)) {
    return nonSemverSpecifiersCompatible(memberRange, rootRange, memberScope, rootScope);
  }
  if (!intersects(memberRange, rootRange)) return false;

  // Ranges intersecting is necessary but not sufficient: the binary actually
  // installed at the root must satisfy the member's declared range. If the
  // installed version cannot be determined, do not trust the root binary.
  const installedVersion = readInstalledPackageVersion(rootScope, pkgName);
  if (!installedVersion) return false;
  return satisfies(installedVersion, memberRange);
}

export function requiresProjectDependencies(
  toolId: string,
  task: ExecutionTask,
  context: ProjectContext,
  resolvedSource: ToolProvisioningSource,
): boolean {
  if (toolId === "npm-scripts") {
    return false;
  }
  if (toolId === "cargo" || toolId === "rustfmt" || toolId === "clippy") {
    return false;
  }
  if (toolId === "ruff") {
    return false;
  }
  if (resolvedSource === "project-binary" || resolvedSource === "path") {
    return false;
  }
  if (
    resolvedSource === "npx" ||
    resolvedSource === "action-setup" ||
    resolvedSource === "runtime-component"
  ) {
    return false;
  }
  // resolvedSource is "project-dependency" here
  if (toolId === "vite-plus") {
    // Declared under `vite-plus` or a `@voidzero-dev/vite-plus*` package name.
    return hasVitePlusDependencyInScope(task, context);
  }
  const pkgName = getPackageName(toolId) ?? task.requiredPackage;
  if (pkgName && hasProjectDependencyInScope(task, context, pkgName)) {
    return true;
  }
  return false;
}

export async function resolveToolExecutable(
  cwd: string,
  toolId: string,
  executable: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{ path: string | undefined; source: ToolProvisioningSource }> {
  const projectBinary = resolveProjectLocalBinary(cwd, executable, platform);
  if (projectBinary) {
    return { path: projectBinary, source: "project-binary" };
  }

  try {
    const pathBin = await io.which(executable, false);
    if (pathBin) {
      if (platform === "win32") {
        const pathExt = path.extname(pathBin).toLowerCase();
        const SUPPORTED_WIN_EXTENSIONS = new Set([".cmd", ".bat", ".exe"]);
        if (pathExt && !SUPPORTED_WIN_EXTENSIONS.has(pathExt)) {
          return { path: undefined, source: "path" };
        }
      }
      return { path: pathBin, source: "path" };
    }
  } catch {}

  return { path: undefined, source: "path" };
}

function buildNpxArgs(pkg: string, version: string, args: string[]): string[] {
  return ["--yes", pkg + "@" + version, ...args];
}

function buildVitePlusNpxArgs(version: string, executable: string, args: string[]): string[] {
  // The vite-plus package ships multiple binaries (vp/vpr/vpx) and none is named
  // `vite-plus`, so the plain `npx vite-plus@<version> ...` form fails with
  // "could not determine executable to run". Select the `vp` binary explicitly.
  return ["--yes", "--package", `vite-plus@${version}`, executable, ...args];
}

export async function provisionTool(
  task: ExecutionTask,
  context: ProjectContext,
): Promise<ResolvedTool> {
  const toolId = task.toolId;
  const executable = task.executable;
  const args = task.args;
  const requiredPackage = task.requiredPackage;
  const taskCwd = task.cwd || context.cwd;

  if (toolId === "npm-scripts") {
    return {
      toolId,
      toolName: task.toolName ?? toolId,
      executable,
      args,
      source: "path",
      requiresProjectInstall: false,
    };
  }

  const pkgName = getPackageName(toolId) ?? requiredPackage;
  const declaredInProject =
    toolId === "vite-plus"
      ? hasVitePlusDependencyInScope(task, context)
      : Boolean(pkgName && hasProjectDependencyInScope(task, context, pkgName));

  // A declared tool that is not installed locally must be installed as a project dependency,
  // even when a global/PATH copy exists. Falling back to PATH would silently use a different
  // version (or an unrelated global binary) instead of the project's declared tool.
  // Resolve binaries member-first: a member's own node_modules/.bin takes precedence
  // over the folded workspace root, so a member with a different tool version keeps
  // its own binary. The workspace root is only consulted as a fallback.
  const provisioningCwd = task.provisioningCwd;
  const rootScope = provisioningCwd && provisioningCwd !== taskCwd ? provisioningCwd : undefined;

  // Resolve per scope, but never let the root binary satisfy a member whose declared
  // version range does not intersect the root's (see rootBinaryIsCompatibleWithMember).
  const memberManifest = readPackageJson(taskCwd);
  const rootManifest = rootScope ? readPackageJson(rootScope) : undefined;
  const rootFallbackAllowed = rootScope
    ? rootBinaryIsCompatibleWithMember(memberManifest, rootManifest, pkgName, rootScope, taskCwd)
    : true;

  const memberLocal = resolveProjectLocalBinary(taskCwd, executable, process.platform);
  const rootLocal =
    rootFallbackAllowed && rootScope
      ? resolveProjectLocalBinary(rootScope, executable, process.platform)
      : undefined;
  const hasLocalBinary = Boolean(memberLocal || rootLocal);

  if (declaredInProject && !hasLocalBinary) {
    core.info(
      `${task.toolName} is declared in the project but not installed; installing project dependencies`,
    );
    return {
      toolId,
      toolName: task.toolName ?? toolId,
      executable,
      args,
      source: "project-dependency",
      requiresProjectInstall: true,
    };
  }

  const resolution = task.resolution ?? "project-binary";

  // Resolve binary member-first, then fall back to the folded workspace root
  // (only when the root binary is compatible with the member's declared version).
  async function resolveAcrossScopes(): Promise<{
    path: string | undefined;
    source: ToolProvisioningSource;
  }> {
    if (memberLocal) return { path: memberLocal, source: "project-binary" };
    if (rootLocal) return { path: rootLocal, source: "project-binary" };
    // No local binary in either allowed scope: fall back to PATH (resolved from the task scope).
    const pathBin = await resolveProjectBinary(taskCwd, executable, process.platform);
    return pathBin ? { path: pathBin, source: "path" } : { path: undefined, source: "path" };
  }

  if (resolution === "passthrough") {
    const { path: resolvedPath, source: resolvedSource } = await resolveAcrossScopes();
    if (resolvedPath) {
      const requiresDeps = requiresProjectDependencies(toolId, task, context, resolvedSource);
      return {
        toolId,
        toolName: task.toolName ?? toolId,
        executable: resolvedPath,
        args,
        source: resolvedSource,
        requiresProjectInstall: requiresDeps,
      };
    }
    throw new Error(
      `Required tool '${task.toolName}' (${executable}) is not available in PATH or project. ` +
        `Ensure it is installed or declared as a project dependency.`,
    );
  }

  const { path: resolvedPath, source: resolvedSource } = await resolveAcrossScopes();

  if (resolvedPath) {
    const requiresDeps = requiresProjectDependencies(toolId, task, context, resolvedSource);
    return {
      toolId,
      toolName: task.toolName ?? toolId,
      executable: resolvedPath,
      args,
      source: resolvedSource,
      requiresProjectInstall: requiresDeps,
    };
  }

  if (declaredInProject) {
    core.info(
      `${task.toolName} declared in project but not installed; project dependency installation required`,
    );
    return {
      toolId,
      toolName: task.toolName ?? toolId,
      executable,
      args,
      source: "project-dependency",
      requiresProjectInstall: true,
    };
  }

  // Tool not declared in project - check if we can provision via npx
  const version = getPinnedVersion(toolId);
  if (pkgName && version) {
    const npxArgs =
      toolId === "vite-plus"
        ? buildVitePlusNpxArgs(version, executable, args)
        : buildNpxArgs(pkgName, version, args);
    core.info(
      `Tool ${task.toolName} not declared in project; provisioning via npx: ${pkgName}@${version}`,
    );
    return {
      toolId,
      toolName: task.toolName ?? toolId,
      executable: "npx",
      args: npxArgs,
      source: "npx",
      version,
      requiresProjectInstall: false,
      provisioningCommand: `npx ${npxArgs.join(" ")}`,
    };
  }

  // Special handling for tools that don't use npx. Vite+ is intentionally not
  // handled here: it is either declared in the project (installed above), found
  // on PATH, or provisioned via the pinned npx package above. There is no
  // action-setup step for Vite+ in the Autofix action.
  if (toolId === "cargo" || toolId === "rustfmt" || toolId === "clippy") {
    return {
      toolId,
      toolName: task.toolName ?? toolId,
      executable,
      args,
      source: "runtime-component",
      requiresProjectInstall: false,
    };
  }

  if (toolId === "ruff") {
    return {
      toolId,
      toolName: task.toolName ?? toolId,
      executable,
      args,
      source: "action-setup",
      requiresProjectInstall: false,
    };
  }

  throw new Error(
    `Required tool '${task.toolName}' (${executable}) is not available in PATH, project, or via npx. ` +
      `Ensure it is installed or declared as a project dependency.`,
  );
}

export function collectProvisioningRequirements(
  tasks: ExecutionTask[],
  context: ProjectContext,
): ToolProvisioningRequirement[] {
  const seen = new Set<string>();
  const requirements: ToolProvisioningRequirement[] = [];

  for (const task of tasks) {
    const key = `${task.toolId}:${task.resolution ?? "project-binary"}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const resolution = task.resolution ?? "project-binary";
    let provisioningSource: ToolProvisioningSource | undefined;
    let requiresDeps = false;

    if (resolution === "passthrough") {
      provisioningSource = "npx";
    } else if (task.toolId === "vite-plus") {
      // Declared Vite+ is installed from the project; otherwise the pinned
      // npx package provides `vp`. Neither relies on an action setup step.
      provisioningSource = hasVitePlusDependencyInScope(task, context)
        ? "project-dependency"
        : "npx";
    } else if (task.toolId === "cargo" || task.toolId === "rustfmt" || task.toolId === "clippy") {
      provisioningSource = "runtime-component";
    } else if (task.toolId === "ruff") {
      provisioningSource = "action-setup";
    } else if (task.toolId === "npm-scripts") {
      provisioningSource = "path";
    }

    if (provisioningSource === undefined) {
      requiresDeps = requiresProjectDependencies(task.toolId, task, context, "project-dependency");
    } else {
      requiresDeps = requiresProjectDependencies(task.toolId, task, context, provisioningSource);
    }

    requirements.push({
      toolId: task.toolId,
      toolName: task.toolName ?? task.toolId,
      required: true,
      executable: task.executable,
      version: getPinnedVersion(task.toolId),
      packageName: getPackageName(task.toolId) ?? task.requiredPackage,
      requiresProjectDependencies: requiresDeps,
      resolution: task.resolution,
      provisioningSource,
    });
  }

  return requirements;
}

export function logProvisioningPlan(requirements: ToolProvisioningRequirement[]): void {
  for (const req of requirements) {
    let msg = `Tool: ${req.toolName} (${req.toolId})`;
    msg += ` | Required: ${req.required}`;
    if (req.resolution) msg += ` | Resolution: ${req.resolution}`;
    if (req.provisioningSource) msg += ` | Provisioning: ${req.provisioningSource}`;
    if (req.version) msg += ` | Pinned version: ${req.version}`;
    if (req.packageName) msg += ` | Package: ${req.packageName}`;
    msg += ` | Needs project deps: ${req.requiresProjectDependencies}`;
    core.info(msg);
  }
}
