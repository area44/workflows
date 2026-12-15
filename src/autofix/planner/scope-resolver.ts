import type { AutofixRegistry } from "@/autofix/registry";
import type {
  Capability,
  ExecutionTask,
  LanguageCapabilities,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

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

export async function processCandidateTools(
  candidateTools: CandidateTool[],
  coveredCapabilitiesByScope: Map<string, Set<Capability>>,
  context: ProjectContext,
  selectedTools: ToolRecord[],
  skippedTools: Array<{ id: string; name: string; reason: string; providerId?: string }>,
  tasks: ExecutionTask[],
): Promise<void> {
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

    const scopeCapabilities = getOrCreateScopeCapabilities(
      coveredCapabilitiesByScope,
      candidate.scope,
    );
    const plannedTasks = await adapter.plan(context);

    if (plannedTasks.length === 0) {
      // Adapter detected and eligible but produced no tasks.
      // This can happen for source-only projects with missing configuration (e.g., rustfmt without edition).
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

    const { kept, skipped } = filterCandidateTasks(capabilityKept, scopeCapabilities);

    if (kept.length === 0) {
      const skippedReasons = capabilitySkipped
        .map((t) => disabledCapabilityReason(t.capability, langCaps))
        .concat(skipped.map((t) => `capability ${t.capability} covered by higher priority tool`));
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
    for (const task of kept) {
      scopeCapabilities.add(task.capability);
      if (task.capabilities) {
        for (const cap of task.capabilities) {
          scopeCapabilities.add(cap);
        }
      }
    }
    tasks.push(
      ...kept.map((task) =>
        candidate.providerId ? { ...task, providerId: candidate.providerId } : task,
      ),
    );

    if (skipped.length > 0 || capabilitySkipped.length > 0) {
      const skippedReasons: string[] = [];
      if (capabilitySkipped.length > 0) {
        const caps = Array.from(
          new Set(capabilitySkipped.map((t) => disabledCapabilityReason(t.capability, langCaps))),
        ).join(", ");
        skippedReasons.push(caps);
      }
      if (skipped.length > 0) {
        const skippedCaps = Array.from(new Set(skipped.map((t) => t.capability))).join(", ");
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
