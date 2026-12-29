import { valid as validSemver, validRange as validSemverRange } from "semver";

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

function isValidVersionRange(version: string): boolean {
  if (!version) return false;
  if (KNOWN_DIST_TAGS.has(version.toLowerCase())) return true;
  return validSemverRange(version) !== null;
}

import type { JsPackageManagerInfo, JsPackageManifest, JsProjectEnvironment } from "./types";

function parsePackageManagerName(
  value: string,
  source: string,
  allowRange = false,
): JsPackageManagerInfo {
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
  let version: string | undefined;
  if (atIdx !== -1) {
    version = trimmed.slice(atIdx + 1).trim();
    const isValid = allowRange ? isValidVersionRange : isValidVersionSuffix;
    if (!version || !isValid(version)) {
      const requirement = allowRange
        ? "Version suffix must be a valid semver version, range, or dist-tag."
        : "Version suffix must be a valid semver version or dist-tag; ranges are not allowed in packageManager.";
      throw new Error(`Unsupported package manager '${value}' in ${source}. ${requirement}`);
    }
  }
  return version === undefined ? { name } : { name, version };
}

function parseDevEnginePmItem(pm: unknown): JsPackageManagerInfo {
  if (typeof pm === "string") {
    return parsePackageManagerName(pm, "devEngines.packageManager", true);
  }
  if (typeof pm === "object" && pm !== null) {
    const obj = pm as Record<string, unknown>;
    if (typeof obj.name === "string" || typeof obj.name === "number") {
      const name = String(obj.name);
      const parsed = parsePackageManagerName(name, "devEngines.packageManager", true);
      // Preserve the version constraint from the object form (e.g. {name: "pnpm", version: "^9.0.0"}).
      if (obj.version !== undefined) {
        if (typeof obj.version !== "string") {
          throw new Error(
            `Invalid devEngines.packageManager: version must be a string, got ${typeof obj.version}.`,
          );
        }
        const version = obj.version.trim();
        if (!version || !isValidVersionRange(version)) {
          throw new Error(
            `Unsupported package manager version '${version}' in devEngines.packageManager. Version suffix must be a valid semver version, range, or dist-tag.`,
          );
        }
        return { ...parsed, version };
      }
      return parsed;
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
  // Fail-closed: a package.json that exists but cannot be read or parsed must halt
  // resolution rather than falling through to a lockfile or the npm default.
  if (project.packageJsonError) {
    if (project.hasPackageJson) {
      throw new Error(
        `Failed to detect package manager: package.json is ${project.packageJsonErrorType} (${project.packageJsonError}). Fix or remove the manifest before running setup/install.`,
      );
    }
    return undefined;
  }

  if (!project.packageJson) {
    return undefined;
  }

  const pkg = project.packageJson;
  if (pkg.packageManager !== undefined) {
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
    const parsed = parsePackageManagerName(trimmed, "package.json packageManager");
    return { ...parsed, source: "packageManager" };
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
    throw new Error(
      `Multiple conflicting lockfiles found (${fileList}). Cannot determine the package manager automatically: declare packageManager in package.json (or devEngines.packageManager) to resolve explicitly.`,
    );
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
