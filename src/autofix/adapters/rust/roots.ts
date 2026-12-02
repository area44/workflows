import type { ProjectContext } from "@/autofix/types";

import { findAllCargoProjectsInTree, hasRustProject, inspectRustProject } from "@/rust-env";

/**
 * Resolves the deduplicated set of Cargo project roots that Rust tooling should run from:
 * exactly one entry per workspace root (shared by all of its members) plus one per independent
 * project. Workspace member directories are folded into their workspace root so `cargo`
 * commands run once per workspace with `--all` / `--workspace` instead of once per crate.
 *
 * The result is sorted so task ordering is deterministic across runs and platforms.
 */
export function collectRustProjectRoots(context: ProjectContext): string[] {
  const ctx = context.rust?.inspection ?? inspectRustProject(context.cwd);
  const hasProject = context.rust?.hasProject ?? hasRustProject(context.cwd, { ctx });
  if (!hasProject) {
    return [];
  }

  const candidateRoots = new Set<string>();
  if (ctx.cargoTomlDir) {
    candidateRoots.add(ctx.cargoTomlDir);
  }
  const scanRoot = ctx.isWorkspace
    ? (ctx.workspaceRootDir ?? ctx.cargoTomlDir ?? context.cwd)
    : context.cwd;
  for (const dir of findAllCargoProjectsInTree(scanRoot, 200_000)) {
    candidateRoots.add(dir);
  }

  const roots: string[] = [];
  const seenRoots = new Set<string>();
  for (const dir of [...candidateRoots].sort()) {
    const projectCtx = inspectRustProject(dir);
    const root = projectCtx.workspaceRootDir ?? dir;

    // Workspace member: defer to its workspace root, which is handled separately.
    if (projectCtx.workspaceRootDir && projectCtx.workspaceRootDir !== dir) {
      continue;
    }

    if (seenRoots.has(root)) {
      continue;
    }
    seenRoots.add(root);
    roots.push(root);
  }
  return roots;
}
