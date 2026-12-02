import type { ResolvedRustEnvironment } from "./types";

import { hasRustProject, hasRustSource, inspectRustProject } from "./project-inspector";

/**
 * Resolves the Rust environment for `cwd`:
 * - `hasSource` — `.rs` files exist (excluding build/vendor/generated dirs).
 * - `hasProject` — a Cargo.toml manifest or enclosing workspace is present.
 * - `isWorkspace` — the project is (or belongs to) a Cargo workspace.
 * - `toolchain` — the declared rust-toolchain.toml / rust-toolchain, when present.
 *
 * Performs no Cargo execution.
 */
export function resolveRustEnvironment(cwd: string = process.cwd()): ResolvedRustEnvironment {
  const ctx = inspectRustProject(cwd);
  const hasSource = hasRustSource(cwd);
  const isProject = hasRustProject(cwd, { ctx });

  if (!hasSource && !isProject) {
    return {
      detected: false,
      hasSource: false,
      hasProject: false,
      isWorkspace: false,
    };
  }

  return {
    detected: true,
    hasSource,
    hasProject: isProject,
    isWorkspace: ctx.isWorkspace,
    toolchain: ctx.toolchain,
  };
}
