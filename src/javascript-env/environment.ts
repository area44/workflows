import fs from "node:fs";
import path from "node:path";

import type { ResolvedJavaScriptEnvironment } from "./types";

import { resolveJsPackageManager } from "./package-manager-resolver";
import { inspectJsProjectEnvironment } from "./project-inspector";
import { resolveRuntime } from "./runtime-resolver";
import { resolveToolchain } from "./toolchain-resolver";

function extractVersionFromRuntimeEntry(entry: unknown): string | undefined {
  if (typeof entry === "string") {
    const trimmed = entry.trim();
    const atIdx = trimmed.indexOf("@");
    if (atIdx !== -1 && atIdx < trimmed.length - 1) {
      return trimmed.slice(atIdx + 1).trim();
    }
    return undefined;
  }
  if (typeof entry === "object" && entry !== null) {
    const obj = entry as Record<string, unknown>;
    if (typeof obj.version === "string" && obj.version.trim() !== "") {
      return obj.version.trim();
    }
    return undefined;
  }
  return undefined;
}

function isBunRuntimeEntry(entry: unknown): boolean {
  if (typeof entry === "string") {
    const trimmed = entry.trim().toLowerCase();
    return (
      trimmed === "bun" ||
      trimmed.startsWith("bun@") ||
      trimmed.startsWith("bun:") ||
      trimmed.startsWith("bun ")
    );
  }
  if (typeof entry === "object" && entry !== null) {
    const name = (entry as Record<string, unknown>).name;
    return typeof name === "string" && name.trim().toLowerCase() === "bun";
  }
  return false;
}

function resolveBunVersion(
  pkg: import("./types").JsPackageManifest | undefined,
  project: import("./types").JsProjectEnvironment,
  cwd: string,
): string | undefined {
  const devEngines =
    pkg?.devEngines && typeof pkg.devEngines === "object"
      ? (pkg.devEngines as Record<string, unknown>)
      : undefined;

  // devEngines.bun (direct Bun declaration, e.g. "bun@1.4.0" or {name: "bun", version: "1.4.0"})
  const bunDecl = devEngines?.["bun"];
  if (bunDecl !== undefined) {
    const ver = extractVersionFromRuntimeEntry(bunDecl);
    if (ver !== undefined) return ver;
  }

  // devEngines.runtime (array or single entry declaring Bun, e.g. [{name: "bun", version: "1.4.0"}])
  const runtimeDecl = devEngines?.["runtime"];
  if (runtimeDecl !== undefined) {
    const entries = Array.isArray(runtimeDecl) ? runtimeDecl : [runtimeDecl];
    for (const entry of entries) {
      if (isBunRuntimeEntry(entry)) {
        const ver = extractVersionFromRuntimeEntry(entry);
        if (ver !== undefined) return ver;
      }
    }
  }

  // .bun-version file
  if (project.hasBunVersionFile) {
    try {
      const fileContent = fs.readFileSync(path.join(cwd, ".bun-version"), "utf8").trim();
      if (fileContent !== "") {
        return fileContent;
      }
    } catch {
      // Ignore read errors; fall through to undefined.
    }
  }

  return undefined;
}

export function resolveJsEnvironment(
  toolchainInput?: string,
  cwd: string = process.cwd(),
): ResolvedJavaScriptEnvironment {
  const project = inspectJsProjectEnvironment(cwd);
  const pm = resolveJsPackageManager(project);
  const runtimeName = resolveRuntime(pm, project);
  const toolchain = resolveToolchain(toolchainInput, project);

  let runtimeVersion: string | undefined;
  if (runtimeName === "bun") {
    runtimeVersion = resolveBunVersion(project.packageJson, project, cwd);
  }

  return {
    detected: project.hasPackageJson && !project.packageJsonError,
    runtime: {
      name: runtimeName,
      version: runtimeVersion,
    },
    packageManager: {
      name: pm.name as "npm" | "pnpm" | "bun",
      version: pm.version,
    },
    toolchain,
  };
}
