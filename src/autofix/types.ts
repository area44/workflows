import type { ExecutionEngine } from "@/autofix/engine";
import type { JsProjectEnvironment, SupportedPackageManager } from "@/javascript-env";
import type { PythonPackageManagerInfo } from "@/python-env";
import type { PythonProjectContext as PythonProjectInspection } from "@/python-env";
import type { RustProjectContext as RustProjectInspection } from "@/rust-env";

export type Capability = "lint" | "format" | "typecheck" | "assist" | "autofix" | "dependency";

export type ExecutableResolution = "project-binary" | "passthrough" | "path";

/**
 * Status of a single Autofix capability (dependency maintenance, formatting, or linting).
 *
 * - `enabled`: whether the operation may run.
 * - `reason`: a human-readable explanation of why the capability is enabled or skipped.
 *   Surface this through the existing reporting mechanism so operators know why an
 *   operation was skipped.
 */
export interface CapabilityStatus {
  enabled: boolean;
  reason: string;
}

/**
 * Independent per-operation capabilities for a language domain.
 *
 * Each operation is gated on its own evidence and execution context. A complete project
 * does not imply every capability is enabled, and a source-only directory does not imply
 * every capability is disabled.
 */
export interface LanguageCapabilities {
  dependency: CapabilityStatus;
  format: CapabilityStatus;
  lint: CapabilityStatus;
}

export interface ExecutionTask {
  id: string;
  toolId: string;
  /**
   * Owning provider id. Assigned centrally by the planner so the orchestrator can route tasks
   * by execution domain instead of inspecting individual tool ids.
   */
  providerId?: string;
  capability: Capability;
  capabilities?: readonly Capability[];
  executable: string;
  args: string[];
  cwd: string;
  /**
   * Directory used to resolve the task's executable when it differs from the working directory
   * (typically the folded workspace root for member tasks).
   *
   * Resolution prefers a binary in the task's own directory (`cwd`) first, then falls back to
   * this directory only when no member-local binary exists and the root binary satisfies the
   * member's declared dependency range (semver range intersection). When the root declares a
   * non-overlapping range, the task requires a project install instead of using the root binary,
   * so a member is never silently executed with the workspace root's tool version.
   */
  provisioningCwd?: string;
  env?: Record<string, string>;
  description?: string;
  toolName?: string;
  requiredPackage?: string;
  /**
   * Executable resolution strategy. Defaults to `project-binary` when omitted.
   */
  resolution?: ExecutableResolution;
  /**
   * Optional custom error message formatter for non-zero exit codes.
   * Receives the display command and exit code; returns the message to surface.
   *
   * The returned message is prefixed with `Task "<id>": ` by the engine so the failing task is
   * always identifiable, then surfaced verbatim. Adapters should include the command in their
   * message (the prefix intentionally does not duplicate it).
   */
  formatFailure?: (displayCmd: string, exitCode: number) => string;
  /**
   * Optional per-task timeout, in milliseconds. When set, the task's process is terminated if it
   * does not finish within the duration. Must be a positive, finite number; invalid values are
   * rejected before the task runs. Tasks without a timeout preserve the default behavior (no
   * timeout). This is an opt-in per-task control, not a global default.
   */
  timeoutMs?: number;
}

export interface JavaScriptProjectContext {
  env: JsProjectEnvironment;
  packageManager?: SupportedPackageManager;
  /**
   * Vite+ detection state resolved once per run (in `buildProjectContexts`). Threaded through planning/execution so `detect()` and `plan()` reuse the
   * same result instead of re-inspecting the filesystem or re-resolving the `vp` binary.
   * Lives on the per-run context, never on a shared adapter instance.
   */
  vitePlusState?: VitePlusState;
  /** Whether supported JavaScript/TypeScript source files exist (.js, .ts, .jsx, .tsx, .mjs, .cjs). */
  hasSource: boolean;
  /** Source files discovered during the shared discovery pass, when collected. */
  sourceFiles?: string[];
  /** Scan metadata for source detection. `complete: false` means the scan hit the directory
   * limit before exhausting the tree, so `hasSource: false` is best-effort, not definitive. */
  sourceScanResult?: { found: boolean; complete: boolean; visited: number };
  /** Whether a supported dependency manifest exists (package.json). */
  hasManifest: boolean;
  /** Whether a supported workspace has been identified (package.json workspaces). */
  hasWorkspace: boolean;
  /** Workspace member directories for folded npm/yarn workspaces (root + members). */
  memberDirs?: string[];
  /** Independent capability status for dependency maintenance, formatting, and linting. */
  capabilities: LanguageCapabilities;
}

