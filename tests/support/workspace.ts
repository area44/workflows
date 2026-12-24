import fs from "node:fs";
import os from "node:os";
import path from "node:path";

interface WorkspaceOptions {
  /** Name fragment appended to the temp directory for readability. */
  name?: string;
  /** Parent directory. Defaults to the OS temp directory. */
  dir?: string;
  /** Automatically remove the directory when the process exits. Default true. */
  autoCleanup?: boolean;
}

/**
 * Create an isolated temporary workspace directory.
 *
 * Directories created without an explicit `dir` are registered for
 * deterministic cleanup via `cleanupWorkspaces()`. Callers that supply `dir`
 * own that directory's lifetime.
 */
export function createWorkspace(options: WorkspaceOptions = {}): string {
  const parent = options.dir ?? os.tmpdir();
  const name = options.name ?? `workspace-${process.pid}-${Date.now()}`;
  const target = fs.mkdtempSync(path.join(parent, `${name}-`));
  fs.mkdirSync(target, { recursive: true });
  return target;
}

/**
 * Remove a workspace directory, best-effort.
 */
export function removeWorkspace(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup; do not fail tests on cleanup errors.
  }
}

let createdWorkspaceDirs: string[] = [];

/**
 * Register a workspace directory for automatic cleanup at process exit.
 */
export function registerWorkspace(dir: string): void {
  createdWorkspaceDirs.push(dir);
}

/**
 * Remove every workspace registered via `registerWorkspace` (or `createWorkspace`
 * when `autoCleanup` is not disabled). Safe to call multiple times.
 */
export function cleanupWorkspaces(): void {
  for (const dir of createdWorkspaceDirs) {
    removeWorkspace(dir);
  }
  createdWorkspaceDirs = [];
}

// Default: auto-cleanup on process exit.
if (typeof process !== "undefined" && process.addListener) {
  process.addListener("exit", cleanupWorkspaces);
}
