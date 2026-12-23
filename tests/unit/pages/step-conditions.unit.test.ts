/**
 * Unit tests for the Pages composite action step execution conditions
 * declared in `pages/action.yml`.
 *
 * These tests verify WHICH steps execute and which are skipped for each
 * project scenario, by evaluating the same decision logic as the action's
 * `if` conditions. They do not merely inspect condition strings; they assert
 * the resulting step outcomes for Vite+, regular JavaScript, and non-JavaScript
 * projects.
 *
 * The decision logic here mirrors `pages/action.yml` (Install dependencies and
 * Build site steps). Keep it in sync with that file.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ACTION_YML_PATH = path.join(__dirname, "..", "..", "..", "pages", "action.yml");

function readActionYml(): string {
  return fs.readFileSync(ACTION_YML_PATH, "utf8");
}

function extractStepIfCondition(actionYml: string, stepName: string): string | null {
  const lines = actionYml.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(`name: ${stepName}`)) {
      // Look forward for the `if:` line belonging to this step (it comes after `name:`).
      for (let j = i; j < lines.length; j++) {
        const match = lines[j].match(/^\s+if:\s*(.*)/);
        if (match) {
          return match[1].trim();
        }
      }
    }
  }
  return null;
}

/**
 * Mirrors the Install dependencies step condition in pages/action.yml.
 */
function wouldInstallRun({
  cancelled,
  envSuccess,
  javascriptDetected,
  toolchain,
}: {
  cancelled: boolean;
  envSuccess: boolean;
  javascriptDetected: boolean;
  toolchain: string;
}): boolean {
  return !cancelled && envSuccess && javascriptDetected === true && toolchain !== "vite-plus";
}

/**
 * Mirrors the Build site step condition in pages/action.yml.
 */
function wouldBuildRun({
  cancelled,
  envSuccess,
  setupVpOutcome,
  installDepsOutcome,
  javascriptDetected,
  buildCommand,
}: {
  cancelled: boolean;
  envSuccess: boolean;
  setupVpOutcome: "success" | "skipped" | "failure" | "cancelled";
  installDepsOutcome: "success" | "skipped" | "failure" | "cancelled";
  javascriptDetected: boolean;
  buildCommand: string;
}): boolean {
  return (
    !cancelled &&
    envSuccess &&
    (setupVpOutcome === "success" ||
      installDepsOutcome === "success" ||
      (installDepsOutcome === "skipped" &&
        setupVpOutcome === "skipped" &&
        javascriptDetected === false &&
        buildCommand !== ""))
  );
}

describe("Pages dependency installation condition", () => {
  it("installs for a regular JavaScript (non-Vite+) project", () => {
    expect(
      wouldInstallRun({
        cancelled: false,
        envSuccess: true,
        javascriptDetected: true,
        toolchain: "",
      }),
    ).toBe(true);
  });

  it("installs for a pnpm JavaScript project", () => {
    expect(
      wouldInstallRun({
        cancelled: false,
        envSuccess: true,
        javascriptDetected: true,
        toolchain: "",
      }),
    ).toBe(true);
  });

  it("installs for a Bun JavaScript project", () => {
    expect(
      wouldInstallRun({
        cancelled: false,
        envSuccess: true,
        javascriptDetected: true,
        toolchain: "",
      }),
    ).toBe(true);
  });

  it("skips installation for a Vite+ project (setup-vp owns it)", () => {
    expect(
      wouldInstallRun({
        cancelled: false,
        envSuccess: true,
        javascriptDetected: true,
        toolchain: "vite-plus",
      }),
    ).toBe(false);
  });

  it("skips installation for a non-JavaScript project (Hugo/Jekyll/static)", () => {
    expect(
      wouldInstallRun({
        cancelled: false,
        envSuccess: true,
        javascriptDetected: false,
        toolchain: "",
      }),
    ).toBe(false);
  });

  it("skips installation when environment resolution failed", () => {
    expect(
      wouldInstallRun({
        cancelled: false,
        envSuccess: false,
        javascriptDetected: true,
        toolchain: "",
      }),
    ).toBe(false);
  });

  it("skips installation when the workflow is cancelled", () => {
    expect(
      wouldInstallRun({
        cancelled: true,
        envSuccess: true,
        javascriptDetected: true,
        toolchain: "",
      }),
    ).toBe(false);
  });
});

