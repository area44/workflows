/**
 * Unit tests for the Autofix planner (`src/autofix/planner/index.ts`).
 *
 * Validates observable behavior:
 * - Planned capability coverage derives from actual executable tasks, not from adapter
 *   declarations alone.
 * - An adapter that declares capabilities but emits no task claims no coverage.
 * - An ineligible (detected, not eligible) adapter claims no coverage.
 * - Adapters sharing a capability across different scopes are not wrongly deduplicated.
 * - Incomplete source scanning disables capabilities and filters their tasks.
 * - Duplicate tasks (same id @ cwd) are prevented.
 * - Capabilities disabled by language configuration filter their tasks.
 *
 * Uses custom providers/adapters so behavior is isolated from the real language providers.
 */
import { describe, expect, it } from "vitest";

import type {
  Capability,
  ExecutionTask,
  LanguageProvider,
  ProjectContext,
  ToolAdapter,
} from "@/autofix/types";

import { createPlanner, deduplicateTasks } from "@/autofix/planner/index";
import { AutofixRegistry } from "@/autofix/registry";

function enabledCapabilities() {
  return {
    dependency: { enabled: true, reason: "enabled" },
    format: { enabled: true, reason: "enabled" },
    lint: { enabled: true, reason: "enabled" },
  };
}

function baseContext(): ProjectContext {
  return {
    cwd: "/root",
    javascript: {
      env: {
        hasPackageJson: false,
        packageJson: undefined,
        packageJsonError: undefined,
        packageJsonErrorType: undefined,
        packageJsonErrorCause: undefined,
        hasBunVersionFile: false,
        hasNodeVersionFile: false,
        nodeFileVersionFile: undefined,
        hasPnpmLock: false,
        hasPackageLock: false,
        hasBunLock: false,
      },
      packageManager: "npm",
      hasSource: false,
      hasManifest: false,
      hasWorkspace: false,
      capabilities: enabledCapabilities(),
    } as ProjectContext["javascript"],
  };
}

function incompleteScanContext(): ProjectContext {
  return {
    cwd: "/root",
    javascript: {
      env: {
        hasPackageJson: false,
        packageJson: undefined,
        packageJsonError: undefined,
        packageJsonErrorType: undefined,
        packageJsonErrorCause: undefined,
        hasBunVersionFile: false,
        hasNodeVersionFile: false,
        nodeFileVersionFile: undefined,
        hasPnpmLock: false,
        hasPackageLock: false,
        hasBunLock: false,
      },
      packageManager: "npm",
      hasSource: false,
      hasManifest: false,
      hasWorkspace: false,
      sourceScanResult: { found: false, complete: false, visited: 0 },
    } as unknown as ProjectContext["javascript"],
  };
}

function task(
  id: string,
  capability: Capability,
  cwd = "/root",
  overrides?: Partial<ExecutionTask>,
): ExecutionTask {
  return {
    id,
    toolId: "tool",
    capability,
    executable: "tool",
    args: [],
    cwd,
    ...overrides,
  } as ExecutionTask;
}

function adapter(
  id: string,
  name: string,
  capabilities: Capability[],
  planned: ExecutionTask[],
  eligible = true,
): ToolAdapter {
  return {
    id,
    name,
    capabilities,
    detect: () => ({ detected: true, isEligible: eligible }),
    plan: () => planned,
  } as unknown as ToolAdapter;
}

function provider(id: string, adapters: ToolAdapter[]): LanguageProvider {
  return {
    id,
    name: id,
    executionOrder: 0,
    detect: () => true,
    getAdapters: () => adapters,
  } as unknown as LanguageProvider;
}

function registryWith(provider: LanguageProvider): AutofixRegistry {
  const registry = new AutofixRegistry();
  registry.registerProvider(provider);
  return registry;
}

async function plan(registry: AutofixRegistry, context: ProjectContext) {
  return createPlanner(registry).plan(context);
}

