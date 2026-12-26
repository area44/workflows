import fs from "node:fs";
import path from "node:path";

import type {
  AdapterDetectionResult,
  Capability,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";
import type { JsPackageManifest } from "@/javascript-env";

import { resolveProjectBinary } from "@/autofix/executable-resolver";

function hasDependency(pkg: JsPackageManifest | undefined, depName: string): boolean {
  if (!pkg) return false;
  return Boolean(
    pkg.dependencies?.[depName] ||
    pkg.devDependencies?.[depName] ||
    pkg.peerDependencies?.[depName] ||
    pkg.optionalDependencies?.[depName],
  );
}

function hasAnyConfigFile(cwd: string, filenames: string[]): boolean {
  for (const f of filenames) {
    if (fs.existsSync(path.join(cwd, f))) {
      return true;
    }
  }
  return false;
}

export interface DetectToolOptions {
  toolId: string;
  toolName: string;
  executable: string;
  requiredPackage: string;
  hasConfig: boolean;
  extraPackages?: string[];
  platform?: NodeJS.Platform;
}

export async function detectToolAvailability(
  context: ProjectContext,
  options: DetectToolOptions,
): Promise<AdapterDetectionResult> {
  const { toolName, executable, requiredPackage, hasConfig, extraPackages, platform } = options;
  const pkg = context.javascript?.env?.packageJson;
  const packagesToCheck = [requiredPackage, ...(extraPackages ?? [])];
  const hasDep = packagesToCheck.some((dep) => hasDependency(pkg, dep));

  if (!hasConfig) {
    if (hasDep) {
      const suffix = toolName === "Biome" ? " file" : "";
      return {
        detected: false,
        reason: `${toolName} dependency present without configuration${suffix}`,
        hasConfig: false,
        hasDependency: true,
        isExecutableAvailable: false,
        isEligible: false,
      };
    }
    return {
      detected: false,
      reason: `no ${toolName} dependency or configuration`,
      hasConfig: false,
      hasDependency: false,
      isExecutableAvailable: false,
      isEligible: false,
    };
  }

  const resolvedBin = await resolveProjectBinary(context.cwd, executable, platform);
  const hasExec = Boolean(resolvedBin);

  // Toolchain explicitly configured (hasConfig): always detected.
  // isEligible = true only when executable is available or dependency is declared.
  // If config exists but no exec and no dep, we still claim the capability but mark ineligible
  // so planner skips with a clear reason instead of falling back to Vite+.
  if (hasDep) {
    return {
      detected: true,
      reason: `${toolName} dependency and configuration detected`,
      hasConfig: true,
      hasDependency: true,
      isExecutableAvailable: hasExec,
      isEligible: true,
    };
  }

  if (hasExec) {
    return {
      detected: true,
      reason: `${toolName} configuration detected and executable available`,
      hasConfig: true,
      hasDependency: false,
      isExecutableAvailable: true,
      isEligible: true,
    };
  }

  // Explicitly configured toolchain but no executable and no dependency declared.
  // Return detected=true to claim the capability, isEligible=false so planner skips with reason.
  return {
    detected: true,
    reason: `${toolName} configuration detected but executable is unavailable and dependency is not declared`,
    hasConfig: true,
    hasDependency: false,
    isExecutableAvailable: false,
    isEligible: false,
  };
}

export interface TaskDefinition {
  id: string;
  capability: Capability;
  executable: string;
  args: string[];
  description: string;
}

export interface AdapterConfig {
  id: string;
  name: string;
  capabilities: readonly Capability[];
  executable: string;
  requiredPackage: string;
  extraPackages?: string[];
  configFiles: string[];
  pkgConfigKeys?: string[];
  fixTasks: TaskDefinition[];
  customDetect?: (
    context: ProjectContext,
  ) => Promise<AdapterDetectionResult> | AdapterDetectionResult;
  customPlan?: (context: ProjectContext) => Promise<ExecutionTask[]>;
}

interface ToolOwnership {
  rootEligible: boolean;
  memberDirs: string[];
}

function readPackageJson(dir: string): JsPackageManifest | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as JsPackageManifest;
  } catch {
    return undefined;
  }
}

