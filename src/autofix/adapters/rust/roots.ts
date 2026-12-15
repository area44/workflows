import type { ProjectContext } from "@/autofix/types";
import type { RustProjectContext } from "@/rust-env";

export function collectRustProjectRoots(context: ProjectContext): string[] {
  const rust = context.rust;
  if (!rust?.hasProject) {
    return [];
  }
  const inspection: RustProjectContext | undefined = rust.inspection;
  const root = inspection?.workspaceRootDir ?? inspection?.cargoTomlDir;
  if (root) {
    return [root];
  }
  return [context.cwd];
}

export function rustInspection(context: ProjectContext): RustProjectContext | undefined {
  return context.rust?.inspection;
}

export function rustHasCargoLock(context: ProjectContext): boolean {
  const inspection = context.rust?.inspection;
  if (inspection) {
    return inspection.hasCargoLock;
  }
  return Boolean(context.rust?.capabilities?.dependency.enabled);
}
