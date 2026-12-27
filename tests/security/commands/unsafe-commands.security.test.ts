/**
 * Security tests — unsafe command inputs.
 *
 * Validates that the Pages build-command tokenizer and execution do not
 * interpret shell metacharacters as control operators (command injection
 * protection) and that package manager identifiers are sanitized.
 *
 * Runs locally against `src/pages/build-command.ts` and
 * `src/javascript-env/installation-plan.ts`.
 */
import { describe, expect, it } from "vitest";

import { getJsInstallationPlan, sanitizePackageManager } from "@/javascript-env/installation-plan";
import { parseCommand } from "@/pages/build-command";

describe("unsafe command inputs — no shell injection", () => {
  it("treats shell metacharacters as literal argument text, not control operators", () => {
    // `;`, `&&`, `|`, `$VAR`, `>` must be literal, not executed as shell.
    const parsed = parseCommand("npm run build; rm -rf /");
    expect(parsed.command).toBe("npm");
    expect(parsed.args).toEqual(["run", "build;", "rm", "-rf", "/"]);
  });

  it("treats command substitution as literal text", () => {
    const parsed = parseCommand("npm run $(echo build)");
    expect(parsed.args).toEqual(["run", "$(echo", "build)"]);
  });

  it("treats redirection as literal text", () => {
    const parsed = parseCommand("npm run build > out.txt");
    expect(parsed.args).toEqual(["run", "build", ">", "out.txt"]);
  });

  it("treats environment variable expansion as literal text", () => {
    const parsed = parseCommand("npm run $BUILD_CMD");
    expect(parsed.args).toEqual(["run", "$BUILD_CMD"]);
  });
});

describe("package manager sanitization", () => {
  it("sanitizes a normal package manager name", () => {
    expect(sanitizePackageManager("pnpm")).toBe("pnpm");
  });

  it("lowercases and trims", () => {
    expect(sanitizePackageManager("  NPM  ")).toBe("npm");
  });

  it("rejects names with unsafe characters instead of falling back to npm", () => {
    expect(() => sanitizePackageManager("npm; rm -rf /")).toThrow(/Unsupported package manager/);
  });

  it("rejects empty input instead of falling back to npm", () => {
    expect(() => sanitizePackageManager("")).toThrow(/Unsupported package manager/);
  });

  it("rejects injection in an installation plan request", () => {
    expect(() => getJsInstallationPlan("npm; rm -rf /")).toThrow(/Unsupported package manager/);
  });
});
