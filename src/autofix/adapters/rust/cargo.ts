import { getExecOutput } from "@actions/exec";
import path from "node:path";

import type {
  AdapterDetectionResult,
  Capability,
  ExecutionMode,
  ExecutionTask,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import {
  hasRustProject,
  inspectRustProject,
  parseToml,
  parseTomlFile,
  type RustProjectContext,
} from "@/rust-env";
import { isObject } from "@/rust-env";

const DEPENDENCY_TABLE_KEYS = ["dependencies", "dev-dependencies", "build-dependencies"] as const;

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function cargoFormatFailure(displayCmd: string): string {
  return `Cargo command "${displayCmd}" failed. Check Rust toolchain and Cargo configuration.`;
}

function cargoTask(id: string, args: string[], cwd: string, description: string): ExecutionTask {
  return {
    id,
    toolId: "cargo",
    capability: "autofix",
    executable: "cargo",
    args,
    cwd,
    mode: "fix",
    description,
    resolution: "path",
    formatFailure: (_displayCmd: string): string => cargoFormatFailure(_displayCmd),
  };
}

interface ChangeDetection {
  base: string;
  root: string;
  manifests: string[];
}

async function runGit(cwd: string, args: string[]): Promise<{ exitCode: number; stdout: string }> {
  try {
    const result = await getExecOutput("git", args, { cwd, ignoreReturnCode: true });
    return { exitCode: result.exitCode, stdout: result.stdout ?? "" };
  } catch {
    return { exitCode: 1, stdout: "" };
  }
}

async function findMergeBase(cwd: string): Promise<string | null> {
  const upstream = await runGit(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const ref = upstream.exitCode === 0 ? upstream.stdout.trim() : "";
  if (!ref) {
    const headMinus = await runGit(cwd, ["rev-parse", "--verify", "HEAD~1"]);
    return headMinus.exitCode === 0 ? headMinus.stdout.trim() : null;
  }
  const base = await runGit(cwd, ["merge-base", "HEAD", ref]);
  return base.exitCode === 0 ? base.stdout.trim() : null;
}

async function getChangedManifests(cwd: string, base: string): Promise<string[]> {
  const result = await runGit(cwd, [
    "diff",
    "--name-only",
    "-z",
    `${base}..HEAD`,
    "--",
    "**/Cargo.toml",
  ]);
  if (result.exitCode !== 0) {
    return [];
  }
  return result.stdout
    .split("\u0000")
    .filter(Boolean)
    .map((rel) => path.resolve(cwd, rel));
}

async function detectChanges(cwd: string): Promise<ChangeDetection | null> {
  const base = await findMergeBase(cwd);
  if (!base) {
    return null;
  }
  const rootResult = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  const root = rootResult.exitCode === 0 ? rootResult.stdout.trim() : cwd;
  const manifests = await getChangedManifests(cwd, base);
  return { base, root, manifests };
}

function collectDependencyTables(data: Record<string, unknown>): Record<string, unknown>[] {
  const tables: Record<string, unknown>[] = [];
  for (const key of DEPENDENCY_TABLE_KEYS) {
    if (isObject(data[key])) {
      tables.push(data[key] as Record<string, unknown>);
    }
  }
  if (isObject(data.target)) {
    for (const target of Object.values(data.target)) {
      if (!isObject(target)) {
        continue;
      }
      for (const key of DEPENDENCY_TABLE_KEYS) {
        if (isObject(target[key])) {
          tables.push(target[key] as Record<string, unknown>);
        }
      }
    }
  }
  return tables;
}

function dependencyNames(data: Record<string, unknown> | null): Set<string> {
  const names = new Set<string>();
  if (!data) {
    return names;
  }
  for (const table of collectDependencyTables(data)) {
    for (const name of Object.keys(table)) {
      names.add(name);
    }
  }
  return names;
}

function dependencyValue(data: Record<string, unknown> | null, name: string): unknown {
  if (!data) {
    return undefined;
  }
  for (const table of collectDependencyTables(data)) {
    if (name in table) {
      return table[name];
    }
  }
  return undefined;
}

async function changedPackages(manifests: string[], base: string, root: string): Promise<string[]> {
  const changed = new Set<string>();
  for (const manifest of manifests) {
    const rel = path.relative(root, manifest).replace(/\\/g, "/");
    const show = await runGit(root, ["show", `${base}:${rel}`]);
    if (show.exitCode !== 0) {
      continue;
    }
    const old = parseToml(show.stdout);
    const current = parseTomlFile(manifest);
    const oldNames = dependencyNames(
      old?.success === true ? (old.data as Record<string, unknown>) : null,
    );
    const curNames = dependencyNames(
      current?.success === true ? (current.data as Record<string, unknown>) : null,
    );
    for (const name of new Set([...oldNames, ...curNames])) {
      const inOld = oldNames.has(name);
      const inCurrent = curNames.has(name);
      if (inOld !== inCurrent) {
        changed.add(name);
        continue;
      }
      const oldValue = dependencyValue(
        old?.success === true ? (old.data as Record<string, unknown>) : null,
        name,
      );
      const currentValue = dependencyValue(
        current?.success === true ? (current.data as Record<string, unknown>) : null,
        name,
      );
      if (JSON.stringify(oldValue) !== JSON.stringify(currentValue)) {
        changed.add(name);
      }
    }
  }
  return Array.from(changed);
}

function syncTasks(ctx: RustProjectContext, cwd: string): ExecutionTask[] {
  const lockDir = ctx.cargoLockDir ?? ctx.workspaceRootDir ?? ctx.cargoTomlDir ?? cwd;
  const tasks: ExecutionTask[] = [];
  if (!ctx.hasCargoLock) {
    tasks.push(
      cargoTask(
        "cargo-generate-lockfile",
        ["generate-lockfile"],
        lockDir,
        "Cargo: generate lockfile",
      ),
    );
  } else {
    const args: string[] = ["update"];
    tasks.push(cargoTask("cargo-sync-lockfile", args, lockDir, "Cargo: sync lockfile"));
  }
  return tasks;
}

export class CargoAdapter implements ToolAdapter {
  public readonly id = "cargo";
  public readonly name = "Cargo";
  public readonly capabilities: readonly Capability[] = ["autofix"];

  public detect(context: ProjectContext): AdapterDetectionResult {
    const hasProject = context.rust?.hasProject ?? hasRustProject(context.cwd);
    if (!hasProject) {
      return { detected: false, reason: "no Rust/Cargo project detected" };
    }
    return { detected: true, reason: "Cargo project detected" };
  }

  public async plan(context: ProjectContext, mode: ExecutionMode): Promise<ExecutionTask[]> {
    if (mode !== "fix") {
      return [];
    }

    const ctx = context.rust?.inspection ?? inspectRustProject(context.cwd);
    const hasProject = context.rust?.hasProject ?? hasRustProject(context.cwd, { ctx });
    if (!hasProject) {
      return [];
    }
    const changes = await detectChanges(context.cwd);
    const syncNeeded = !ctx.hasCargoLock || (changes?.manifests.length ?? 0) > 0;
    if (!syncNeeded) {
      return [];
    }

    if (!ctx.hasCargoLock) {
      return syncTasks(ctx, context.cwd);
    }

    const packages = changes
      ? await changedPackages(changes.manifests, changes.base, changes.root)
      : [];
    const args =
      packages.length > 0 ? ["update", ...packages.flatMap((p) => ["-p", p])] : ["update"];
    return [cargoTask("cargo-sync-lockfile", args, context.cwd, "Cargo: sync lockfile")];
  }
}

export { toError };