/**
 * Vite+ environment resolution state. Resolved once per run and carried on the project context.
 */
export interface VitePlusState {
  hasDep: boolean;
  hasConfig: boolean;
  hasVpScript: boolean;
  hasExec: boolean;
}

export interface PythonProjectContextSummary {
  hasSource: boolean;
  sourceFiles?: string[];
  /** Scan metadata for source detection. `complete: false` means the scan hit the directory
   * limit before exhausting the tree, so `hasSource: false` is best-effort, not definitive. */
  sourceScanResult?: { found: boolean; complete: boolean; visited: number };
  hasProject: boolean;
  /** Whether a supported dependency manifest exists (pyproject.toml, requirements.txt, setup.py, setup.cfg, uv.lock). */
  hasManifest: boolean;
  /** Whether a supported workspace has been identified (uv workspace). */
  hasWorkspace: boolean;
  inspection?: PythonProjectInspection;
  packageManager?: PythonPackageManagerInfo | null;
  /** Independent capability status for dependency maintenance, formatting, and linting. */
  capabilities: LanguageCapabilities;
}

export interface RustProjectContextSummary {
  hasSource: boolean;
  /** Scan metadata for source detection. `complete: false` means the scan hit the directory
   * limit before exhausting the tree, so `hasSource: false` is best-effort, not definitive. */
  sourceScanResult?: { found: boolean; complete: boolean; visited: number };
  hasProject: boolean;
  /** Whether a supported dependency manifest exists (Cargo.toml). */
  hasManifest: boolean;
  /** Whether a supported workspace has been identified (Cargo workspace). */
  hasWorkspace: boolean;
  isWorkspace?: boolean;
  inspection?: RustProjectInspection;
  /** Independent capability status for dependency maintenance, formatting, and linting. */
  capabilities: LanguageCapabilities;
}

export interface ProjectContext {
  cwd: string;
  javascript?: JavaScriptProjectContext;
  python?: PythonProjectContextSummary;
  rust?: RustProjectContextSummary;
}

export interface AdapterDetectionResult {
  detected: boolean;
  reason?: string;
  hasConfig?: boolean;
  hasDependency?: boolean;
  isExecutableAvailable?: boolean;
  isEligible?: boolean;
}

export interface ToolAdapter {
  id: string;
  name: string;
  capabilities: readonly Capability[];
  /**
   * Conflict domain scope for capability deduplication and conflict resolution.
   * - For provider adapters, defaults to `provider.id` (e.g. "javascript", "python").
   * - For standalone adapters, can explicitly match a provider id (e.g. "javascript")
   *   or another shared scope name to resolve genuine conflicts within that domain.
   *   When omitted, defaults to an isolated per-adapter scope (`standalone:${id}`).
   */
  scope?: string;

  detect(context: ProjectContext): Promise<AdapterDetectionResult> | AdapterDetectionResult;

  plan(context: ProjectContext): Promise<ExecutionTask[]> | ExecutionTask[];
}

export interface LanguageProvider {
  id: string;
  name: string;

  /**
   * Execution order priority (ascending). Providers with a lower value run first during `run()`.
   * This is intentionally decoupled from registration order, which drives the plan/task order.
   * Defaults to 0 when omitted.
   */
  executionOrder?: number;

  detect(context: ProjectContext): Promise<boolean> | boolean;

  getAdapters(context: ProjectContext): ToolAdapter[];

  /**
   * Optional provider-owned setup and execution lifecycle.
   *
   * When implemented, the orchestrator delegates the provider's tasks (already filtered by
   * `providerId`) to this method instead of running them through the generic engine path.
   * Providers use this to install dependencies, apply setup-outcome gating, and execute tasks
   * with any domain-specific semantics — without the central orchestrator needing to know
   * about individual languages.
   *
   * Implementations receive the fully resolved project context, the tasks owned by this
   * provider, and the shared execution engine. They return aggregated errors (empty when all
   * tasks succeeded).
   */
  run?(context: ProjectContext, tasks: ExecutionTask[], engine: ExecutionEngine): Promise<Error[]>;
}

export interface PlannedExecution {
  tasks: ExecutionTask[];
  selectedTools: Array<{ id: string; name: string; reason?: string; providerId?: string }>;
  skippedTools: Array<{ id: string; name: string; reason: string; providerId?: string }>;
  summary: string;
}
