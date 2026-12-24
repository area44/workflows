import fs from "node:fs";
import path from "node:path";

import type { AutofixRegistry } from "@/autofix/registry";
import type {
  Capability,
  ExecutionTask,
  LanguageCapabilities,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { hasVitePlusDependency } from "@/javascript-env";

const VITE_PLUS_CONFIG_FILES = [
  "vite.config.ts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs",
];

function isVitePlusConfiguredAtRoot(context: ProjectContext): boolean {
  const pkg = context.javascript?.env?.packageJson;
  if (hasVitePlusDependency(pkg)) {
    return true;
  }
  return VITE_PLUS_CONFIG_FILES.some((file) => fs.existsSync(path.join(context.cwd, file)));
}

interface CandidateTool {
  adapter: ToolAdapter;
  reason?: string;
  scope: string;
  providerId?: string;
}

type ToolRecord = { id: string; name: string; reason?: string; providerId?: string };

function isTaskCapabilityCovered(
  taskCapability: Capability,
  coveredCapabilities: Set<Capability>,
): boolean {
  if (coveredCapabilities.has("autofix")) {
    return true;
  }
  if (taskCapability === "autofix") {
    return (
      coveredCapabilities.has("format") &&
      coveredCapabilities.has("lint") &&
      coveredCapabilities.has("assist")
    );
  }
  return coveredCapabilities.has(taskCapability);
}

export function filterCandidateTasks(
  plannedTasks: ExecutionTask[],
  providerCapabilities: Set<Capability>,
): { kept: ExecutionTask[]; skipped: ExecutionTask[] } {
  const kept: ExecutionTask[] = [];
  const skipped: ExecutionTask[] = [];

  for (const task of plannedTasks) {
    if (isTaskCapabilityCovered(task.capability, providerCapabilities)) {
      skipped.push(task);
    } else {
      kept.push(task);
    }
  }

  return { kept, skipped };
}

export function getOrCreateScopeCapabilities(
  coveredCapabilitiesByScope: Map<string, Set<Capability>>,
  scope: string,
): Set<Capability> {
  let caps = coveredCapabilitiesByScope.get(scope);
  if (!caps) {
    caps = new Set<Capability>();
    coveredCapabilitiesByScope.set(scope, caps);
  }
  return caps;
}

function getLanguageCapabilities(
  providerId: string | undefined,
  scope: string | undefined,
  context: ProjectContext,
): LanguageCapabilities | undefined {
  const id = providerId ?? scope;
  if (!id) return undefined;
  if (id.startsWith("standalone:")) return undefined;
  switch (id) {
    case "javascript":
      return context.javascript?.capabilities;
    case "python":
      return context.python?.capabilities;
    case "rust":
      return context.rust?.capabilities;
    default:
      // Explicit custom scope (not a known provider and not "standalone:*"):
      // Allow all capabilities by returning an "all enabled" status.
      return {
        dependency: { enabled: true, reason: "custom scope enabled" },
        format: { enabled: true, reason: "custom scope enabled" },
        lint: { enabled: true, reason: "custom scope enabled" },
      };
  }
}

function capabilityEnabled(cap: Capability, langCaps: LanguageCapabilities | undefined): boolean {
  if (!langCaps) return false;
  switch (cap) {
    case "dependency":
      return langCaps.dependency.enabled;
    case "format":
      return langCaps.format.enabled;
    case "lint":
      return langCaps.lint.enabled;
    default:
      return true;
  }
}

function allTaskCapabilitiesEnabled(
  task: ExecutionTask,
  langCaps: LanguageCapabilities | undefined,
): boolean {
  if (!langCaps) return true;
  const caps = task.capabilities ? [...task.capabilities, task.capability] : [task.capability];
  return caps.every((cap) => capabilityEnabled(cap, langCaps));
}

function filterTasksByCapability(
  tasks: ExecutionTask[],
  langCaps: LanguageCapabilities | undefined,
): { kept: ExecutionTask[]; skipped: ExecutionTask[] } {
  const kept: ExecutionTask[] = [];
  const skipped: ExecutionTask[] = [];
  for (const task of tasks) {
    if (allTaskCapabilitiesEnabled(task, langCaps)) {
      kept.push(task);
    } else {
      skipped.push(task);
    }
  }
  return { kept, skipped };
}

function adapterCapabilitiesEnabled(
  adapter: ToolAdapter,
  langCaps: LanguageCapabilities | undefined,
): boolean {
  if (!langCaps) return true;
  return adapter.capabilities.some((cap) => capabilityEnabled(cap, langCaps));
}

function capabilityReason(
  cap: Capability,
  langCaps: LanguageCapabilities | undefined,
): string | undefined {
  if (!langCaps) return undefined;
  switch (cap) {
    case "dependency":
      return langCaps.dependency.reason;
    case "format":
      return langCaps.format.reason;
    case "lint":
      return langCaps.lint.reason;
    default:
      return undefined;
  }
}

function disabledCapabilityReason(
  cap: Capability,
  langCaps: LanguageCapabilities | undefined,
): string {
  const reason = capabilityReason(cap, langCaps);
  return reason ? `capability ${cap} disabled (${reason})` : `capability ${cap} disabled`;
}

function addTaskCapability(scopeCapabilities: Set<Capability>, task: ExecutionTask): void {
  scopeCapabilities.add(task.capability);
  if (task.capabilities) {
    for (const cap of task.capabilities) {
      scopeCapabilities.add(cap);
    }
  }
}

export async function processCandidateTools(
  candidateTools: CandidateTool[],
  coveredCapabilitiesByScope: Map<string, Set<Capability>>,
  context: ProjectContext,
  selectedTools: ToolRecord[],
  skippedTools: Array<{ id: string; name: string; reason: string; providerId?: string }>,
  tasks: ExecutionTask[],
): Promise<void> {
  const memberDirs: string[] = context.javascript?.memberDirs ?? [];
  const hasMembers = memberDirs.length > 0;

  for (const candidate of candidateTools) {
    const adapter = candidate.adapter;
    const langCaps = getLanguageCapabilities(candidate.providerId, candidate.scope, context);
    if (!adapterCapabilitiesEnabled(adapter, langCaps)) {
      const disabledCaps = adapter.capabilities
        .map((cap) => {
          const enabled = capabilityEnabled(cap, langCaps);
          return enabled ? undefined : cap;
        })
        .filter(Boolean)
        .join(", ");
      skippedTools.push({
        id: adapter.id,
        name: adapter.name,
        reason: `capability ${disabledCaps} disabled${
          langCaps
            ? ` (${Array.from(
                new Set(
                  disabledCaps
                    .split(", ")
                    .map((cap) => capabilityReason(cap as Capability, langCaps))
                    .filter(Boolean),
                ),
              ).join("; ")})`
            : ""
        }`,
        providerId: candidate.providerId,
      });
      continue;
    }

    const plannedTasks = await adapter.plan(context);

    if (plannedTasks.length === 0) {
      skippedTools.push({
        id: adapter.id,
        name: adapter.name,
        reason: "detected but produced no tasks (check configuration)",
        providerId: candidate.providerId,
      });
      continue;
    }

    const { kept: capabilityKept, skipped: capabilitySkipped } = filterTasksByCapability(
      plannedTasks,
      langCaps,
    );

    if (capabilityKept.length === 0) {
      const skippedReasons = capabilitySkipped
        .map((t) => disabledCapabilityReason(t.capability, langCaps))
        .join("; ");
      skippedTools.push({
        id: adapter.id,
        name: adapter.name,
        reason: skippedReasons || "no tasks available",
        providerId: candidate.providerId,
      });
      continue;
    }

    const workspaceScope = getOrCreateScopeCapabilities(
      coveredCapabilitiesByScope,
      candidate.scope,
    );

    let anyKept = false;
    const allKept: ExecutionTask[] = [];
    const allSkipped: ExecutionTask[] = [];

    // Vite+ is the default fallback. When the workspace has folded members it runs per
    // member for capabilities that member still lacks, instead of once at the root. This
    // avoids duplicating member-level tooling while still covering members that have no
    // configured tool. A root-level tool that covers the whole workspace (workspace scope)
    // suppresses the per-member fallback for every member. Vite+ explicitly declared or
    // configured at the workspace root is a root-level tool and stays at the root.
    const isVitePlusFallback =
      adapter.id === "vite-plus" && hasMembers && !isVitePlusConfiguredAtRoot(context);

    if (isVitePlusFallback) {
      // Vite+ is the default fallback. When the workspace has folded members it runs per
      // member for capabilities that member still lacks. The workspace root is treated as
      // its own scope: if the root has source, Vite+ runs at the root for capabilities the
      // root lacks, independently of per-member coverage. Root coverage does not suppress
      // per-member fallback, and per-member coverage does not suppress root fallback — they
      // operate on different source directories.
      // The workspace root is its own scope. `context.javascript.hasSource` reflects the
      // whole workspace (project-discovery assigns member source files to the root group),
      // so determine root-only source from source files that are not inside any member dir.
      const isUnderMemberDir = (file: string) =>
        memberDirs.some((m) => file === m || file.startsWith(`${m}${path.sep}`));
      const rootSourceFiles = (context.javascript?.sourceFiles ?? []).filter(
        (file) => !isUnderMemberDir(file),
      );
      const rootHasSource = rootSourceFiles.length > 0;

      // Root scope (workspace root as its own scope).
      if (rootHasSource) {
        for (const rootTask of capabilityKept) {
          const cap = rootTask.capability;
          if (workspaceScope.has(cap)) continue;
          anyKept = true;
          allKept.push({
            ...rootTask,
            cwd: context.cwd,
            provisioningCwd: context.cwd,
            providerId: candidate.providerId,
          });
          addTaskCapability(workspaceScope, rootTask);
        }
      }

      // Member scopes: each member is independent, tracked per member directory.
      for (const rootTask of capabilityKept) {
        const cap = rootTask.capability;
        for (const memberDir of memberDirs) {
          const memberScopeKey = `${candidate.scope}:member:${memberDir}`;
          const memberCaps = getOrCreateScopeCapabilities(
            coveredCapabilitiesByScope,
            memberScopeKey,
          );
          if (memberCaps.has(cap)) continue;
          anyKept = true;
          allKept.push({
            ...rootTask,
            cwd: memberDir,
            provisioningCwd: context.cwd,
            providerId: candidate.providerId,
          });
          addTaskCapability(memberCaps, rootTask);
        }
      }
      // Root-level Vite+ tasks that could not be mapped to an uncovered scope are skipped.
      allSkipped.push(...capabilityKept);
    } else {
      const isWorkspaceWide = capabilityKept.every((t) => t.cwd === context.cwd);

      if (isWorkspaceWide) {
        const { kept, skipped } = filterCandidateTasks(capabilityKept, workspaceScope);
        if (kept.length > 0) {
          anyKept = true;
          allKept.push(...kept);
          for (const task of kept) {
            addTaskCapability(workspaceScope, task);
          }
        }
        allSkipped.push(...skipped);
      } else {
        // Member-scoped tool: coverage is tracked per member so a tool configured in one
        // member cannot suppress a fallback in another member. A root-level tool (workspace
        // scope) still suppresses the fallback for every member.
        const groups = new Map<string, ExecutionTask[]>();
        for (const task of capabilityKept) {
          const list = groups.get(task.cwd) ?? [];
          list.push(task);
          groups.set(task.cwd, list);
        }
        for (const [cwd, groupTasks] of groups) {
          const memberScopeKey = `${candidate.scope}:member:${cwd}`;
          const memberCaps = getOrCreateScopeCapabilities(
            coveredCapabilitiesByScope,
            memberScopeKey,
          );
          const combined = new Set<Capability>([...workspaceScope, ...memberCaps]);
          const { kept, skipped } = filterCandidateTasks(groupTasks, combined);
          if (kept.length > 0) {
            anyKept = true;
            allKept.push(...kept);
            for (const task of kept) {
              addTaskCapability(memberCaps, task);
            }
          }
          allSkipped.push(...skipped);
        }
      }
    }

    if (!anyKept) {
      const skippedReasons = capabilitySkipped
        .map((t) => disabledCapabilityReason(t.capability, langCaps))
        .concat(
          allSkipped.map((t) => `capability ${t.capability} covered by higher priority tool`),
        );
      skippedTools.push({
        id: adapter.id,
        name: adapter.name,
        reason: skippedReasons.join("; "),
        providerId: candidate.providerId,
      });
      continue;
    }

    selectedTools.push({
      id: adapter.id,
      name: adapter.name,
      reason: candidate.reason,
      providerId: candidate.providerId,
    });
    tasks.push(
      ...allKept.map((task) =>
        candidate.providerId ? { ...task, providerId: candidate.providerId } : task,
      ),
    );

    if (allSkipped.length > 0 || capabilitySkipped.length > 0) {
      const skippedReasons: string[] = [];
      if (capabilitySkipped.length > 0) {
        const caps = Array.from(
          new Set(capabilitySkipped.map((t) => disabledCapabilityReason(t.capability, langCaps))),
        ).join(", ");
        skippedReasons.push(caps);
      }
      if (allSkipped.length > 0) {
        const skippedCaps = Array.from(new Set(allSkipped.map((t) => t.capability))).join(", ");
        skippedReasons.push(`partially skipped (${skippedCaps} covered by higher priority tool)`);
      }
      skippedTools.push({
        id: adapter.id,
        name: adapter.name,
        reason: skippedReasons.join("; "),
        providerId: candidate.providerId,
      });
    }
  }
}

export async function processStandaloneAdapters(
  registry: AutofixRegistry,
  coveredCapabilitiesByScope: Map<string, Set<Capability>>,
  context: ProjectContext,
  selectedTools: ToolRecord[],
  skippedTools: Array<{ id: string; name: string; reason: string; providerId?: string }>,
  tasks: ExecutionTask[],
): Promise<void> {
  const candidateTools: CandidateTool[] = [];
  for (const adapter of registry.getStandaloneAdapters()) {
    const result = await adapter.detect(context);
    const scope = adapter.scope ?? `standalone:${adapter.id}`;
    if (result.detected) {
      candidateTools.push({ adapter, reason: result.reason, scope });
    } else if (result.reason && !result.reason.startsWith("no ")) {
      skippedTools.push({ id: adapter.id, name: adapter.name, reason: result.reason });
    }
  }

  await processCandidateTools(
    candidateTools,
    coveredCapabilitiesByScope,
    context,
    selectedTools,
    skippedTools,
    tasks,
  );
}
