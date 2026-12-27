import { valid as validSemver, coerce as coerceSemver } from "semver";

import type { SupportedPackageManager } from "./types";

import { isSupportedPackageManager } from "./runtime-resolver";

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
  return coerceSemver(version) !== null;
}

/**
 * Parses a package manager identifier and fails closed when it is not one of the supported
 * managers. A leading `name@version` suffix (e.g. `pnpm@10.0.0`) is accepted; anything else
 * that is not exactly npm/pnpm/bun is rejected rather than silently defaulting to npm.
 */
export function sanitizePackageManager(pm: string): "npm" | "pnpm" | "bun" {
  const trimmed = pm.trim();
  if (!trimmed) {
    throw new Error(
      "Unsupported package manager ''. Supported package managers are npm, pnpm, and bun.",
    );
  }
  const atIdx = trimmed.indexOf("@");
  const name = (atIdx === -1 ? trimmed : trimmed.slice(0, atIdx)).trim().toLowerCase();
  if (!isSupportedPackageManager(name)) {
    throw new Error(
      `Unsupported package manager '${pm}'. Supported package managers are npm, pnpm, and bun.`,
    );
  }
  if (atIdx !== -1) {
    const version = trimmed.slice(atIdx + 1).trim();
    if (!version || !isValidVersionSuffix(version)) {
      throw new Error(
        `Unsupported package manager '${pm}'. Version suffix must be a valid semver version or dist-tag.`,
      );
    }
  }
  return name;
}

export function resolveSupportedPackageManager(pm: string): "npm" | "pnpm" | "bun" {
  return sanitizePackageManager(pm);
}

export function getJsInstallationPlan(pmInput: string | { name: string }): {
  packageManager: SupportedPackageManager;
  command: string;
  args: string[];
} {
  const pmName = sanitizePackageManager(typeof pmInput === "string" ? pmInput : pmInput.name);

  switch (pmName) {
    case "npm": {
      return {
        packageManager: "npm",
        command: "npm",
        args: ["install"],
      };
    }
    case "pnpm": {
      return {
        packageManager: "pnpm",
        command: "pnpm",
        args: ["install", "--no-frozen-lockfile"],
      };
    }
    case "bun": {
      return {
        packageManager: "bun",
        command: "bun",
        args: ["install"],
      };
    }
  }
}
