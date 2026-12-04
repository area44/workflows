import * as core from "@actions/core";
import * as io from "@actions/io";
import fs from "node:fs";
import path from "node:path";

import type {
  ExecutionTask,
  ProjectContext,
} from "@/autofix/types";

import { resolveProjectBinary, isExecutableBinary } from "@/autofix/executable-resolver";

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
  resolution?: "project-binary" | "passthrough" | "path";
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
};

const PACKAGE_NAMES: Record<string, string> = {
  biome: "@biomejs/biome",
  eslint: "eslint",
  prettier: "prettier",
  oxlint: "oxlint",
  oxfmt: "oxfmt",
};

export function getPinnedVersion(toolId: string): string | undefined {
  return PINNED_VERSIONS[toolId];
}

export function getPackageName(toolId: string): string | undefined {
  return PACKAGE_NAMES[toolId];
}

export function getNpxCommand(toolId: string, args: string[]): string {
  const pkg = getPackageName(toolId);
  const version = getPinnedVersion(toolId);
  if (!pkg || !version) {
    throw new Error(`No pinned version or package name for tool: ${toolId}`);
  }
  return `npx --yes ${pkg}@${version} ${args.join(" ")}`;
}

export async function resolveToolExecutable(
  cwd: string,
  toolId: string,
  executable: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{ path: string | undefined; source: ToolProvisioningSource }> {
  const projectBinary = await resolveProjectBinary(cwd, executable, platform);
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
  } catch {
    // Not on PATH
  }

  return { path: undefined, source: "path" };
}

export function requiresProjectDependencies(
  toolId: string,
  task: ExecutionTask,
  resolvedSource?: ToolProvisioningSource,
): boolean {
  const source = task.resolution ?? "project-binary";
  if (source === "npx") {
    return false;
  }
  if (toolId === "vite-plus") {
    return false;
  }
  if (toolId === "npm-scripts") {
    return false;
  }
  if (toolId === "cargo" || toolId === "rustfmt" || toolId === "clippy") {
    return false;
  }
  if (toolId === "ruff") {
    return false;
  }
  // If the tool was resolved and found locally (project-binary or path), no install needed
  if (resolvedSource === "project-binary" || resolvedSource === "path") {
    return false;
  }
  return true;
}

export async function provisionTool(
  cwd: string,
  task: ExecutionTask,
  context: ProjectContext,
): Promise<ResolvedTool> {
  const toolId = task.toolId;
  const executable = task.executable;
  const args = task.args;
  const requiredPackage = task.requiredPackage;

  // Script adapter tasks (npm-scripts) run package manager commands directly.
  // They don't need tool provisioning - the package manager is already set up by the Action.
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

  const source = task.resolution ?? "project-binary";

  if (source === "npx") {
    const pkg = getPackageName(toolId);
    const version = getPinnedVersion(toolId);
    if (!pkg || !version) {
      throw new Error(`No npx provisioning config for tool: ${toolId}`);
    }
    const npxArgs = [pkg + "@" + version, ...args];
    core.info(`Provisioning ${task.toolName} via npx: ${pkg}@${version}`);
    return {
      toolId,
      toolName: task.toolName ?? toolId,
      executable: "npx",
      args: npxArgs,
      source: "npx",
      version,
      requiresProjectInstall: false,
      provisioningCommand: `npx --yes ${pkg}@${version} ${args.join(" ")}`,
    };
  }

  const { path: resolvedPath, source: resolvedSource } = await resolveToolExecutable(cwd, toolId, executable);

  if (resolvedPath) {
    if (resolvedSource === "project-binary") {
      core.info(`Using project-local ${task.toolName}: ${resolvedPath}`);
      return {
        toolId,
        toolName: task.toolName ?? toolId,
        executable: resolvedPath,
        args,
        source: "project-binary",
        requiresProjectInstall: requiresProjectDependencies(toolId, task, "project-binary"),
      };
    } else {
      core.info(`Using ${task.toolName} from PATH: ${resolvedPath}`);
      return {
        toolId,
        toolName: task.toolName ?? toolId,
        executable: resolvedPath,
        args,
        source: "path",
        requiresProjectInstall: requiresProjectDependencies(toolId, task, "path"),
      };
    }
  }

  if (source === "project-binary" || source === "project-dependency") {
    if (requiredPackage) {
      const pkg = getPackageName(toolId) ?? requiredPackage;
      const version = getPinnedVersion(toolId);
      if (version) {
        core.info(`Project dependency for ${task.toolName} not found; provisioning via npx: ${pkg}@${version}`);
        const npxArgs = [pkg + "@" + version, ...args];
        return {
          toolId,
          toolName: task.toolName ?? toolId,
          executable: "npx",
          args: npxArgs,
          source: "npx",
          version,
          requiresProjectInstall: false,
          provisioningCommand: `npx --yes ${pkg}@${version} ${args.join(" ")}`,
        };
      }
    }
    core.info(`${task.toolName} not available; project dependency installation required`);
    return {
      toolId,
      toolName: task.toolName ?? toolId,
      executable,
      args,
      source: "project-dependency",
      requiresProjectInstall: true,
    };
  }

  if (toolId === "vite-plus") {
    return {
      toolId,
      toolName: task.toolName ?? toolId,
      executable,
      args,
      source: "action-setup",
      requiresProjectInstall: false,
    };
  }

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
): ToolProvisioningRequirement[] {
  const seen = new Set<string>();
  const requirements: ToolProvisioningRequirement[] = [];

  for (const task of tasks) {
    const key = `${task.toolId}:${task.resolution ?? "project-binary"}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const requiresDeps = requiresProjectDependencies(task.toolId, task);
    requirements.push({
      toolId: task.toolId,
      toolName: task.toolName ?? task.toolId,
      required: true,
      executable: task.executable,
      version: getPinnedVersion(task.toolId),
      packageName: getPackageName(task.toolId) ?? task.requiredPackage,
      requiresProjectDependencies: requiresDeps,
      resolution: task.resolution,
    });
  }

  return requirements;
}

export function logProvisioningPlan(requirements: ToolProvisioningRequirement[]): void {
  for (const req of requirements) {
    const source = req.resolution ?? "project-binary";
    let msg = `Tool: ${req.toolName} (${req.toolId})`;
    msg += ` | Required: ${req.required}`;
    msg += ` | Resolution: ${source}`;
    if (req.version) msg += ` | Pinned version: ${req.version}`;
    if (req.packageName) msg += ` | Package: ${req.packageName}`;
    msg += ` | Needs project deps: ${req.requiresProjectDependencies}`;
    core.info(msg);
  }
}