describe("Planner capability coverage", () => {
  it("derives coverage from emitted tasks, not declared capabilities", async () => {
    // Adapter A declares format + lint but only emits a format task. It must not claim
    // lint coverage, so Adapter B (same scope) can still provide lint.
    const registry = registryWith(
      provider("js", [
        adapter("a", "Adapter A", ["format", "lint"], [task("a-fmt", "format")]),
        adapter("b", "Adapter B", ["format", "lint"], [task("b-lint", "lint")]),
      ]),
    );

    const result = await plan(registry, baseContext());

    const ids = result.tasks.map((t) => t.id).sort();
    expect(ids).toEqual(["a-fmt", "b-lint"]);
    expect(result.selectedTools.map((t) => t.id).sort()).toEqual(["a", "b"]);
  });

  it("claims no coverage for an adapter that emits no tasks", async () => {
    const registry = registryWith(
      provider("js", [
        adapter("a", "Adapter A", ["format"], []),
        adapter("b", "Adapter B", ["format"], [task("b-fmt", "format")]),
      ]),
    );

    const result = await plan(registry, baseContext());

    expect(result.tasks.map((t) => t.id)).toEqual(["b-fmt"]);
    const skippedA = result.skippedTools.find((t) => t.id === "a");
    expect(skippedA).toBeDefined();
    expect(skippedA!.reason).toContain("produced no tasks");
  });

  it("claims no coverage for an ineligible adapter", async () => {
    const registry = registryWith(
      provider("js", [
        adapter("a", "Adapter A", ["format", "lint"], [], false),
        adapter("b", "Adapter B", ["format"], [task("b-fmt", "format")]),
      ]),
    );

    const result = await plan(registry, baseContext());

    expect(result.tasks.map((t) => t.id)).toEqual(["b-fmt"]);
    const skippedA = result.skippedTools.find((t) => t.id === "a");
    expect(skippedA).toBeDefined();
  });

  it("keeps adapters that share a capability across different scopes", async () => {
    const registry = registryWith(
      provider("js", [adapter("a", "Adapter A", ["format"], [task("a-fmt", "format")])]),
    );
    registry.registerAdapter(
      adapter("b", "Adapter B", ["format"], [task("b-fmt", "format")], true),
    );

    const result = await plan(registry, baseContext());

    expect(result.tasks.map((t) => t.id).sort()).toEqual(["a-fmt", "b-fmt"]);
  });

  it("disables capabilities and filters their tasks after incomplete source scan", async () => {
    const registry = registryWith(
      provider("javascript", [
        adapter(
          "a",
          "Adapter A",
          ["format", "lint"],
          [task("a-fmt", "format"), task("a-lint", "lint")],
        ),
      ]),
    );

    const result = await plan(registry, incompleteScanContext());

    expect(result.tasks).toEqual([]);
    const skippedA = result.skippedTools.find((t) => t.id === "a");
    expect(skippedA).toBeDefined();
    expect(skippedA!.reason).toContain("disabled");
  });

  it("prevents duplicate tasks with the same id at the same cwd", async () => {
    const registry = registryWith(
      provider("js", [
        adapter("a", "Adapter A", ["format"], [task("dup", "format")]),
        adapter("b", "Adapter B", ["format"], [task("dup", "format")]),
      ]),
    );

    const result = await plan(registry, baseContext());

    expect(result.tasks.map((t) => t.id)).toEqual(["dup"]);
  });

  it("fails closed when two tasks share id@cwd but differ in executable", async () => {
    const registry = registryWith(
      provider("js", [
        adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")]),
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [{ ...task("dup", "lint"), executable: "other" }],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("deduplicateTasks treats a different toolName as a conflict", () => {
    const tasks = [task("dup", "format"), { ...task("dup", "format"), toolName: "Other Tool" }];

    expect(() => deduplicateTasks(tasks)).toThrow(/Conflicting autofix tasks/);
  });

  it("deduplicateTasks drops tasks identical including toolName", () => {
    const tasks = [
      { ...task("dup", "format"), toolName: "Same Tool" },
      { ...task("dup", "format"), toolName: "Same Tool" },
    ];

    expect(deduplicateTasks(tasks)).toHaveLength(1);
  });

  it("fails closed when two tasks share id@cwd but differ in toolName (planner)", async () => {
    const registry = registryWith(
      provider("js", [
        adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")]),
        {
          ...adapter(
            "b",
            "Adapter B",
            ["format", "lint"],
            [{ ...task("dup", "format"), toolName: "Other Tool" }],
          ),
          scope: "/member",
        },
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("fails closed when two tasks share id@cwd but differ in args", async () => {
    const registry = registryWith(
      provider("js", [
        adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")]),
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [{ ...task("dup", "lint"), args: ["--fix"] }],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("fails closed when two tasks share id@cwd but differ in executable", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js-a", [adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")])]),
    );
    registry.registerProvider(
      provider("js-b", [
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [{ ...task("dup", "lint"), executable: "other" }],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("fails closed when two tasks share id@cwd but differ in args", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js-a", [adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")])]),
    );
    registry.registerProvider(
      provider("js-b", [
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [{ ...task("dup", "lint"), args: ["--fix"] }],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("fails closed when two tasks share id@cwd but differ in capability", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js-a", [adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")])]),
    );
    registry.registerProvider(
      provider("js-b", [
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [{ ...task("dup", "format"), capability: "lint" }],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("fails closed when two tasks share id@cwd but differ in env", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js-a", [adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")])]),
    );
    registry.registerProvider(
      provider("js-b", [
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [task("dup", "format", undefined, { env: { NODE_ENV: "production" } })],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("fails closed when two tasks share id@cwd but differ in provisioningCwd", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js-a", [adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")])]),
    );
    registry.registerProvider(
      provider("js-b", [
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [task("dup", "format", "/root", { provisioningCwd: "/member" })],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("fails closed when two tasks share id@cwd but differ in resolution", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js-a", [adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")])]),
    );
    registry.registerProvider(
      provider("js-b", [
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [task("dup", "format", undefined, { resolution: "passthrough" })],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("fails closed when two tasks share id@cwd but differ in requiredPackage", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js-a", [adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")])]),
    );
    registry.registerProvider(
      provider("js-b", [
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [task("dup", "format", undefined, { requiredPackage: "prettier@3" })],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("fails closed when two tasks share id@cwd but differ in timeoutMs", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js-a", [adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")])]),
    );
    registry.registerProvider(
      provider("js-b", [
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [task("dup", "format", undefined, { timeoutMs: 5000 })],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("fails closed when two tasks share id@cwd but differ in toolId", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js-a", [adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")])]),
    );
    registry.registerProvider(
      provider("js-b", [
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [task("dup", "format", undefined, { toolId: "other-tool" })],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("deduplicates identical tasks with equivalent env maps despite key order", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js", [
        adapter(
          "a",
          "Adapter A",
          ["format"],
          [task("dup", "format", undefined, { env: { B: "2", A: "1" } })],
        ),
        adapter(
          "b",
          "Adapter B",
          ["format"],
          [task("dup", "format", undefined, { env: { A: "1", B: "2" } })],
        ),
      ]),
    );

    const result = await plan(registry, baseContext());

    expect(result.tasks.map((t) => t.id)).toEqual(["dup"]);
  });

  it("does not treat env key order as a conflict when values match", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js", [
        adapter(
          "a",
          "Adapter A",
          ["format"],
          [task("dup", "format", undefined, { env: { A: "1", B: "2" } })],
        ),
        adapter(
          "b",
          "Adapter B",
          ["format"],
          [task("dup", "format", undefined, { env: { B: "2", A: "1" } })],
        ),
      ]),
    );

    const result = await plan(registry, baseContext());

    expect(result.tasks.map((t) => t.id)).toEqual(["dup"]);
    expect(result.tasks.length).toBe(1);
  });

  it("fails closed when two tasks share id@cwd but differ in providerId", async () => {
    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js-a", [adapter("a", "Adapter A", ["format", "lint"], [task("dup", "format")])]),
    );
    registry.registerProvider(
      provider("js-b", [
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [task("dup", "format", undefined, { providerId: "js-b" })],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("fails closed when two tasks share id@cwd but differ in formatFailure reference", async () => {
    const formatFailureA = (_displayCmd: string, _exitCode: number) => "A failed";
    const formatFailureB = (_displayCmd: string, _exitCode: number) => "B failed";

    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js-a", [
        adapter(
          "a",
          "Adapter A",
          ["format", "lint"],
          [task("dup", "format", undefined, { formatFailure: formatFailureA })],
        ),
      ]),
    );
    registry.registerProvider(
      provider("js-b", [
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [task("dup", "format", undefined, { formatFailure: formatFailureB })],
        ),
      ]),
    );

    await expect(plan(registry, baseContext())).rejects.toThrow(/Conflicting autofix tasks/);
  });

  it("deduplicates tasks that share the same formatFailure reference", async () => {
    const sharedFormatFailure = (_displayCmd: string, _exitCode: number) => "shared failed";

    const registry = new AutofixRegistry();
    registry.registerProvider(
      provider("js", [
        adapter(
          "a",
          "Adapter A",
          ["format", "lint"],
          [task("dup", "format", undefined, { formatFailure: sharedFormatFailure })],
        ),
        adapter(
          "b",
          "Adapter B",
          ["format", "lint"],
          [task("dup", "format", undefined, { formatFailure: sharedFormatFailure })],
        ),
      ]),
    );

    const result = await plan(registry, baseContext());

    expect(result.tasks.map((t) => t.id)).toEqual(["dup"]);
    expect(result.tasks.length).toBe(1);
  });

  it("filters tasks for a capability disabled by language configuration", async () => {
    const ctx = baseContext();
    ctx.javascript!.capabilities = {
      ...enabledCapabilities(),
      format: { enabled: false, reason: "no formatter configured" },
    };

    const registry = registryWith(
      provider("javascript", [
        adapter(
          "a",
          "Adapter A",
          ["format", "lint"],
          [task("a-fmt", "format"), task("a-lint", "lint")],
        ),
      ]),
    );

    const result = await plan(registry, ctx);

    expect(result.tasks.map((t) => t.id)).toEqual(["a-lint"]);
  });
});