async function directoryToolState(
  dir: string,
  config: AdapterConfig,
): Promise<{ configured: boolean; declared: boolean; hasExecutable: boolean }> {
  const pkg = readPackageJson(dir);
  const declared = pkg
    ? hasDependency(pkg, config.requiredPackage) ||
      (config.extraPackages ?? []).some((dep) => hasDependency(pkg, dep))
    : false;
  const configured =
    Boolean(pkg && config.pkgConfigKeys?.some((key) => pkg[key])) ||
    config.configFiles.some((file) => fs.existsSync(path.join(dir, file)));
  // NOTE: resolveProjectBinary is async (PATH fallback). Await it here so a
  // config-only member with no declared dependency and no executable is not
  // wrongly treated as eligible (Boolean of a pending promise is always true).
  const hasExecutable = Boolean(await resolveProjectBinary(dir, config.executable));
  return { configured, declared, hasExecutable };
}

/**
 * Resolves whether an explicit tool is configured at the workspace root or only in one or
 * more folded workspace members. A tool is eligible when it has configuration and either a
 * declared dependency or an executable; configuration alone without either is not eligible
 * (and must not block the fallback for the other capability).
 */
async function resolveToolOwnership(
  context: ProjectContext,
  config: AdapterConfig,
): Promise<ToolOwnership> {
  const root = await directoryToolState(context.cwd, config);
  const rootEligible = root.configured && (root.declared || root.hasExecutable);
  const memberDirs: string[] = [];
  for (const dir of context.javascript?.memberDirs ?? []) {
    const state = await directoryToolState(dir, config);
    if (state.configured && (state.declared || state.hasExecutable)) {
      memberDirs.push(dir);
    }
  }
  return { rootEligible, memberDirs };
}

export abstract class BaseToolAdapter implements ToolAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly capabilities: readonly Capability[];
  protected readonly config: AdapterConfig;

  constructor(config: AdapterConfig) {
    this.id = config.id;
    this.name = config.name;
    this.capabilities = config.capabilities;
    this.config = config;
  }

  public async detect(context: ProjectContext): Promise<AdapterDetectionResult> {
    const rootResult = await this.detectRoot(context);
    if (rootResult.detected && rootResult.isEligible !== false) return rootResult;
    const ownership = await resolveToolOwnership(context, this.config);
    if (ownership.rootEligible) return rootResult;
    if (ownership.memberDirs.length > 0) {
      return {
        detected: true,
        reason: `${this.name} configured in workspace member(s)`,
        hasConfig: true,
        hasDependency: true,
        isExecutableAvailable: false,
        isEligible: true,
      };
    }
    return rootResult;
  }

  public async plan(context: ProjectContext): Promise<ExecutionTask[]> {
    if (this.config.customPlan) return this.config.customPlan(context);
    const ownership = await resolveToolOwnership(context, this.config);
    if (ownership.rootEligible) return this.plannedTasksFor(context);
    if (ownership.memberDirs.length > 0) {
      return ownership.memberDirs.flatMap((dir) =>
        this.plannedTasksFor({ ...context, cwd: dir }).map((task) => ({
          ...task,
          provisioningCwd: context.cwd,
        })),
      );
    }
    return this.plannedTasksFor(context);
  }

  private async detectRoot(context: ProjectContext): Promise<AdapterDetectionResult> {
    if (this.config.customDetect) {
      return this.config.customDetect(context);
    }

    const hasPkgConfig = this.config.pkgConfigKeys?.some((key) =>
      Boolean(context.javascript?.env?.packageJson?.[key]),
    );
    const hasConfigFile = hasAnyConfigFile(context.cwd, this.config.configFiles);
    const hasConfig = Boolean(hasPkgConfig || hasConfigFile);

    return detectToolAvailability(context, {
      toolId: this.id,
      toolName: this.name,
      executable: this.config.executable,
      requiredPackage: this.config.requiredPackage,
      extraPackages: this.config.extraPackages,
      hasConfig,
    });
  }

  protected plannedTasksFor(context: ProjectContext): ExecutionTask[] {
    return this.config.fixTasks.map((task) => ({
      id: task.id,
      toolId: this.id,
      toolName: this.name,
      requiredPackage: this.config.requiredPackage,
      capability: task.capability,
      executable: task.executable,
      args: task.args,
      cwd: context.cwd,
      description: task.description,
    }));
  }
}