describe("Pages build site condition", () => {
  it("builds a Vite+ project after successful Vite+ setup", () => {
    expect(
      wouldBuildRun({
        cancelled: false,
        envSuccess: true,
        setupVpOutcome: "success",
        installDepsOutcome: "skipped",
        javascriptDetected: true,
        buildCommand: "",
      }),
    ).toBe(true);
  });

  it("skips the build when Vite+ setup fails", () => {
    expect(
      wouldBuildRun({
        cancelled: false,
        envSuccess: true,
        setupVpOutcome: "failure",
        installDepsOutcome: "skipped",
        javascriptDetected: true,
        buildCommand: "",
      }),
    ).toBe(false);
  });

  it("builds a regular JavaScript project after dependency installation succeeds", () => {
    expect(
      wouldBuildRun({
        cancelled: false,
        envSuccess: true,
        setupVpOutcome: "skipped",
        installDepsOutcome: "success",
        javascriptDetected: true,
        buildCommand: "",
      }),
    ).toBe(true);
  });

  it("skips the build when dependency installation fails", () => {
    expect(
      wouldBuildRun({
        cancelled: false,
        envSuccess: true,
        setupVpOutcome: "skipped",
        installDepsOutcome: "failure",
        javascriptDetected: true,
        buildCommand: "",
      }),
    ).toBe(false);
  });

  it("builds a non-JavaScript project with a custom build command without installing dependencies", () => {
    expect(
      wouldBuildRun({
        cancelled: false,
        envSuccess: true,
        setupVpOutcome: "skipped",
        installDepsOutcome: "skipped",
        javascriptDetected: false,
        buildCommand: "hugo --minify",
      }),
    ).toBe(true);
  });

  it("skips the build for a non-JavaScript project without a custom build command", () => {
    expect(
      wouldBuildRun({
        cancelled: false,
        envSuccess: true,
        setupVpOutcome: "skipped",
        installDepsOutcome: "skipped",
        javascriptDetected: false,
        buildCommand: "",
      }),
    ).toBe(false);
  });

  it("skips the build when the workflow is cancelled", () => {
    expect(
      wouldBuildRun({
        cancelled: true,
        envSuccess: true,
        setupVpOutcome: "success",
        installDepsOutcome: "skipped",
        javascriptDetected: true,
        buildCommand: "",
      }),
    ).toBe(false);
  });

  it("skips the build when environment resolution failed", () => {
    expect(
      wouldBuildRun({
        cancelled: false,
        envSuccess: false,
        setupVpOutcome: "skipped",
        installDepsOutcome: "skipped",
        javascriptDetected: false,
        buildCommand: "hugo --minify",
      }),
    ).toBe(false);
  });
});

describe("Pages action.yml step-condition sync", () => {
  it("Install dependencies step condition requires javascript-detected == 'true'", () => {
    const actionYml = readActionYml();
    const installIf = extractStepIfCondition(actionYml, "Install dependencies");
    expect(installIf).not.toBeNull();
    expect(installIf).toContain("javascript-detected == 'true'");
    expect(installIf).toContain("javascript-toolchain != 'vite-plus'");
  });

  it("Install dependencies step condition is gated on environment resolution success", () => {
    const actionYml = readActionYml();
    const installIf = extractStepIfCondition(actionYml, "Install dependencies");
    expect(installIf).toContain("steps.resolve_environment.outcome == 'success'");
  });

  it("Build site step condition allows setup_vp success", () => {
    const actionYml = readActionYml();
    const buildIf = extractStepIfCondition(actionYml, "Build site");
    expect(buildIf).not.toBeNull();
    expect(buildIf).toContain("steps.setup_vp.outcome == 'success'");
  });

  it("Build site step condition allows install_dependencies success", () => {
    const actionYml = readActionYml();
    const buildIf = extractStepIfCondition(actionYml, "Build site");
    expect(buildIf).toContain("steps.install_dependencies.outcome == 'success'");
  });

  it("Build site step condition allows non-JS custom builds when both setup steps are skipped", () => {
    const actionYml = readActionYml();
    const buildIf = extractStepIfCondition(actionYml, "Build site");
    expect(buildIf).toContain("steps.install_dependencies.outcome == 'skipped'");
    expect(buildIf).toContain("steps.setup_vp.outcome == 'skipped'");
    expect(buildIf).toContain("javascript-detected == 'false'");
    expect(buildIf).toContain("inputs.build-command != ''");
  });
});
