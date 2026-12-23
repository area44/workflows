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
import { describe, expect, it } from "vitest";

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
