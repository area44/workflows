import * as core from "@actions/core";
import { valid as validSemver } from "semver";

const KNOWN_DIST_TAGS = new Set([
  "latest",
  "next",
  "beta",
  "alpha",
  "canary",
  "rc",
  "experimental",
]);

function isValidVersionSuffix(version: string): boolean {
  if (!version) return false;
  if (KNOWN_DIST_TAGS.has(version.toLowerCase())) return true;
  return validSemver(version) !== null;
}

import type { JsPackageManagerInfo, JsPackageManifest, JsProjectEnvironment } from "./types";

function parsePackageManagerName(value: string, source: string): "npm" | "pnpm" | "bun" {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Invalid package manager in ${source}: expected npm, pnpm, or bun.`);
  }
  const atIdx = trimmed.indexOf("@");
  const name = (atIdx === -1 ? trimmed : trimmed.slice(0, atIdx)).trim().toLowerCase();
  if (name !== "npm" && name !== "pnpm" && name !== "bun") {
    throw new Error(
      `Unsupported package manager '${value}' in ${source}. Supported package managers are npm, pnpm, and bun.`,
    );
  }
  if (atIdx !== -1) {
    const version = trimmed.slice(atIdx + 1).trim();
    if (!version || !isValidVersionSuffix(version)) {
      throw new Error(
        `Unsupported package manager '${value}' in ${source}. Version suffix must be a valid semver version or dist-tag.`,
      );
    }
  }
  return name;
}

function parseDevEnginePmItem(pm: unknown): JsPackageManagerInfo {
  if (typeof pm === "string") {
    return { name: parsePackageManagerName(pm, "devEngines.packageManager") };
  }
  if (typeof pm === "object" && pm !== null) {
    const obj = pm as Record<string, unknown>;
    if (typeof obj.name === "string" || typeof obj.name === "number") {
      return {
        name: parsePackageManagerName(String(obj.name), "devEngines.packageManager"),
      };
    }
  }
  throw new Error(
    "Invalid devEngines.packageManager: expected npm, pnpm, or bun (or an object with a name property).",
  );
}

function getDevEnginePackageManager(pkg: JsPackageManifest): JsPackageManagerInfo | undefined {
  if (!pkg.devEngines || typeof pkg.devEngines !== "object") return undefined;
  const devEngines = pkg.devEngines as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(devEngines, "packageManager")) {
    return undefined;
  }
  if (devEngines.packageManager === null || devEngines.packageManager === undefined) {
    throw new Error(
      "Invalid devEngines.packageManager: expected npm, pnpm, or bun (or an object with a name property).",
    );
  }
  const pmList = Array.isArray(devEngines.packageManager)
    ? devEngines.packageManager
    : [devEngines.packageManager];

  if (pmList.length === 0) {
    throw new Error("Invalid devEngines.packageManager: expected at least one entry.");
  }

  // Validate every declared entry so an invalid explicit declaration fails closed
  // instead of falling through to a lockfile or the npm default.
  const parsed: JsPackageManagerInfo[] = pmList.map((pm) => parseDevEnginePmItem(pm));
  return parsed[0];
}

export function resolvePmFromPackageJson(
  project: JsProjectEnvironment,
): JsPackageManagerInfo | undefined {
  if (project.packageJsonError) {
    if (project.hasPackageJson) {
      core.warning(`Failed to detect package manager: ${project.packageJsonError}`);
    }
    return undefined;
  }

  if (!project.packageJson) {
    return undefined;
  }

  const pkg = project.packageJson;
  if (pkg.packageManager !== undefined && pkg.packageManager !== null) {
    if (typeof pkg.packageManager !== "string") {
      throw new Error(
        `Unsupported package manager '${String(pkg.packageManager)}'. Supported package managers are npm, pnpm, and bun.`,
      );
    }
    const trimmed = pkg.packageManager.trim();
    if (!trimmed) {
      throw new Error(
        `Unsupported package manager ''. Supported package managers are npm, pnpm, and bun.`,
      );
    }
    const atIdx = trimmed.indexOf("@");
    const rawName = (atIdx !== -1 ? trimmed.slice(0, atIdx) : trimmed).trim();
    const name = rawName.toLowerCase();
    if (name !== "npm" && name !== "pnpm" && name !== "bun") {
      throw new Error(
        `Unsupported package manager '${rawName}'. Supported package managers are npm, pnpm, and bun.`,
      );
    }
    if (atIdx !== -1) {
      const version = trimmed.slice(atIdx + 1).trim();
      if (!version || !isValidVersionSuffix(version)) {
        throw new Error(
          `Unsupported package manager '${pkg.packageManager}'. Version suffix must be a valid semver version or dist-tag.`,
        );
      }
    }
    return { name, source: "packageManager" };
  }

  const devPm = getDevEnginePackageManager(pkg);
  if (devPm) {
    return { ...devPm, source: "devEngines" };
  }

  return undefined;
}

export function resolvePmFromLockfiles(
  project: JsProjectEnvironment,
): JsPackageManagerInfo | undefined {
  const detectedLocks: Array<{ name: "npm" | "pnpm" | "bun"; file: string }> = [];
  if (project.hasPnpmLock) detectedLocks.push({ name: "pnpm", file: "pnpm-lock.yaml" });
  if (project.hasPackageLock) detectedLocks.push({ name: "npm", file: "package-lock.json" });
  if (project.hasBunLock) detectedLocks.push({ name: "bun", file: "bun lockfile" });

  if (detectedLocks.length === 0) {
    return undefined;
  }

  if (detectedLocks.length > 1) {
    const fileList = detectedLocks.map((l) => l.file).join(", ");
    if (project.hasPackageJson) {
      core.warning(
        `Multiple conflicting lockfiles found (${fileList}). Selecting '${detectedLocks[0].file}' (${detectedLocks[0].name}) based on priority precedence.`,
      );
    }
  }

  const selected = detectedLocks[0];
  return { name: selected.name, source: "lockfile" };
}

export function resolveJsPackageManager(project: JsProjectEnvironment): JsPackageManagerInfo {
  const pkgPm = resolvePmFromPackageJson(project);
  if (pkgPm) {
    return pkgPm;
  }

  const lockPm = resolvePmFromLockfiles(project);
  if (lockPm) {
    return lockPm;
  }

  return { name: "npm", source: "default" };
}
