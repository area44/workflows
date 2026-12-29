import fs from "node:fs";
import path from "node:path";

import type { ResolvedJavaScriptEnvironment } from "./types";

import { resolveJsPackageManager } from "./package-manager-resolver";
import { inspectJsProjectEnvironment } from "./project-inspector";
import { resolveRuntime } from "./runtime-resolver";
import { resolveToolchain } from "./toolchain-resolver";

function resolveBunVersion(
  pkg: import("./types").JsPackageManifest | undefined,
  project: import("./types").JsProjectEnvironment,
  cwd: string,
): string | undefined {
  const devEngines =
    pkg?.devEngines && typeof pkg.devEngines === "object"
      ? (pkg.devEngines as Record<string, unknown>)
      : undefined;
  const bunDecl = devEngines?.["bun"];

  if (bunDecl !== undefined) {
    if (typeof bunDecl === "string") {
      const trimmed = bunDecl.trim();
      if (trimmed !== "" && trimmed.toLowerCase() !== "bun") {
        const atIdx = trimmed.indexOf("@");
        if (atIdx !== -1) {
          return trimmed.slice(atIdx + 1).trim();
        }
      }
    } else if (typeof bunDecl === "object" && bunDecl !== null) {
      const obj = bunDecl as Record<string, unknown>;
      if (typeof obj.version === "string" && obj.version.trim() !== "") {
        return obj.version.trim();
      }
    }
  }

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
