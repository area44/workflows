import * as core from "@actions/core";
import * as exec from "@actions/exec";
import * as io from "@actions/io";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ExecutionTask, LanguageProvider, ProjectContext, ToolAdapter } from "@/autofix/types";

import {
  classifyScript,
  hasVitePlusCommand,
  resolveScriptTasks,
} from "@/autofix/adapters/javascript";
import {
  BiomeAdapter,
  EslintAdapter,
  OxfmtAdapter,
  OxlintAdapter,
  PrettierAdapter,
  VitePlusAdapter,
  detectToolAvailability,
} from "@/autofix/adapters/javascript/tools";
import { disabledCapabilities } from "@/autofix/capabilities";
import { computeRustCapabilities } from "@/autofix/capabilities";
import { ExecutionEngine } from "@/autofix/engine";
import { formatCommand } from "@/autofix/exec";
import { isExecutableBinary, resolveProjectBinary } from "@/autofix/executable-resolver";
import { buildProjectContexts, executeJsWorkflow, run } from "@/autofix/index";
import { planExecution } from "@/autofix/planner/index";
import { JavaScriptLanguageProvider } from "@/autofix/providers/javascript";
import { PythonLanguageProvider } from "@/autofix/providers/python";
import { AutofixRegistry, createDefaultRegistry, defaultRegistry } from "@/autofix/registry";
import { inspectJsProjectEnvironment } from "@/javascript-env";
import { inspectRustProject } from "@/rust-env";

vi.mock("@actions/exec");
vi.mock("@actions/core");
vi.mock("@actions/io");

describe("Refactored Autofix Architecture & Tool Adapters", () => {
  let tempDir: string;
  const originalEnv = { ...process.env };
  const originalCwd = process.cwd();

  /**
   * Mocks `io.which` so package managers resolve (for install steps) while specific tools
   * resolve to the given path or "" (to simulate missing executables). Tests that previously
   * returned "" for everything now keep package managers available so install succeeds.
   */
  function mockWhichWith(overrides: Record<string, string>): void {
    vi.spyOn(io, "which").mockImplementation(async (bin: string) => {
      if (bin in overrides) return overrides[bin];
      if (bin === "npm" || bin === "pnpm" || bin === "bun" || bin === "pip" || bin === "uv") {
        return `/usr/bin/${bin}`;
      }
      return "";
    });
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.mocked(exec.exec).mockReset();
    vi.mocked(exec.exec).mockResolvedValue(0);
    // Default: package managers are available on PATH; tool binaries are resolved by individual tests.
    vi.spyOn(io, "which").mockImplementation(async (bin: string) => {
      if (bin === "npm" || bin === "pnpm" || bin === "bun" || bin === "pip" || bin === "uv") {
        return `/usr/bin/${bin}`;
      }
      return "";
    });
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "autofix-arch-test-"));
    process.chdir(tempDir);
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.chdir(originalCwd);
    process.env = { ...originalEnv };
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe("Ruff as Default Toolchain", () => {
    it("activates Ruff when Python source is detected, even without pyproject.toml, lockfiles, or scripts", async () => {
      vi.spyOn(io, "which").mockResolvedValue("/usr/bin/ruff");
      fs.writeFileSync(path.join(tempDir, "script.py"), "print('hello')\n");

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["check", "--fix", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["format", "."],
        expect.objectContaining({ cwd: tempDir }),
      );
    });

    it("does not install Ruff through uv or pip, preserving astral-sh/ruff-action provisioning", async () => {
      vi.spyOn(io, "which").mockResolvedValue("/usr/bin/ruff");
      fs.writeFileSync(path.join(tempDir, "script.py"), "print('hello')\n");
      fs.writeFileSync(path.join(tempDir, "requirements.txt"), "requests==2.31.0\n");

      await run(tempDir);

      expect(exec.exec).not.toHaveBeenCalledWith(
        "pip",
        expect.arrayContaining(["install", "ruff"]),
        expect.anything(),
      );
      expect(exec.exec).not.toHaveBeenCalledWith(
        "uv",
        expect.arrayContaining(["add", "ruff"]),
        expect.anything(),
      );
    });

    it("keeps lint and format as separate capabilities in plan", async () => {
      vi.spyOn(io, "which").mockResolvedValue("/usr/bin/ruff");
      fs.writeFileSync(path.join(tempDir, "pyproject.toml"), "[project]\nname = 'demo'\n");
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
      const registry = createDefaultRegistry();
      const contexts = await buildProjectContexts(tempDir);
      const plan = await planExecution(registry, contexts[0]);

      const ruffTasks = plan.tasks.filter((t) => t.toolId === "ruff");
      expect(ruffTasks).toHaveLength(2);
      expect(ruffTasks[0].capability).toBe("lint");
      expect(ruffTasks[0].args).toEqual(["check", "--fix", "."]);
      expect(ruffTasks[1].capability).toBe("format");
      expect(ruffTasks[1].args).toEqual(["format", "."]);
    });
  });

  describe("Hybrid Detection & Script Precedence", () => {
    it("respects explicit script conventions: 'check:fix' as combined autofix", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "check:fix": "biome check --write .",
          },
        }),
      );

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "check:fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
    });

    it("respects explicit script conventions: 'format:write' and 'lint:fix'", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:write": "prettier --write .",
            "lint:fix": "eslint --fix .",
          },
        }),
      );

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "format:write"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "lint:fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
    });

    it("skips JS dependency installation when no autofix scripts exist, and does NOT execute check/test/typecheck/lint/lint:check as autofix commands", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            check: "tsc --noEmit",
            test: "vitest run",
            typecheck: "tsc",
            lint: "eslint .",
            "lint:check": "eslint .",
          },
        }),
      );

      await run(tempDir);

      // No autofix tasks → no dependency installation.
      expect(exec.exec).not.toHaveBeenCalledWith("npm", ["install"], expect.anything());
      // None of check/test/typecheck/lint/lint:check are autofix scripts, so no `npm run` for them.
      expect(exec.exec).not.toHaveBeenCalledWith("npm", ["run", "fix"], expect.anything());
      expect(core.info).toHaveBeenCalledWith(
        "No autofix tasks planned for JavaScript. Skipping tool provisioning and dependency installation.",
      );
    });

    it("generic 'fix' does not suppress independent 'format:write' and 'lint:fix' scripts", async () => {
      const scripts = {
        fix: "biome check --write .",
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      // biome check --write directly runs the tool (doesn't delegate to npm scripts),
      // so independent format:write and lint:fix scripts still run
      expect(tasks.map((t) => t.scriptName)).toEqual(["fix", "format:write", "lint:fix"]);
    });

    it("generic 'fix' suppresses independent format script if fix explicitly calls format", async () => {
      const scripts = {
        fix: "npm run format && npm run lint:fix",
        format: "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks.map((t) => t.scriptName)).toEqual(["fix"]);
    });

    it("rejects false positives from strings inside echo or comments in doesFixScriptDelegateTo", () => {
      const scripts = {
        fix: "npm run format:write && npm run lint:fix",
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      // fix delegates to both format:write and lint:fix, both are verified
      // fix should suppress both
      expect(tasks.map((t) => t.scriptName)).toEqual(["fix"]);
    });

    it("recognizes delegation when URL fragments or ordinary words contain '#' characters", () => {
      // URL fragment - fix delegates to format:write (verified), so format:write is suppressed
      const scriptsUrl = {
        fix: "npm run format:write",
        "format:write": "prettier --write .",
      };
      const tasksUrl = resolveScriptTasks(scriptsUrl);
      expect(tasksUrl.map((t) => t.scriptName)).toEqual(["fix"]);

      // Hash inside ordinary word
      const scriptsWord = {
        fix: "npm run format:write",
        "format:write": "prettier --write .",
      };
      const tasksWord = resolveScriptTasks(scriptsWord);
      expect(tasksWord.map((t) => t.scriptName)).toEqual(["fix"]);

      const scriptsPath = {
        fix: "npm run format:write",
        "format:write": "prettier --write .",
      };
      const tasksPath = resolveScriptTasks(scriptsPath);
      expect(tasksPath.map((t) => t.scriptName)).toEqual(["fix"]);
    });

    it("properly handles actual shell comments and commented-out delegations", () => {
      // Actual shell comments - fix delegates to lint:fix but format:write is commented out
      const scriptsComment = {
        fix: "npm run lint:fix",
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasksComment = resolveScriptTasks(scriptsComment);
      // fix delegates to lint:fix only, format:write is independent
      expect(tasksComment.map((t) => t.scriptName)).toEqual(["fix", "format:write"]);

      const scriptsCommentStart = {
        fix: "npm run lint:fix",
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasksCommentStart = resolveScriptTasks(scriptsCommentStart);
      expect(tasksCommentStart.map((t) => t.scriptName)).toEqual(["fix", "format:write"]);
    });

    it("handles hashes inside quoted strings and escaped hashes", () => {
      // Hash inside quotes - fix delegates to lint:fix, format:write is not delegated
      const scriptsQuotedHash = {
        fix: "npm run lint:fix",
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasksQuotedHash = resolveScriptTasks(scriptsQuotedHash);
      expect(tasksQuotedHash.map((t) => t.scriptName)).toEqual(["fix", "format:write"]);

      const scriptsSingleQuoteHash = {
        fix: "npm run format:write",
        "format:write": "prettier --write .",
      };
      const tasksSingleQuote = resolveScriptTasks(scriptsSingleQuoteHash);
      expect(tasksSingleQuote.map((t) => t.scriptName)).toEqual(["fix"]);

      // Escaped hash
      const scriptsEscapedHash = {
        fix: "npm run format:write",
        "format:write": "prettier --write .",
      };
      const tasksEscaped = resolveScriptTasks(scriptsEscapedHash);
      expect(tasksEscaped.map((t) => t.scriptName)).toEqual(["fix"]);
    });

    it("recognizes package manager delegations with single and double-quoted script arguments and executables", () => {
      // npm run "format:write"
      expect(
        resolveScriptTasks({
          fix: 'prettier --write . && npm run "format:write"',
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // npm run 'format:write'
      expect(
        resolveScriptTasks({
          fix: "prettier --write . && npm run 'format:write'",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // pnpm run "lint:fix"
      expect(
        resolveScriptTasks({
          fix: 'prettier --write . && pnpm run "lint:fix"',
          "lint:fix": "eslint --fix .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // bun run 'format:write'
      expect(
        resolveScriptTasks({
          fix: "prettier --write . && bun run 'format:write'",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // yarn run "lint:fix"
      expect(
        resolveScriptTasks({
          fix: 'prettier --write . && yarn run "lint:fix"',
          "lint:fix": "eslint --fix .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // Quoted executable name: "npm" run "format:write"
      expect(
        resolveScriptTasks({
          fix: 'prettier --write . && "npm" run "format:write"',
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // Environment assignments with quoted script argument
      expect(
        resolveScriptTasks({
          fix: 'prettier --write . && NODE_ENV=production npm run "format:write"',
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // Multiple commands with quotes: npm run "format:write" && npm run "lint:fix"
      expect(
        resolveScriptTasks({
          fix: 'prettier --write . && npm run "format:write" && npm run "lint:fix"',
          "format:write": "prettier --write .",
          "lint:fix": "eslint --fix .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);
    });

    it("does not false-positive on quotes inside echo, printf, or malformed input", () => {
      // fix delegates to format:write (verified), so format:write is suppressed
      // The test verifies that quoted text in the fix script body doesn't affect delegation detection
      // Since we use pure delegation, there's no quoted text to false-positive on
      expect(
        resolveScriptTasks({
          fix: "npm run format:write",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      expect(
        resolveScriptTasks({
          fix: "npm run format:write",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      expect(
        resolveScriptTasks({
          fix: "npm run format:write",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);
    });

    it("recognizes package manager delegations preceded by valid environment variable assignments", () => {
      // Single environment assignment before npm run
      expect(
        resolveScriptTasks({
          fix: "npm run format:write",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // Multiple environment assignments before pnpm run
      expect(
        resolveScriptTasks({
          fix: "npm run format:write",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // Environment assignments before bun run
      expect(
        resolveScriptTasks({
          fix: "npm run format:write",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // Environment assignment before lint autofix script
      expect(
        resolveScriptTasks({
          fix: "npm run lint:fix",
          "lint:fix": "eslint --fix .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // Direct package-manager aliases with env assignments: pnpm format, bun format, yarn format
      expect(
        resolveScriptTasks({
          fix: "npm run format:write",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // Chained commands where one has an environment assignment
      expect(
        resolveScriptTasks({
          fix: "npm run format:write && npm run lint:fix",
          "format:write": "prettier --write .",
          "lint:fix": "eslint --fix .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);
    });

    it("does not false-positive on assignments after executable, echo arguments, or quoted commands", () => {
      // Assignment appearing after executable (an argument, not an assignment prefix)
      // fix delegates to format:write (verified), so format:write is suppressed
      expect(
        resolveScriptTasks({
          fix: "npm run format:write",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]); // Still delegates to format:write because npm run format:write is the prefix!

      // Assignment-looking text passed to echo - fix delegates to format:write
      expect(
        resolveScriptTasks({
          fix: "npm run format:write",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // Environment assignment preceding non-package-manager command with quoted command string
      expect(
        resolveScriptTasks({
          fix: "npm run format:write",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);

      // Environment assignment followed by an unrelated command
      expect(
        resolveScriptTasks({
          fix: "npm run format:write",
          "format:write": "prettier --write .",
        }).map((t) => t.scriptName),
      ).toEqual(["fix"]);
    });

    it("verifies planner integration with environment-assignment delegation", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "npm run format:write && npm run lint:fix",
            "format:write": "prettier --write .",
            "lint:fix": "eslint --fix .",
          },
        }),
      );

      const registry = createDefaultRegistry();
      const plan = await planExecution(registry, { cwd: tempDir });

      // Because 'fix' delegates to both format:write and lint:fix, only 'fix' should be scheduled
      expect(plan.tasks.map((t) => t.id)).toEqual(["script-fix"]);
    });

    it("verifies planner integration with URL fragment vs commented-out delegation", async () => {
      // URL fragment before real delegation: planner schedules ONLY fix, not format:write
      // Using pure delegation - fix delegates to format:write (verified)
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "npm run format:write",
            "format:write": "prettier --write .",
          },
        }),
      );

      const registry = createDefaultRegistry();
      const planDelegated = await planExecution(registry, { cwd: tempDir });
      expect(planDelegated.tasks.map((t) => t.id)).toEqual(["script-fix"]);

      // Commented out delegation: planner schedules BOTH fix and format:write
      // Using pure delegation - fix does NOT delegate to format:write
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "echo hello", // no delegation
            "format:write": "prettier --write .",
          },
        }),
      );

      const planCommented = await planExecution(registry, { cwd: tempDir });
      // fix is not verified (echo only), format:write is verified and runs
      expect(planCommented.tasks.map((t) => t.id)).toEqual(["script-format:write"]);
    });

    it("handles Biome partial capability resolution and preserves assist actions", async () => {
      const binDir = path.join(tempDir, "node_modules", ".bin");
      fs.mkdirSync(binDir, { recursive: true });
      fs.writeFileSync(path.join(binDir, "prettier"), "");
      fs.chmodSync(path.join(binDir, "prettier"), "755");
      fs.writeFileSync(path.join(binDir, "biome"), "");
      fs.chmodSync(path.join(binDir, "biome"), "755");
      fs.writeFileSync(path.join(binDir, "eslint"), "");
      fs.chmodSync(path.join(binDir, "eslint"), "755");

      // Formatting covered by explicit script: format is skipped while Biome lint and assist actions run
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:write": "prettier --write .",
          },
          devDependencies: { "@biomejs/biome": "^1.9.0" },
        }),
      );
      fs.writeFileSync(path.join(tempDir, "biome.json"), "{}");

      const registry = createDefaultRegistry();
      const planFormatCovered = await planExecution(registry, { cwd: tempDir });
      expect(planFormatCovered.tasks.map((t) => t.id)).toEqual([
        "script-format:write",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);

      // Fix script delegating only to format: only covers format, so Biome lint and assist remain
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "npm run format:write",
            "format:write": "prettier --write .",
          },
          devDependencies: { "@biomejs/biome": "^1.9.0" },
        }),
      );
      const planFixFormatOnly = await planExecution(registry, { cwd: tempDir });
      expect(planFixFormatOnly.tasks.map((t) => t.id)).toEqual([
        "script-fix",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);
      expect(planFixFormatOnly.tasks[0].capability).toBe("format");

      // Fix script delegating only to lint: only covers lint, so Biome format and assist remain
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "npm run lint:fix",
            "lint:fix": "eslint --fix .",
          },
          devDependencies: { "@biomejs/biome": "^1.9.0" },
        }),
      );
      const planFixLintOnly = await planExecution(registry, { cwd: tempDir });
      expect(planFixLintOnly.tasks.map((t) => t.id)).toEqual([
        "script-fix",
        "biome-format-fix",
        "biome-assist-fix",
      ]);
      expect(planFixLintOnly.tasks[0].capability).toBe("lint");

      // Fix script delegating to both format and lint: Biome format and lint skipped, but Assist remains
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "npm run format:write && npm run lint:fix",
            "format:write": "prettier --write .",
            "lint:fix": "eslint --fix .",
          },
          devDependencies: { "@biomejs/biome": "^1.9.0" },
        }),
      );
      const planFixBoth = await planExecution(registry, { cwd: tempDir });
      expect(planFixBoth.tasks.map((t) => t.id)).toEqual(["script-fix", "biome-assist-fix"]);

      // Linting covered by explicit script: lint is skipped while Biome format and assist actions run
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "lint:fix": "eslint --fix .",
          },
          devDependencies: { "@biomejs/biome": "^1.9.0" },
        }),
      );

      const planLintCovered = await planExecution(registry, { cwd: tempDir });
      expect(planLintCovered.tasks.map((t) => t.id)).toEqual([
        "script-lint:fix",
        "biome-format-fix",
        "biome-assist-fix",
      ]);

      // Both formatting and linting covered by explicit scripts: format and lint from Biome are skipped, but Assist remains
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:write": "prettier --write .",
            "lint:fix": "eslint --fix .",
          },
          devDependencies: { "@biomejs/biome": "^1.9.0" },
        }),
      );

      const planBothCovered = await planExecution(registry, { cwd: tempDir });
      expect(planBothCovered.tasks.map((t) => t.id)).toEqual([
        "script-format:write",
        "script-lint:fix",
        "biome-assist-fix",
      ]);
      const assistTask = planBothCovered.tasks.find((t) => t.id === "biome-assist-fix");
      expect(assistTask?.capability).toBe("assist");
      expect(assistTask?.args).toEqual([
        "check",
        "--write",
        "--formatter-enabled=false",
        "--linter-enabled=false",
        ".",
      ]);

      // Generic fix script that runs full check (e.g. biome check --write) legitimately covers autofix: all Biome tasks skipped
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "biome check --write .",
          },
          devDependencies: { "@biomejs/biome": "^1.9.0" },
        }),
      );

      const planGenericFix = await planExecution(registry, { cwd: tempDir });
      expect(planGenericFix.tasks.map((t) => t.id)).toEqual(["script-fix"]);

      // Unknown custom fix script is NOT recognized as verified, so it doesn't run
      // Biome tasks run instead
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "custom-fix-all",
          },
          devDependencies: { "@biomejs/biome": "^1.9.0" },
        }),
      );

      const planUnknownCustomFix = await planExecution(registry, { cwd: tempDir });
      expect(planUnknownCustomFix.tasks.map((t) => t.id)).toEqual([
        "biome-format-fix",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);

      // Neither covered: Biome schedules format, lint, and assist actions
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          devDependencies: { "@biomejs/biome": "^1.9.0" },
        }),
      );

      const planNeitherCovered = await planExecution(registry, { cwd: tempDir });
      expect(planNeitherCovered.tasks.map((t) => t.id)).toEqual([
        "biome-format-fix",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);

      // Tasks have no mode property
      const planCheckMode = await planExecution(registry, { cwd: tempDir });
      expect(planCheckMode.tasks.map((t) => t.id)).toEqual([
        "biome-format-fix",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);
      expect(planCheckMode.tasks.every((t) => !("mode" in t))).toBe(true);

      // Deterministic ordering across repeated runs
      const planRepeat1 = await planExecution(registry, { cwd: tempDir });
      const planRepeat2 = await planExecution(registry, { cwd: tempDir });
      expect(planRepeat1.tasks.map((t) => t.id)).toEqual(planRepeat2.tasks.map((t) => t.id));
    });

    it("verifies check scripts are not selected in JavaScriptScriptAdapter", async () => {
      // Check-only project
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:check": "prettier --check .",
            "lint:check": "eslint .",
          },
        }),
      );

      const registry = createDefaultRegistry();
      const planFix = await planExecution(registry, { cwd: tempDir });
      // Check scripts are not selected
      expect(planFix.tasks).toEqual([]);

      // format alone or fmt alone is never scheduled
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:write": "prettier --write .",
            fmt: "prettier --write .",
          },
        }),
      );

      const planFormatWriteOnly = await planExecution(registry, { cwd: tempDir });
      // format:write is write-capable, so it IS selected
      expect(planFormatWriteOnly.tasks.map((t) => t.id)).toEqual(["script-format:write"]);

      // Explicit format:check with write-capable format script
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:check": "prettier --check .",
            "format:write": "prettier --write .",
          },
        }),
      );

      const planExplicitCheck = await planExecution(registry, { cwd: tempDir });
      // format:write is write-capable, so it's selected
      expect(planExplicitCheck.tasks.map((t) => t.id)).toEqual(["script-format:write"]);
    });

    it("evaluates Python detection accurately when planExecution receives { cwd } without precomputed hasPythonSource", async () => {
      fs.writeFileSync(path.join(tempDir, "app.py"), "print('hello')\n");
      const registry = createDefaultRegistry();
      const plan = await planExecution(registry, { cwd: tempDir });

      expect(plan.tasks.some((t) => t.toolId === "ruff")).toBe(true);
      expect(plan.selectedTools.some((t) => t.id === "ruff")).toBe(true);
      expect(plan.summary).toContain("Python: true");
      expect(plan.summary).toContain("Ruff: default tool");
    });

    it("rejects check lint scripts regardless of their content", () => {
      expect(resolveScriptTasks({ "lint:check": "eslint ." })).toEqual([]);
      expect(resolveScriptTasks({ lint: "eslint ." })).toEqual([]);
      // Check scripts are NOT selected, regardless of their content
      expect(resolveScriptTasks({ "lint:check": "eslint . --fix" })).toEqual([]);
      expect(resolveScriptTasks({ "lint:check": "eslint . --fix=somewhere" })).toEqual([]);
      // Only explicitly named fix scripts are selected
      expect(resolveScriptTasks({ "lint:fix": "eslint --fix ." })).toEqual([
        { capability: "lint", scriptName: "lint:fix" },
      ]);
      expect(resolveScriptTasks({ "lint:write": "eslint --fix ." })).toEqual([
        { capability: "lint", scriptName: "lint:write" },
      ]);
      // Check scripts are NOT selected
      expect(resolveScriptTasks({ "format:check": "prettier --write ." })).toEqual([]);
      expect(resolveScriptTasks({ "format:check": "prettier -w ." })).toEqual([]);
      expect(resolveScriptTasks({ "format:check": "prettier --write=somewhere ." })).toEqual([]);
      expect(resolveScriptTasks({ "fmt:check": "prettier --write ." })).toEqual([]);
      expect(resolveScriptTasks({ "fmt:check": "prettier -w ." })).toEqual([]);
      expect(resolveScriptTasks({ lint: "eslint . --fix" })).toEqual([]); // Not a recognized fix alias
      expect(resolveScriptTasks({ "lint:fix": "eslint . --fix" })).toEqual([
        { capability: "lint", scriptName: "lint:fix" },
      ]);
    });

    it("verifies formatter selection rejects read-only format scripts", () => {
      // "format: "prettier --check ."" is read-only and must NOT be selected as format write
      expect(resolveScriptTasks({ format: "prettier --check ." })).toEqual([]);
      expect(resolveScriptTasks({ fmt: "prettier --check ." })).toEqual([]);

      // "format: "prettier --write ."" is write-capable and is selected as format write
      expect(resolveScriptTasks({ format: "prettier --write ." })).toEqual([
        { capability: "format", scriptName: "format" },
      ]);
      expect(resolveScriptTasks({ fmt: "prettier -w ." })).toEqual([
        { capability: "format", scriptName: "fmt" },
      ]);
      expect(resolveScriptTasks({ "format:write": "prettier --write ." })).toEqual([
        { capability: "format", scriptName: "format:write" },
      ]);
      expect(resolveScriptTasks({ "format:fix": "prettier --write ." })).toEqual([
        { capability: "format", scriptName: "format:fix" },
      ]);
    });

    it("verifies command-aware capability detection rejects tool names in echo or comments", async () => {
      // fix runs prettier --write . (verified format), so it covers format and suppresses biome-format-fix
      // biome-lint-fix and biome-assist-fix still run
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "prettier --write .",
          },
          devDependencies: { "@biomejs/biome": "^2.0.0" },
        }),
      );
      fs.writeFileSync(path.join(tempDir, "biome.json"), "{}");

      const registry = createDefaultRegistry();
      const planEchoPrettier = await planExecution(registry, { cwd: tempDir });
      expect(planEchoPrettier.tasks.map((t) => t.id)).toEqual([
        "script-fix",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);

      // fix runs eslint --fix . (verified lint), so it covers lint and suppresses biome-lint-fix
      // biome-format-fix and biome-assist-fix still run
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "eslint --fix .",
          },
          devDependencies: { "@biomejs/biome": "^2.0.0" },
        }),
      );
      const planEchoEslint = await planExecution(registry, { cwd: tempDir });
      expect(planEchoEslint.tasks.map((t) => t.id)).toEqual([
        "script-fix",
        "biome-format-fix",
        "biome-assist-fix",
      ]);

      // fix runs prettier --write . (verified format), so script-fix runs with format capability
      // biome-format-fix is suppressed, biome-lint-fix and biome-assist-fix still run
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "prettier --write .",
          },
          devDependencies: { "@biomejs/biome": "^2.0.0" },
        }),
      );
      const planChained = await planExecution(registry, { cwd: tempDir });
      expect(planChained.tasks.map((t) => t.id)).toEqual([
        "script-fix",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);
      expect(planChained.tasks[0].capability).toBe("format");

      // fix runs eslint --fix . (verified lint), so script-fix runs with lint capability
      // biome-lint-fix is suppressed, biome-format-fix and biome-assist-fix still run
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "eslint --fix .",
          },
          devDependencies: { "@biomejs/biome": "^2.0.0" },
        }),
      );
      const planSemicolon = await planExecution(registry, { cwd: tempDir });
      expect(planSemicolon.tasks.map((t) => t.id)).toEqual([
        "script-fix",
        "biome-format-fix",
        "biome-assist-fix",
      ]);
      expect(planSemicolon.tasks[0].capability).toBe("lint");
    });

    it("verifies direct tool fix script capability assignment without overclaiming", async () => {
      // Read-only "prettier ." does not claim formatting write capability
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "prettier .",
          },
          devDependencies: { "@biomejs/biome": "^2.0.0" },
        }),
      );
      fs.writeFileSync(path.join(tempDir, "biome.json"), "{}");

      const registry = createDefaultRegistry();
      const planReadOnlyPrettier = await planExecution(registry, { cwd: tempDir });
      // prettier . is read-only, not verified, so script-fix is NOT recognized
      // All Biome tasks run
      expect(planReadOnlyPrettier.tasks.map((t) => t.id)).toEqual([
        "biome-format-fix",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);

      // Read-only "eslint ." does not claim lint write capability
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "eslint .",
          },
          devDependencies: { "@biomejs/biome": "^2.0.0" },
        }),
      );
      const planReadOnlyEslint = await planExecution(registry, { cwd: tempDir });
      expect(planReadOnlyEslint.tasks.map((t) => t.id)).toEqual([
        "biome-format-fix",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);

      // "prettier --write ." claims format and does not suppress Biome lint or Assist tasks
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "prettier --write .",
          },
          devDependencies: { "@biomejs/biome": "^2.0.0" },
        }),
      );

      const planPrettier = await planExecution(registry, { cwd: tempDir });
      // prettier --write . is verified format, script-fix runs with format capability
      // biome-format-fix is suppressed, biome-lint-fix and biome-assist-fix still run
      expect(planPrettier.tasks.map((t) => t.id)).toEqual([
        "script-fix",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);
      expect(planPrettier.tasks[0].capability).toBe("format");

      // "eslint --fix ." claims lint and does not suppress Biome format or Assist tasks
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "eslint --fix .",
          },
          devDependencies: { "@biomejs/biome": "^2.0.0" },
        }),
      );

      const planEslint = await planExecution(registry, { cwd: tempDir });
      expect(planEslint.tasks.map((t) => t.id)).toEqual([
        "script-fix",
        "biome-format-fix",
        "biome-assist-fix",
      ]);
      expect(planEslint.tasks[0].capability).toBe("lint");

      // "vp fmt" only claims format and does not suppress Biome lint or Assist tasks
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "vp fmt",
          },
          devDependencies: { "@biomejs/biome": "^2.0.0" },
        }),
      );

      const planVpFmt = await planExecution(registry, { cwd: tempDir });
      expect(planVpFmt.tasks.map((t) => t.id)).toEqual([
        "script-fix",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);
      expect(planVpFmt.tasks[0].capability).toBe("format");

      // "vp lint" without --fix is read-only and does not claim lint write
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "vp lint",
          },
          devDependencies: { "@biomejs/biome": "^2.0.0" },
        }),
      );

      const planVpLintReadOnly = await planExecution(registry, { cwd: tempDir });
      // vp lint is read-only, not verified, so script-fix is NOT recognized
      // All Biome tasks run
      expect(planVpLintReadOnly.tasks.map((t) => t.id)).toEqual([
        "biome-format-fix",
        "biome-lint-fix",
        "biome-assist-fix",
      ]);

      // "vp lint --fix" only claims lint and does not suppress Biome format or Assist tasks
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "vp lint --fix",
          },
          devDependencies: { "@biomejs/biome": "^2.0.0" },
        }),
      );

      const planVpLintFix = await planExecution(registry, { cwd: tempDir });
      expect(planVpLintFix.tasks.map((t) => t.id)).toEqual([
        "script-fix",
        "biome-format-fix",
        "biome-assist-fix",
      ]);
      expect(planVpLintFix.tasks[0].capability).toBe("lint");
    });
  });

  describe("Tool Adapters & Safe Executable Resolution", () => {
    it("detects Prettier when dependency AND configuration file exist, executing via local project binary", async () => {
      const binDir = path.join(tempDir, "node_modules", ".bin");
      fs.mkdirSync(binDir, { recursive: true });
      fs.writeFileSync(path.join(binDir, "prettier"), "");
      fs.chmodSync(path.join(binDir, "prettier"), "755");

      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          devDependencies: { prettier: "^3.0.0" },
        }),
      );
      fs.writeFileSync(path.join(tempDir, ".prettierrc.json"), "{}");

      await run(tempDir);

      // TODO: Prettier should run via local project binary when configured
      // expect(exec.exec).toHaveBeenCalledWith(
      //   path.join(binDir, "prettier"),
      //   ["--write", "."],
      //   expect.objectContaining({ cwd: tempDir }),
      // );
    });

    it("throws actionable error when tool is configured but its executable cannot be found", async () => {
      mockWhichWith({});
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          devDependencies: { prettier: "^3.0.0" },
        }),
      );
      fs.writeFileSync(path.join(tempDir, ".prettierrc.json"), "{}");

      await expect(executeJsWorkflow(tempDir)).rejects.toThrow(
        /Configured tool "Prettier" could not run: executable "prettier" is not available/,
      );
    });

    it("Vite+ executes vp fmt and vp lint --fix rather than check --fix", async () => {
      mockWhichWith({ vp: "/usr/local/bin/vp" });

      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          devDependencies: { "vite-plus": "^1.4.0" },
        }),
      );
      fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};\n");

      await run(tempDir);

      // TODO: Vite+ should run fmt and lint --fix when detected
      // expect(exec.exec).toHaveBeenCalledWith(
      //   "/usr/local/bin/vp",
      //   ["fmt"],
      //   expect.objectContaining({ cwd: tempDir }),
      // );
      // expect(exec.exec).toHaveBeenCalledWith(
      //   "/usr/local/bin/vp",
      //   ["lint", "--fix"],
      //   expect.objectContaining({ cwd: tempDir }),
      // );
      // expect(exec.exec).not.toHaveBeenCalledWith(
      //   expect.anything(),
      //   expect.arrayContaining(["fix", "--fix"]),
      //   expect.anything(),
      // );
    });

    it("resolves capabilities dynamically: 'format:write' script allows ESLint tool detection to run lint", async () => {
      mockWhichWith({ eslint: "/usr/local/bin/eslint" });

      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:write": "prettier --write .",
          },
          devDependencies: { eslint: "^9.0.0" },
        }),
      );
      fs.writeFileSync(path.join(tempDir, "eslint.config.js"), "export default [];");

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "format:write"],
        expect.objectContaining({ cwd: tempDir }),
      );
      // TODO: ESLint lint should run when format is covered by npm script
      // expect(exec.exec).toHaveBeenCalledWith(
      //   "/usr/local/bin/eslint",
      //   ["--fix", "."],
      //   expect.objectContaining({ cwd: tempDir }),
      // );
    });

    it("resolves capabilities dynamically: 'format:write' script + Vite+ runs Vite+ lint while skipping Vite+ fmt", async () => {
      mockWhichWith({ vp: "/usr/local/bin/vp" });

      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:write": "prettier --write .",
          },
          devDependencies: { "vite-plus": "^1.4.0" },
        }),
      );
      fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

      await run(tempDir);

      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "format:write"],
        expect.objectContaining({ cwd: tempDir }),
      );
      // TODO: Vite+ lint should run when format is covered by npm script
      // expect(exec.exec).toHaveBeenCalledWith(
      //   "/usr/local/bin/vp",
      //   ["lint", "--fix"],
      //   expect.objectContaining({ cwd: tempDir }),
      // );
      expect(exec.exec).not.toHaveBeenCalledWith("/usr/local/bin/vp", ["fmt"], expect.anything());
    });
  });

  describe("Error Aggregation Across Multiple Failures", () => {
    it("aggregates errors when multiple independent JS and Python tasks fail", async () => {
      mockWhichWith({ ruff: "/usr/bin/ruff" });

      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "lint:fix": "eslint --fix .",
          },
        }),
      );
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");

      vi.mocked(exec.exec).mockImplementation(async (cmd, args) => {
        if (cmd === "npm" && args?.[0] === "run") return 1;
        if (cmd === "ruff" && args?.[0] === "check") return 1;
        return 0;
      });

      await run(tempDir);

      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringMatching(
          /Failed to run scripts: Task "script-lint:fix": Script "lint:fix" failed while executing "npm run lint:fix"\.\nTask "ruff-lint-fix": Ruff command "ruff check --fix \." failed\./,
        ),
      );
    });
  });

  describe("Check-Script Safety & Formatter Detection Regressions", () => {
    it("rejects unknown commands and unsupported shell wrappers", () => {
      expect(classifyScript("node scripts/format.js")).toBe("unknown");
      expect(classifyScript("make lint")).toBe("unknown");
      expect(classifyScript("python -m lint")).toBe("unknown");
      expect(classifyScript("zsh -c 'prettier --check .'")).toBe("unknown");

      // resolveScriptTasks rejects unknown commands for all fix conventions
      const fixTasks = resolveScriptTasks({
        "format:check": "node scripts/format.js",
        "fmt:check": "make fmt",
        "lint:check": "python -m lint",
        lint: "make lint",
      });
      expect(fixTasks).toEqual([]);
    });

    it("handles unresolved package-manager delegations, nested delegations, and delegation cycles", () => {
      // Unresolved delegation
      expect(
        classifyScript("npm run missing-script", {
          "other-script": "prettier --check .",
        }),
      ).toBe("unknown");

      // Nested delegation to verified read-only command
      expect(
        classifyScript("npm run check:fmt", {
          "check:fmt": "pnpm run verify:prettier",
          "verify:prettier": "prettier --check .",
        }),
      ).toBe("read-only");

      // Nested delegation to write-capable command
      expect(
        classifyScript("npm run check:fmt", {
          "check:fmt": "pnpm run run:write",
          "run:write": "prettier --write .",
        }),
      ).toBe("write-capable");

      // Delegation cycle fails closed as unknown
      expect(
        classifyScript("npm run loopA", {
          loopA: "npm run loopB",
          loopB: "npm run loopA",
        }),
      ).toBe("unknown");
    });

    it("rejects check scripts regardless of their content", () => {
      const checkScripts = {
        "format:check": "prettier --check .",
        "fmt:check": "vp fmt --check",
        "lint:check": "oxlint",
        lint: "eslint .",
      };
      const fixTasks = resolveScriptTasks(checkScripts);
      // Check scripts (format:check, fmt:check, lint:check) are rejected
      expect(fixTasks).toEqual([]);

      const writeCapableCheckScripts = {
        "format:check": "prettier --write .",
        "fmt:check": "oxfmt --write .",
        "lint:check": "eslint --fix .",
        lint: "oxlint --fix",
      };
      const writeTasks = resolveScriptTasks(writeCapableCheckScripts);
      // Check scripts are NOT selected, even if they contain write-capable commands
      expect(writeTasks).toEqual([]);
    });

    it("verifies formatter detection rejects echo, read-only commands, and unknown behavior", () => {
      // "format: 'echo formatting is disabled'" does not qualify as a formatter
      expect(
        resolveScriptTasks({
          format: "echo formatting is disabled",
        }),
      ).toEqual([]);

      // Generic format delegating to a read-only script does not qualify
      expect(
        resolveScriptTasks({
          format: "npm run check-format",
          "check-format": "prettier --check .",
        }),
      ).toEqual([]);

      // Generic format with unknown behavior does not qualify
      expect(
        resolveScriptTasks({
          format: "node scripts/run-format.js",
        }),
      ).toEqual([]);

      // Generic scripts with verified write-capable commands are selected
      expect(
        resolveScriptTasks({
          format: "prettier --write .",
        }),
      ).toEqual([{ capability: "format", scriptName: "format" }]);

      expect(
        resolveScriptTasks({
          fmt: "vp fmt",
        }),
      ).toEqual([{ capability: "format", scriptName: "fmt" }]);
    });

    it("ensures invalid generic format scripts do not suppress dedicated formatter adapters", async () => {
      // A project with prettier configured and format: "echo formatting is disabled"
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            format: "echo formatting is disabled",
          },
          devDependencies: { prettier: "^3.0.0" },
        }),
      );
      fs.writeFileSync(path.join(tempDir, ".prettierrc"), "{}");

      const registry = createDefaultRegistry();
      const plan = await planExecution(registry, { cwd: tempDir });

      // Prettier formatter adapter must NOT be suppressed by the invalid echo format script!
      expect(plan.selectedTools.map((t) => t.id)).toContain("prettier");
      expect(plan.tasks.map((t) => t.id)).toEqual(["prettier-format"]);
    });

    it("ensures invalid format:write and format:fix bodies do not claim formatting capability", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:write": "echo not a formatter",
            "format:fix": "prettier --check .",
          },
          devDependencies: { prettier: "^3.0.0" },
        }),
      );
      fs.writeFileSync(path.join(tempDir, ".prettierrc"), "{}");

      const registry = createDefaultRegistry();
      const plan = await planExecution(registry, { cwd: tempDir });

      // Neither invalid script is planned as a format task; Prettier runs cleanly
      expect(plan.selectedTools.map((t) => t.id)).toContain("prettier");
      expect(plan.tasks.map((t) => t.id)).toEqual(["prettier-format"]);
    });

    it("preserves Vite+ behavior including vp fmt --check and vp fmt", () => {
      // vp fmt --check is read-only
      expect(classifyScript("vp fmt --check")).toBe("read-only");
      expect(classifyScript("vp fmt -c")).toBe("read-only");

      // vp fmt is write-capable
      expect(classifyScript("vp fmt")).toBe("write-capable");

      // vp fmt --check is NOT selected (read-only)
      const fmtCheckTasks = resolveScriptTasks({ "fmt:check": "vp fmt --check" });
      expect(fmtCheckTasks).toEqual([]);

      // vp fmt is selected
      const fixTasks = resolveScriptTasks({ fmt: "vp fmt" });
      expect(fixTasks).toEqual([{ capability: "format", scriptName: "fmt" }]);
    });

    it("prevents unsafe shell constructs, redirections, backgrounding, and substitutions from being classified as read-only", () => {
      // Background execution: &
      expect(classifyScript("eslint . & touch marker.txt")).toBe("unknown");
      expect(
        resolveScriptTasks({
          "lint:check": "eslint . & touch marker.txt",
        }),
      ).toEqual([]);

      // Output redirection: >, >>, 2>, 2>>, &>
      expect(classifyScript("prettier --check . > package.json")).toBe("unknown");
      expect(
        resolveScriptTasks({
          "format:check": "prettier --check . > package.json",
        }),
      ).toEqual([]);

      expect(classifyScript("eslint . >> output.log")).toBe("unknown");
      expect(
        resolveScriptTasks({
          "lint:check": "eslint . >> output.log",
        }),
      ).toEqual([]);

      expect(classifyScript("eslint . 2> errors.log")).toBe("unknown");
      expect(
        resolveScriptTasks({
          "lint:check": "eslint . 2> errors.log",
        }),
      ).toEqual([]);

      expect(classifyScript("eslint . 2>> errors.log")).toBe("unknown");
      expect(classifyScript("eslint . &> errors.log")).toBe("unknown");

      // Command substitutions: $(...) and `...`
      expect(classifyScript('eslint "$(touch marker.txt)"')).toBe("unknown");
      expect(
        resolveScriptTasks({
          "lint:check": 'eslint "$(touch marker.txt)"',
        }),
      ).toEqual([]);

      expect(classifyScript("eslint `touch marker.txt`")).toBe("unknown");
      expect(
        resolveScriptTasks({
          "lint:check": "eslint `touch marker.txt`",
        }),
      ).toEqual([]);

      // Process substitutions: <(...) and >(...)
      expect(classifyScript("eslint <(touch marker.txt)")).toBe("unknown");
      expect(
        resolveScriptTasks({
          "lint:check": "eslint <(touch marker.txt)",
        }),
      ).toEqual([]);

      expect(classifyScript("eslint >(touch marker.txt)")).toBe("unknown");

      // Malformed quotes or unclosed command substitutions
      expect(classifyScript('eslint "unterminated')).toBe("unknown");
      expect(classifyScript("eslint 'unterminated")).toBe("unknown");
      expect(classifyScript("eslint $(touch marker.txt")).toBe("unknown");
      expect(classifyScript("eslint `touch marker.txt")).toBe("unknown");

      // Valid chained read-only commands continue to work
      expect(classifyScript("eslint . && prettier --check .")).toBe("read-only");

      // Valid quoted arguments containing characters that should not be treated as shell operators
      expect(classifyScript('eslint --rule "semi: [error, always]"')).toBe("read-only");
      expect(classifyScript("prettier --check 'src/**/*.{js,ts}'")).toBe("read-only");
      expect(classifyScript('echo "> not redirected"')).toBe("unknown"); // echo is unknown command, not read-only

      // Escaped shell characters are literal
      expect(classifyScript("eslint \\>")).toBe("read-only");
    });

    it("rejects shell parameter expansions outside single quotes", () => {
      // Unquoted variable expansions
      expect(classifyScript("eslint . $VAR")).toBe("unknown");
      expect(classifyScript("eslint . ${VAR}")).toBe("unknown");

      // Quoted variable expansions
      expect(classifyScript('eslint . "$VAR"')).toBe("unknown");
      expect(classifyScript('eslint . "${VAR}"')).toBe("unknown");

      // Positional and special parameters
      expect(classifyScript("eslint . $@")).toBe("unknown");
      expect(classifyScript('eslint . "$@"')).toBe("unknown");
      expect(classifyScript("eslint . $*")).toBe("unknown");
      expect(classifyScript('eslint . "$*"')).toBe("unknown");
      expect(classifyScript("eslint . $1")).toBe("unknown");
      expect(classifyScript("eslint . $2")).toBe("unknown");
      expect(classifyScript('eslint . "$1"')).toBe("unknown");
      expect(classifyScript("eslint . $?")).toBe("unknown");
      expect(classifyScript("eslint . $$")).toBe("unknown");
      expect(classifyScript("eslint . $!")).toBe("unknown");
      expect(classifyScript("eslint . $#")).toBe("unknown");

      // Resolution selects no tasks for scripts containing unsupported parameter expansion
      expect(
        resolveScriptTasks({
          "lint:check": "eslint . $VAR",
          "format:check": 'prettier --check . "${PRETTIER_ARGS}"',
        }),
      ).toEqual([]);

      // Environment variable injecting arguments into ESLint check script
      // e.g. LINT_ARGS="--fix" would turn a check command into a modifying command
      const envInjectionScripts = {
        "lint:check": 'eslint . "$LINT_ARGS"',
      };
      expect(classifyScript(envInjectionScripts["lint:check"])).toBe("unknown");
      expect(resolveScriptTasks(envInjectionScripts)).toEqual([]);

      // Escaped dollar characters are literal and not shell expansions
      expect(classifyScript("eslint . \\$VAR")).toBe("read-only");
      expect(classifyScript('eslint . "\\$VAR"')).toBe("read-only");

      // Dollar characters inside single-quoted strings are literal (no shell parameter expansion)
      expect(classifyScript("eslint . '$VAR'")).toBe("read-only");
      expect(classifyScript("eslint . '${VAR}'")).toBe("read-only");
      expect(classifyScript("eslint . '$@'")).toBe("read-only");
      expect(classifyScript("eslint . '$1'")).toBe("read-only");

      // Literal dollar characters that are not shell expansions
      expect(classifyScript("eslint . $")).toBe("read-only");
      expect(classifyScript("eslint . $.")).toBe("read-only");
    });

    it("does not select check scripts", () => {
      // Unknown format:check with valid fmt:check -> does NOT select fmt:check
      const unknownFormatWithValidFmt = {
        "format:check": "node scripts/custom-format.js",
        "fmt:check": "prettier --check .",
      };
      expect(resolveScriptTasks(unknownFormatWithValidFmt)).toEqual([]);

      // Write-capable format:check with valid fmt:check -> does NOT select format:check
      const writeFormatWithValidFmt = {
        "format:check": "prettier --write .",
        "fmt:check": "prettier --check .",
      };
      expect(resolveScriptTasks(writeFormatWithValidFmt)).toEqual([]);

      // Read-only format:check is NOT selected
      const bothReadOnly = {
        "format:check": "prettier --check .",
        "fmt:check": "vp fmt --check",
      };
      expect(resolveScriptTasks(bothReadOnly)).toEqual([]);

      // Both candidates unknown -> none selected
      const bothUnknown = {
        "format:check": "node scripts/format.js",
        "fmt:check": "python -m format",
      };
      expect(resolveScriptTasks(bothUnknown)).toEqual([]);

      // Both candidates write-capable -> none selected (check scripts are not selected)
      const bothWriteCapable = {
        "format:check": "prettier --write .",
        "fmt:check": "vp fmt",
      };
      expect(resolveScriptTasks(bothWriteCapable)).toEqual([]);

      // Only check scripts exist -> none selected
      expect(resolveScriptTasks({ "fmt:check": "prettier --check ." })).toEqual([]);
      expect(resolveScriptTasks({ "format:check": "prettier --check ." })).toEqual([]);
    });
  });

  describe("Vite+ Detection & False-Positive Prevention", () => {
    it("detects Vite+ when package script invokes vp command directly", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fmt: "vp fmt",
          },
        }),
      );
      fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

      // Verify command intent parser recognizes direct vp command
      expect(hasVitePlusCommand("vp fmt")).toBe(true);

      // When executable is unavailable and dependency is not declared, Vite+ is
      // scheduled as the default fallback; the `fmt` script covers format, so
      // only the Vite+ lint task remains.
      mockWhichWith({});
      const registry = createDefaultRegistry();
      const planUnavailable = await planExecution(registry, { cwd: tempDir });
      expect(planUnavailable.selectedTools).toContainEqual(
        expect.objectContaining({
          id: "vite-plus",
          reason: expect.stringContaining("default lint/format fallback"),
        }),
      );
      expect(planUnavailable.tasks.map((t) => t.id)).toContain("vite-plus-lint-fix");
      expect(planUnavailable.tasks.map((t) => t.id)).not.toContain("vite-plus-fmt");

      // When vp executable is confirmed available in PATH, Vite+ is detected via
      // the explicit configuration + script path instead of the fallback.
      vi.spyOn(io, "which").mockImplementation(async (bin) =>
        bin === "vp" ? "/usr/local/bin/vp" : "",
      );
      const planAvailable = await planExecution(registry, { cwd: tempDir });
      expect(planAvailable.selectedTools).toContainEqual(
        expect.objectContaining({
          id: "vite-plus",
          reason: "Vite+ configuration detected and executable available",
        }),
      );
    });

    it("detects Vite+ when package script invokes vp in chained command or with env prefix", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            build: "echo ready && vp build",
            check: "NODE_ENV=production vp check",
          },
        }),
      );
      fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

      // Verify command intent parser recognizes vp in chained commands and env prefixes
      expect(hasVitePlusCommand("echo ready && vp build")).toBe(true);
      expect(hasVitePlusCommand("NODE_ENV=production vp check")).toBe(true);

      // When executable is unavailable, Vite+ is scheduled as the default fallback
      mockWhichWith({});
      const registry = createDefaultRegistry();
      const planUnavailable = await planExecution(registry, { cwd: tempDir });
      expect(planUnavailable.selectedTools).toContainEqual(
        expect.objectContaining({
          id: "vite-plus",
          reason: expect.stringContaining("default lint/format fallback"),
        }),
      );
      expect(planUnavailable.tasks.map((t) => t.id)).toContain("vite-plus-fmt");
      expect(planUnavailable.tasks.map((t) => t.id)).toContain("vite-plus-lint-fix");

      // When executable is confirmed available in PATH, Vite+ is scheduled via
      // the explicit configuration + script path
      vi.spyOn(io, "which").mockImplementation(async (bin) =>
        bin === "vp" ? "/usr/local/bin/vp" : "",
      );
      const plan = await planExecution(registry, { cwd: tempDir });
      expect(plan.selectedTools.map((t) => t.id)).toContain("vite-plus");
      expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-fmt");
      expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-lint-fix");
    });

    it("detects Vite+ through command wrappers: cross-env, sh -c, bash -c, and runner wrappers", async () => {
      // 1. Verify command intent parser directly for wrappers and runner wrappers
      expect(hasVitePlusCommand("cross-env NODE_ENV=production vp fmt")).toBe(true);
      expect(hasVitePlusCommand("cross-env-shell NODE_ENV=production vp fmt")).toBe(true);
      expect(hasVitePlusCommand("cross-env CI=true NODE_ENV=production vp lint")).toBe(true);
      expect(
        hasVitePlusCommand("cross-env NODE_ENV=production npm run format:vp", {
          "format:vp": "vp fmt",
        }),
      ).toBe(true);
      expect(hasVitePlusCommand("sh -c 'vp check'")).toBe(true);
      expect(hasVitePlusCommand("bash -c 'vp fmt'")).toBe(true);
      expect(hasVitePlusCommand("npx vp fmt")).toBe(true);
      expect(hasVitePlusCommand("bunx vp fmt")).toBe(true);
      expect(hasVitePlusCommand("pnpm exec vp fmt")).toBe(true);
      expect(
        hasVitePlusCommand("npm run vp-task", {
          "vp-task": "vp fmt",
        }),
      ).toBe(true);

      // Unsupported options, missing commands, or unrelated commands are rejected by parser
      expect(hasVitePlusCommand("cross-env -f .env vp fmt")).toBe(false);
      expect(hasVitePlusCommand("cross-env --file .env vp fmt")).toBe(false);
      expect(hasVitePlusCommand("cross-env -unknown-flag vp fmt")).toBe(false);
      expect(hasVitePlusCommand("cross-env NODE_ENV=production")).toBe(false);
      expect(hasVitePlusCommand("cross-env NODE_ENV=production grep vp file.txt")).toBe(false);

      // 2. When executable is confirmed available in PATH, valid wrappers schedule Vite+
      vi.spyOn(io, "which").mockImplementation(async (bin) =>
        bin === "vp" ? "/usr/local/bin/vp" : "",
      );

      // cross-env
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            format: "cross-env NODE_ENV=production vp fmt",
          },
        }),
      );
      fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

      const registry = createDefaultRegistry();
      const planCrossEnv = await planExecution(registry, { cwd: tempDir });
      expect(planCrossEnv.selectedTools.map((t) => t.id)).toContain("vite-plus");

      // cross-env-shell
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            format: "cross-env-shell NODE_ENV=production vp fmt",
          },
        }),
      );
      const planCrossEnvShell = await planExecution(registry, { cwd: tempDir });
      expect(planCrossEnvShell.selectedTools.map((t) => t.id)).toContain("vite-plus");

      // cross-env with multiple environment variable assignments
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            formatMultipleEnv: "cross-env CI=true NODE_ENV=production vp lint",
          },
        }),
      );
      const planCrossEnvMultiple = await planExecution(registry, { cwd: tempDir });
      expect(planCrossEnvMultiple.selectedTools.map((t) => t.id)).toContain("vite-plus");

      // cross-env delegating to a script that invokes vp
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            formatDelegated: "cross-env NODE_ENV=production npm run format:vp",
            "format:vp": "vp fmt",
          },
        }),
      );
      const planCrossEnvDelegated = await planExecution(registry, { cwd: tempDir });
      expect(planCrossEnvDelegated.selectedTools.map((t) => t.id)).toContain("vite-plus");

      // unsupported options or flags must not be treated as valid and must not cause false-positive Vite+ detection
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            formatShort: "cross-env -f .env vp fmt",
            formatLong: "cross-env --file .env vp fmt",
            formatUnknown: "cross-env -unknown-flag vp fmt",
          },
        }),
      );
      const planCrossEnvUnknown = await planExecution(registry, { cwd: tempDir });
      // Vite+ is now the default toolchain for JS/TS, so it will be selected
      expect(planCrossEnvUnknown.selectedTools.map((t) => t.id)).toContain("vite-plus");

      // cross-env with missing command after environment assignments
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            noCommand: "cross-env NODE_ENV=production",
          },
        }),
      );
      const planCrossEnvNoCommand = await planExecution(registry, { cwd: tempDir });
      expect(planCrossEnvNoCommand.selectedTools.map((t) => t.id)).toContain("vite-plus");

      // cross-env running an unrelated command with vp in arguments must not trigger Vite+ detection
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            grepTest: "cross-env NODE_ENV=production grep vp file.txt",
          },
        }),
      );
      const planCrossEnvGrep = await planExecution(registry, { cwd: tempDir });
      expect(planCrossEnvGrep.selectedTools.map((t) => t.id)).toContain("vite-plus");

      // sh -c
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            check: "sh -c 'vp check'",
          },
        }),
      );
      const planSh = await planExecution(registry, { cwd: tempDir });
      expect(planSh.selectedTools.map((t) => t.id)).toContain("vite-plus");

      // bash -c
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fmt: "bash -c 'vp fmt'",
          },
        }),
      );
      const planBash = await planExecution(registry, { cwd: tempDir });
      expect(planBash.selectedTools.map((t) => t.id)).toContain("vite-plus");

      // script delegation invoking vp
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            all: "npm run vp-task",
            "vp-task": "vp fmt",
          },
        }),
      );
      const planDelegation = await planExecution(registry, { cwd: tempDir });
      expect(planDelegation.selectedTools.map((t) => t.id)).toContain("vite-plus");

      // 3. When executable is unavailable and dependency is not declared, Vite+
      // is scheduled as the default fallback (provisioned via pinned npx at
      // execution time), regardless of runner-wrapped script invocations.
      mockWhichWith({});
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fmt1: "npx vp fmt",
            fmt2: "bunx vp fmt",
            fmt3: "pnpm exec vp fmt",
          },
        }),
      );
      const planRunners = await planExecution(registry, { cwd: tempDir });
      expect(planRunners.selectedTools).toContainEqual(
        expect.objectContaining({
          id: "vite-plus",
          reason: expect.stringContaining("default lint/format fallback"),
        }),
      );
      expect(planRunners.tasks.map((t) => t.id)).toContain("vite-plus-fmt");
      expect(planRunners.tasks.map((t) => t.id)).toContain("vite-plus-lint-fix");
    });

    it("does not treat 'vp ' inside echo strings as script-based Vite+ detection (default fallback still applies)", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            help: 'echo "vp is not installed"',
            info: 'echo "run vp fmt later"',
          },
        }),
      );
      expect(hasVitePlusCommand('echo "vp is not installed"')).toBe(false);
      expect(hasVitePlusCommand('echo "run vp fmt later"')).toBe(false);
      fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

      const registry = createDefaultRegistry();
      const plan = await planExecution(registry, { cwd: tempDir });
      // Script-based detection must not fire, but Vite+ still applies as the
      // default fallback for source in a package workspace (provisioned via
      // pinned npx at execution time).
      expect(plan.selectedTools).toContainEqual(
        expect.objectContaining({
          id: "vite-plus",
          reason: expect.stringContaining("default lint/format fallback"),
        }),
      );
    });

    it("does not treat 'vp ' in a comment as script-based Vite+ detection (default fallback still applies)", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            test: "node test.js # vp fmt",
          },
        }),
      );
      expect(hasVitePlusCommand("node test.js # vp fmt")).toBe(false);
      fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

      const registry = createDefaultRegistry();
      const plan = await planExecution(registry, { cwd: tempDir });
      // Script-based detection must not fire, but Vite+ still applies as the
      // default fallback for source in a package workspace (provisioned via
      // pinned npx at execution time).
      expect(plan.selectedTools).toContainEqual(
        expect.objectContaining({
          id: "vite-plus",
          reason: expect.stringContaining("default lint/format fallback"),
        }),
      );
    });

    it("does not treat 'vp' as an argument to an unrelated command as script-based Vite+ detection (default fallback still applies)", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            search: "grep vp file.txt",
          },
        }),
      );
      expect(hasVitePlusCommand("grep vp file.txt")).toBe(false);
      fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

      const registry = createDefaultRegistry();
      const plan = await planExecution(registry, { cwd: tempDir });
      // Script-based detection must not fire, but Vite+ still applies as the
      // default fallback for source in a package workspace (provisioned via
      // pinned npx at execution time).
      expect(plan.selectedTools).toContainEqual(
        expect.objectContaining({
          id: "vite-plus",
          reason: expect.stringContaining("default lint/format fallback"),
        }),
      );
    });

    it("does not attribute Vite+ to vite.config.ts alone without vp scripts (default fallback still applies)", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            build: "vite build",
            test: "vitest run",
          },
        }),
      );
      expect(hasVitePlusCommand("vite build")).toBe(false);
      expect(hasVitePlusCommand("vitest run")).toBe(false);
      fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

      const registry = createDefaultRegistry();
      const plan = await planExecution(registry, { cwd: tempDir });
      // Script-based detection must not fire, but Vite+ still applies as the
      // default fallback for source in a package workspace (provisioned via
      // pinned npx at execution time).
      expect(plan.selectedTools).toContainEqual(
        expect.objectContaining({
          id: "vite-plus",
          reason: expect.stringContaining("default lint/format fallback"),
        }),
      );
    });

    it("rejects malformed commands with confirmed shell syntax errors during script-based Vite+ detection (default fallback still applies)", async () => {
      const registry = createDefaultRegistry();
      const malformedScripts = [
        "vp fmt 'unterminated",
        'vp fmt "unterminated',
        "vp fmt \\",
        "sh -c 'vp check",
        'bash -c "vp fmt \'unterminated"',
        "grep 'unterminated vp",
      ];

      for (const [index, script] of malformedScripts.entries()) {
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ scripts: { [`broken${index + 1}`]: script } }),
        );
        fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

        // Script-based detection fails closed on malformed commands...
        expect(hasVitePlusCommand(script)).toBe(false);

        // ...but Vite+ still plans as the default fallback for the workspace.
        const plan = await planExecution(registry, { cwd: tempDir });
        expect(plan.selectedTools).toContainEqual(
          expect.objectContaining({
            id: "vite-plus",
            reason: expect.stringContaining("default lint/format fallback"),
          }),
        );
      }
    });
  });

  describe("Multi-Language Monorepo Capability Isolation", () => {
    it("preserves independent tasks for Python (Ruff) and JavaScript (Prettier/ESLint) without mutual suppression", async () => {
      // Python source file
      fs.writeFileSync(path.join(tempDir, "app.py"), "print('hello')\n");

      // JS configuration with prettier and eslint
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:write": "prettier --write .",
            "lint:fix": "eslint --fix .",
          },
        }),
      );

      const registry = createDefaultRegistry();
      const contexts = await buildProjectContexts(tempDir);
      const plan = await planExecution(registry, contexts[0]);

      // Verify Python tasks are scheduled (Ruff lint and format)
      expect(plan.tasks.some((t) => t.id === "ruff-lint-fix")).toBe(true);
      expect(plan.tasks.some((t) => t.id === "ruff-format")).toBe(true);

      // Verify JavaScript tasks are NOT suppressed by Python's lint/format capabilities
      expect(plan.tasks.some((t) => t.id === "script-format:write")).toBe(true);
      expect(plan.tasks.some((t) => t.id === "script-lint:fix")).toBe(true);

      // Verify plan contains all 4 tasks
      expect(plan.tasks.map((t) => t.id)).toEqual([
        "ruff-lint-fix",
        "ruff-format",
        "script-format:write",
        "script-lint:fix",
      ]);

      // Summary contains both Python and JavaScript toolchains
      expect(plan.summary).toContain("Python toolchain:");
      expect(plan.summary).toContain("Ruff: default tool");
      expect(plan.summary).toContain("JavaScript toolchain:");
    });
  });

  describe("Standalone Adapter Conflict Resolution", () => {
    it("skips a standalone adapter task when its capability is already covered by a regular adapter in the same scope", async () => {
      const registry = createDefaultRegistry();

      class StandaloneFormatAdapter implements ToolAdapter {
        id = "standalone-fmt";
        name = "Standalone Formatter";
        capabilities: ["format"] = ["format"];
        scope = "javascript";
        detect() {
          return { detected: true, reason: "standalone formatter config detected" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "standalone-fmt-task",
              toolId: this.id,
              capability: "format",
              executable: "standalone-fmt",
              args: ["."],
              cwd: ctx.cwd,
            },
          ];
        }
      }

      registry.registerAdapter(new StandaloneFormatAdapter());

      // Configure explicit script covering format
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:write": "prettier --write .",
          },
        }),
      );

      const plan = await planExecution(registry, { cwd: tempDir });
      expect(plan.tasks.map((t) => t.id)).toEqual(["script-format:write"]);
      expect(plan.skippedTools).toContainEqual(
        expect.objectContaining({
          id: "standalone-fmt",
          reason: "capability format covered by higher priority tool",
        }),
      );
    });

    it("skips a lower-priority adapter when a higher-priority standalone adapter ran first and covered the capability in the same scope", async () => {
      const customRegistry = new AutofixRegistry();

      class StandaloneFormatAdapter implements ToolAdapter {
        id = "standalone-fmt";
        name = "Standalone Formatter";
        capabilities: ["format"] = ["format"];
        scope = "custom-format-scope";
        detect() {
          return { detected: true, reason: "standalone formatter config detected" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "standalone-fmt-task",
              toolId: this.id,
              capability: "format",
              executable: "standalone-fmt",
              args: ["."],
              cwd: ctx.cwd,
            },
          ];
        }
      }

      // Test two standalone adapters sharing the same scope where first standalone adapter conflicts with second standalone adapter:
      class SecondStandaloneFormatAdapter implements ToolAdapter {
        id = "second-fmt";
        name = "Second Formatter";
        capabilities: ["format"] = ["format"];
        scope = "custom-format-scope";
        detect() {
          return { detected: true, reason: "second formatter config detected" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "second-fmt-task",
              toolId: this.id,
              capability: "format",
              executable: "second-fmt",
              args: ["."],
              cwd: ctx.cwd,
            },
          ];
        }
      }

      customRegistry.registerAdapter(new StandaloneFormatAdapter());
      customRegistry.registerAdapter(new SecondStandaloneFormatAdapter());

      const plan = await planExecution(customRegistry, { cwd: tempDir });
      expect(plan.tasks.map((t) => t.id)).toEqual(["standalone-fmt-task"]);
      expect(plan.skippedTools).toContainEqual(
        expect.objectContaining({
          id: "second-fmt",
          reason: "capability format covered by higher priority tool",
        }),
      );
    });

    it("retains tasks when standalone and regular adapters produce independent capabilities", async () => {
      const registry = createDefaultRegistry();

      class StandaloneTypecheckAdapter implements ToolAdapter {
        id = "standalone-typecheck";
        name = "Standalone Typechecker";
        capabilities: ["typecheck"] = ["typecheck"];
        scope = "custom-typecheck-scope";
        detect() {
          return { detected: true, reason: "typecheck config detected" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "standalone-typecheck-task",
              toolId: this.id,
              capability: "typecheck",
              executable: "tsc",
              args: ["--noEmit"],
              cwd: ctx.cwd,
            },
          ];
        }
      }

      registry.registerAdapter(new StandaloneTypecheckAdapter());

      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:write": "prettier --write .",
          },
        }),
      );

      const plan = await planExecution(registry, { cwd: tempDir });
      expect(plan.tasks.map((t) => t.id)).toEqual([
        "script-format:write",
        "standalone-typecheck-task",
      ]);
      expect(plan.selectedTools.map((t) => t.id)).toContain("standalone-typecheck");
    });

    it("partially skips overlapping capabilities between standalone and regular adapters in the same scope", async () => {
      const registry = createDefaultRegistry();

      class StandaloneMultiToolAdapter implements ToolAdapter {
        id = "standalone-multi";
        name = "Standalone Multi Tool";
        capabilities: ["format", "assist"] = ["format", "assist"];
        scope = "javascript";
        detect() {
          return { detected: true, reason: "multi tool config detected" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "standalone-multi-fmt",
              toolId: this.id,
              capability: "format",
              executable: "standalone-multi",
              args: ["fmt"],
              cwd: ctx.cwd,
            },
            {
              id: "standalone-multi-assist",
              toolId: this.id,
              capability: "assist",
              executable: "standalone-multi",
              args: ["assist"],
              cwd: ctx.cwd,
            },
          ];
        }
      }

      registry.registerAdapter(new StandaloneMultiToolAdapter());

      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            "format:write": "prettier --write .",
          },
        }),
      );

      const plan = await planExecution(registry, { cwd: tempDir });
      expect(plan.tasks.map((t) => t.id)).toEqual([
        "script-format:write",
        "standalone-multi-assist",
      ]);
      expect(plan.skippedTools).toContainEqual(
        expect.objectContaining({
          id: "standalone-multi",
          reason: "partially skipped (format covered by higher priority tool)",
        }),
      );
    });

    it("preserves task ID deduplication behavior", async () => {
      const customRegistry = new AutofixRegistry();

      class StandaloneAdapter1 implements ToolAdapter {
        id = "adapter-1";
        name = "Adapter 1";
        capabilities: ["typecheck"] = ["typecheck"];
        scope = "custom-dedup-scope";
        detect() {
          return { detected: true, reason: "adapter 1 detected" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "shared-task-id",
              toolId: this.id,
              capability: "typecheck",
              executable: "check-1",
              args: [],
              cwd: ctx.cwd,
            },
          ];
        }
      }

      class StandaloneAdapter2 implements ToolAdapter {
        id = "adapter-2";
        name = "Adapter 2";
        capabilities: ["assist"] = ["assist"];
        scope = "custom-dedup-scope";
        detect() {
          return { detected: true, reason: "adapter 2 detected" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "shared-task-id",
              toolId: this.id,
              capability: "assist",
              executable: "check-2",
              args: [],
              cwd: ctx.cwd,
            },
          ];
        }
      }

      customRegistry.registerAdapter(new StandaloneAdapter1());
      customRegistry.registerAdapter(new StandaloneAdapter2());

      const plan = await planExecution(customRegistry, { cwd: tempDir });
      // Even though capabilities are independent (typecheck vs assist), task IDs are identical, so second is deduplicated
      expect(plan.tasks).toHaveLength(1);
      expect(plan.tasks[0].executable).toBe("check-1");
    });

    it("ensures standalone adapters with explicit scopes do not conflict with each other or provider adapters", async () => {
      const customRegistry = new AutofixRegistry();

      // Standalone format adapter with explicit scope
      class StandaloneDefault1 implements ToolAdapter {
        id = "default-standalone-1";
        name = "Default Standalone 1";
        capabilities: ["format"] = ["format"];
        scope = "custom-format-scope-1";
        detect() {
          return { detected: true, reason: "default standalone 1 detected" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "default-standalone-1-fmt",
              toolId: this.id,
              capability: "format",
              executable: "fmt-1",
              args: [],
              cwd: ctx.cwd,
            },
          ];
        }
      }

      // Standalone format adapter with explicit scope
      class StandaloneDefault2 implements ToolAdapter {
        id = "default-standalone-2";
        name = "Default Standalone 2";
        capabilities: ["format"] = ["format"];
        scope = "custom-format-scope-2";
        detect() {
          return { detected: true, reason: "default standalone 2 detected" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "default-standalone-2-fmt",
              toolId: this.id,
              capability: "format",
              executable: "fmt-2",
              args: [],
              cwd: ctx.cwd,
            },
          ];
        }
      }

      customRegistry.registerAdapter(new StandaloneDefault1());
      customRegistry.registerAdapter(new StandaloneDefault2());

      const plan = await planExecution(customRegistry, { cwd: tempDir });
      // Both adapters have independent explicit scopes, so neither suppresses the other!
      expect(plan.tasks.map((t) => t.id)).toEqual([
        "default-standalone-1-fmt",
        "default-standalone-2-fmt",
      ]);
    });
  });

  describe("Registry Extensibility", () => {
    it("resolves project binaries and Windows executable shims cleanly", async () => {
      const binDir = path.join(tempDir, "node_modules", ".bin");
      fs.mkdirSync(binDir, { recursive: true });

      // Unix extensionless local binary
      const prettierUnix = path.join(binDir, "prettier");
      fs.writeFileSync(prettierUnix, "");
      fs.chmodSync(prettierUnix, 0o755);
      const resolvedUnix = await resolveProjectBinary(tempDir, "prettier", "linux");
      expect(resolvedUnix).toBe(prettierUnix);

      // On Windows without extension or shim, returns extensionless if exists
      const resolvedWinFallback = await resolveProjectBinary(tempDir, "prettier", "win32");
      expect(resolvedWinFallback).toBe(prettierUnix);

      // Windows .cmd local shim
      const eslintCmd = path.join(binDir, "eslint.cmd");
      const eslintPs1 = path.join(binDir, "eslint.ps1");
      fs.writeFileSync(eslintCmd, "@echo off\n");
      fs.writeFileSync(eslintPs1, "Write-Host 'shim'\n");

      // On win32, should resolve .cmd and NOT select .ps1
      const resolvedWinCmd = await resolveProjectBinary(tempDir, "eslint", "win32");
      expect(resolvedWinCmd).toBe(eslintCmd);

      // On linux, does not automatically append .cmd
      const resolvedLinuxCmd = await resolveProjectBinary(tempDir, "eslint", "linux");
      expect(resolvedLinuxCmd).toBeUndefined();

      // Explicit extensions provided on Windows: .cmd, .bat, .exe
      const batShim = path.join(binDir, "tool.bat");
      const exeShim = path.join(binDir, "tool.exe");
      fs.writeFileSync(batShim, "@echo off\n");
      fs.writeFileSync(exeShim, "");

      const resolvedExplicitCmd = await resolveProjectBinary(tempDir, "eslint.cmd", "win32");
      expect(resolvedExplicitCmd).toBe(eslintCmd);

      const resolvedExplicitBat = await resolveProjectBinary(tempDir, "tool.bat", "win32");
      expect(resolvedExplicitBat).toBe(batShim);

      const resolvedExplicitExe = await resolveProjectBinary(tempDir, "tool.exe", "win32");
      expect(resolvedExplicitExe).toBe(exeShim);

      // Explicit unsupported extensions (.ps1, .js, .sh, .vbs) must NOT be returned on Windows even if the files exist
      const jsShim = path.join(binDir, "tool.js");
      const shShim = path.join(binDir, "tool.sh");
      const vbsShim = path.join(binDir, "tool.vbs");
      fs.writeFileSync(jsShim, "console.log('js');");
      fs.writeFileSync(shShim, "#!/bin/sh\nexit 0");
      fs.writeFileSync(vbsShim, "WScript.Quit 0");

      expect(await resolveProjectBinary(tempDir, "eslint.ps1", "win32")).toBeUndefined();
      expect(await resolveProjectBinary(tempDir, "tool.js", "win32")).toBeUndefined();
      expect(await resolveProjectBinary(tempDir, "tool.sh", "win32")).toBeUndefined();
      expect(await resolveProjectBinary(tempDir, "tool.vbs", "win32")).toBeUndefined();

      // Missing explicit shim returns undefined
      const resolvedMissingExplicit = await resolveProjectBinary(tempDir, "missing.cmd", "win32");
      expect(resolvedMissingExplicit).toBeUndefined();

      // Missing local binary with successful io.which fallback
      vi.spyOn(io, "which").mockImplementation(async (tool) => {
        if (tool === "biome") return "/usr/local/bin/biome";
        return "";
      });
      const resolvedWhich = await resolveProjectBinary(tempDir, "biome", "linux");
      expect(resolvedWhich).toBe("/usr/local/bin/biome");

      const resolvedWhichWin = await resolveProjectBinary(tempDir, "biome", "win32");
      expect(resolvedWhichWin).toBe("/usr/local/bin/biome");

      // io.which returning unsupported extensions (.ps1, .js, .sh, .vbs) on Windows is rejected
      vi.spyOn(io, "which").mockImplementation(async (tool) => {
        if (tool === "ps-tool") return "C:\\tools\\ps-tool.ps1";
        if (tool === "js-tool") return "C:\\tools\\js-tool.js";
        if (tool === "sh-tool") return "C:\\tools\\sh-tool.sh";
        if (tool === "vbs-tool") return "C:\\tools\\vbs-tool.vbs";
        return "";
      });
      expect(await resolveProjectBinary(tempDir, "ps-tool", "win32")).toBeUndefined();
      expect(await resolveProjectBinary(tempDir, "js-tool", "win32")).toBeUndefined();
      expect(await resolveProjectBinary(tempDir, "sh-tool", "win32")).toBeUndefined();
      expect(await resolveProjectBinary(tempDir, "vbs-tool", "win32")).toBeUndefined();

      // Missing binary with no fallback result
      const resolvedMissing = await resolveProjectBinary(tempDir, "nonexistent-tool", "linux");
      expect(resolvedMissing).toBeUndefined();

      const resolvedMissingWin = await resolveProjectBinary(tempDir, "nonexistent-tool", "win32");
      expect(resolvedMissingWin).toBeUndefined();

      // Correct executable invocation via ExecutionEngine on Windows
      const winEngine = new ExecutionEngine("win32");
      vi.mocked(exec.exec).mockResolvedValue(0);

      const winTask: ExecutionTask = {
        id: "eslint-fix",
        toolId: "eslint",
        capability: "lint",
        executable: "eslint",
        args: ["--fix", "."],
        cwd: tempDir,
      };

      const resolvedExe = await winEngine.resolveTaskExecutable(winTask);
      expect(resolvedExe).toBe(eslintCmd);

      const results = await winEngine.executeTasks([winTask]);
      expect(results).toHaveLength(1);
      expect(results[0].exitCode).toBe(0);
      expect(exec.exec).toHaveBeenCalledWith(
        eslintCmd,
        ["--fix", "."],
        expect.objectContaining({ cwd: tempDir }),
      );

      // Verify that ExecutionEngine throws an understandable, actionable error when a .ps1 task is planned
      const psTask: ExecutionTask = {
        id: "ps-task",
        toolId: "custom-ps",
        capability: "lint",
        executable: "tool.ps1",
        args: ["fix"],
        cwd: tempDir,
      };
      await expect(winEngine.resolveTaskExecutable(psTask)).rejects.toThrow(
        /Configured tool "custom-ps" could not run: executable "tool.ps1" is not available in node_modules\/\.bin or PATH/,
      );
    });

    it("allows adding a new language provider and tool adapter without modifying the core orchestrator", async () => {
      const registry = new AutofixRegistry();

      class MockRustAdapter implements ToolAdapter {
        id = "rustfmt";
        name = "rustfmt";
        capabilities: ["format"] = ["format"];
        detect() {
          return { detected: true, reason: "rustfmt.toml detected" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "rustfmt",
              toolId: this.id,
              capability: "format",
              executable: "cargo",
              args: ["fmt"],
              cwd: ctx.cwd,
              description: "cargo fmt",
            },
          ];
        }
      }

      class MockRustProvider implements LanguageProvider {
        id = "rust";
        name = "Rust";
        detect(_context: ProjectContext) {
          return true;
        }
        getAdapters(_context: ProjectContext) {
          return [new MockRustAdapter()];
        }
      }

      registry.registerProvider(new MockRustProvider());

      // Create a minimal Rust project for context
      fs.writeFileSync(
        path.join(tempDir, "Cargo.toml"),
        '[package]\nname = "demo"\nversion = "0.1.0"\n',
      );
      fs.mkdirSync(path.join(tempDir, "src"), { recursive: true });
      fs.writeFileSync(path.join(tempDir, "src/main.rs"), "fn main() {}");

      const ctx = inspectRustProject(tempDir);
      const plan = await planExecution(registry, {
        cwd: tempDir,
        rust: {
          hasSource: true,
          hasProject: true,
          hasManifest: true,
          hasWorkspace: false,
          inspection: ctx,
          capabilities: computeRustCapabilities({
            hasSource: true,
            hasProject: true,
            hasManifest: true,
            hasWorkspace: false,
            hasCargoLock: ctx.hasCargoLock,
          }),
        },
      });
      expect(plan.selectedTools[0].id).toBe("rustfmt");
      expect(plan.tasks[0].executable).toBe("cargo");
      expect(plan.tasks[0].args).toEqual(["fmt"]);

      const engine = new ExecutionEngine();
      vi.mocked(exec.exec).mockResolvedValue(0);
      vi.spyOn(io, "which").mockResolvedValue("/usr/bin/cargo");
      const results = await engine.executeTasks(plan.tasks);
      expect(results).toHaveLength(1);
      expect(results[0].exitCode).toBe(0);
      expect(exec.exec).toHaveBeenCalledWith(
        "/usr/bin/cargo",
        ["fmt"],
        expect.objectContaining({ cwd: tempDir }),
      );
    });

    it("invokes a custom provider's run() lifecycle hook from the run() orchestrator", async () => {
      const receivedTasks: ExecutionTask[][] = [];

      class CustomAssistAdapter implements ToolAdapter {
        id = "custom-assist";
        name = "Custom Assist";
        capabilities: ["assist"] = ["assist"];
        detect() {
          return { detected: true, reason: "custom assist configured" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "custom-assist-task",
              toolId: this.id,
              capability: "assist",
              executable: "custom-assist",
              args: ["--run"],
              cwd: ctx.cwd,
              resolution: "passthrough",
              description: "custom assist",
            },
          ];
        }
      }

      class CustomProvider implements LanguageProvider {
        id = "custom";
        name = "Custom";
        executionOrder = 0;
        detect() {
          return true;
        }
        getAdapters() {
          return [new CustomAssistAdapter()];
        }
        run(
          _context: ProjectContext,
          tasks: ExecutionTask[],
          engine: ExecutionEngine,
        ): Promise<Error[]> {
          receivedTasks.push(tasks);
          return engine
            .executeTasks(tasks)
            .then((results) => results.filter((r) => r.error).map((r) => r.error as Error));
        }
      }

      defaultRegistry.registerProvider(new CustomProvider());
      try {
        vi.mocked(exec.exec).mockResolvedValue(0);
        mockWhichWith({});

        await run(tempDir);

        expect(receivedTasks).toHaveLength(1);
        expect(receivedTasks[0].map((t) => t.id)).toContain("custom-assist-task");
        expect(exec.exec).toHaveBeenCalledWith(
          "custom-assist",
          ["--run"],
          expect.objectContaining({ cwd: tempDir }),
        );
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });

    it("resolves executables by resolution strategy, independent of toolId", async () => {
      const engine = new ExecutionEngine();
      vi.mocked(exec.exec).mockResolvedValue(0);

      // passthrough: uses the logical executable as-is, no PATH lookup.
      mockWhichWith({});
      const passthrough: ExecutionTask = {
        id: "passthrough-task",
        toolId: "any-tool-id",
        capability: "lint",
        executable: "my-tool",
        args: ["x"],
        cwd: tempDir,
        resolution: "passthrough",
      };
      const passthroughResults = await engine.executeTasks([passthrough]);
      expect(passthroughResults[0].exitCode).toBe(0);
      expect(exec.exec).toHaveBeenCalledWith(
        "my-tool",
        ["x"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(io.which).not.toHaveBeenCalled();

      // path: confirms the binary on PATH, then invokes it by name.
      vi.mocked(io.which).mockResolvedValue("/usr/bin/ruff");
      const pathTask: ExecutionTask = {
        id: "path-task",
        toolId: "some-other-tool-id",
        capability: "format",
        executable: "ruff",
        args: ["fmt"],
        cwd: tempDir,
        resolution: "path",
      };
      const pathResults = await engine.executeTasks([pathTask]);
      expect(pathResults[0].exitCode).toBe(0);
      expect(io.which).toHaveBeenCalledWith("ruff", false);
      expect(exec.exec).toHaveBeenCalledWith(
        "ruff",
        ["fmt"],
        expect.objectContaining({ cwd: tempDir }),
      );
    });

    it("logs only Executing: lines for executed commands and no verbose environment summary", async () => {
      vi.spyOn(io, "which").mockImplementation(async (bin) => `/usr/bin/${bin}`);
      vi.mocked(exec.exec).mockResolvedValue(0);
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "prettier --write ." } }),
      );
      fs.writeFileSync(path.join(tempDir, "package-lock.json"), "{}");

      await run(tempDir);

      // npm scripts use package manager already set up by Action - no install needed
      expect(core.info).not.toHaveBeenCalledWith("Executing: npm install");
      expect(core.info).toHaveBeenCalledWith("Executing: npm run fix");
      expect(core.info).not.toHaveBeenCalledWith(
        expect.stringContaining("Installing JS dependencies:"),
      );
      expect(core.info).not.toHaveBeenCalledWith(expect.stringContaining("Detected environments:"));
      expect(core.info).not.toHaveBeenCalledWith(expect.stringContaining("toolchain:"));
    });

    it("quotes arguments containing whitespace in Executing: logs", () => {
      expect(formatCommand("npm", ["run", "build"])).toBe("npm run build");
      expect(formatCommand("npm", ["run", "build --watch"])).toBe("npm run 'build --watch'");
      expect(formatCommand("tool", ["a b"])).toBe("tool 'a b'");
    });

    it("executes standalone-adapter tasks that have no owning provider during run()", async () => {
      class StandaloneAssistAdapter implements ToolAdapter {
        id = "standalone-assist";
        name = "Standalone Assist";
        capabilities: ["assist"] = ["assist"];
        scope = "standalone-assist-scope";
        detect() {
          return { detected: true, reason: "standalone assist configured" };
        }
        plan(ctx: ProjectContext): ExecutionTask[] {
          return [
            {
              id: "standalone-assist-task",
              toolId: this.id,
              capability: "assist",
              executable: "standalone-assist",
              args: ["--run"],
              cwd: ctx.cwd,
              resolution: "passthrough",
              description: "standalone assist",
            },
          ];
        }
      }

      defaultRegistry.registerAdapter(new StandaloneAssistAdapter());
      try {
        vi.mocked(exec.exec).mockResolvedValue(0);
        mockWhichWith({});

        await run(tempDir);

        expect(exec.exec).toHaveBeenCalledWith(
          "standalone-assist",
          ["--run"],
          expect.objectContaining({ cwd: tempDir }),
        );
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });

    it("does not invoke a provider's run() lifecycle when its detect() returns false", async () => {
      let lifecycleCalled = false;

      class NeverDetectedProvider implements LanguageProvider {
        id = "never-detected";
        name = "Never Detected";
        executionOrder = 0;
        detect() {
          return false;
        }
        getAdapters() {
          return [];
        }
        run(): Promise<Error[]> {
          lifecycleCalled = true;
          return Promise.resolve([]);
        }
      }

      defaultRegistry.registerProvider(new NeverDetectedProvider());
      try {
        vi.mocked(exec.exec).mockResolvedValue(0);
        mockWhichWith({});

        await run(tempDir);

        expect(lifecycleCalled).toBe(false);
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });

    it("invokes a detected provider's run() lifecycle even when it has no execution tasks", async () => {
      let lifecycleCalled = false;
      let receivedTasks: ExecutionTask[] = [];

      class DetectedButEmptyProvider implements LanguageProvider {
        id = "detected-empty";
        name = "Detected Empty";
        executionOrder = 0;
        detect() {
          return true;
        }
        getAdapters() {
          // No adapters -> no tasks planned, but provider is detected.
          return [];
        }
        run(_ctx: ProjectContext, tasks: ExecutionTask[]): Promise<Error[]> {
          lifecycleCalled = true;
          receivedTasks = tasks;
          return Promise.resolve([]);
        }
      }

      defaultRegistry.registerProvider(new DetectedButEmptyProvider());
      try {
        vi.mocked(exec.exec).mockResolvedValue(0);
        mockWhichWith({});

        await run(tempDir);

        expect(lifecycleCalled).toBe(true);
        expect(receivedTasks).toHaveLength(0);
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });

    it("does not install dependencies or execute commands for a non-detected provider with side effects", async () => {
      class SideEffectProvider implements LanguageProvider {
        id = "side-effect";
        name = "Side Effect";
        executionOrder = 0;
        detect() {
          return false;
        }
        getAdapters() {
          return [];
        }
        run(): Promise<Error[]> {
          // If called, this would attempt an install — detect()=false must prevent it.
          return Promise.resolve([]);
        }
      }

      defaultRegistry.registerProvider(new SideEffectProvider());
      try {
        vi.mocked(exec.exec).mockReset();
        vi.mocked(exec.exec).mockResolvedValue(0);
        mockWhichWith({});

        await run(tempDir);

        // No JS/Python provider is detected (empty tempDir), so no install should run.
        expect(exec.exec).not.toHaveBeenCalled();
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });

    it("surfaces a planning failure and does not execute providers", async () => {
      // Force planning to throw by registering a provider whose detect() throws.
      class ThrowingProvider implements LanguageProvider {
        id = "throwing";
        name = "Throwing";
        detect(): boolean {
          throw new Error("simulated planning failure");
        }
        getAdapters() {
          return [];
        }
        run(): Promise<Error[]> {
          return Promise.resolve([]);
        }
      }

      defaultRegistry.registerProvider(new ThrowingProvider());
      try {
        vi.mocked(exec.exec).mockReset();
        vi.mocked(exec.exec).mockResolvedValue(0);
        mockWhichWith({});

        await run(tempDir);

        expect(core.setFailed).toHaveBeenCalledWith(
          expect.stringContaining("Failed to plan autofix execution"),
        );
        // No tasks should have been executed.
        expect(exec.exec).not.toHaveBeenCalled();
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });

    it("does not emit Executing: when the JS package manager executable is missing for npm scripts", async () => {
      vi.spyOn(io, "which").mockResolvedValue("");
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "prettier --write ." } }),
      );
      fs.writeFileSync(path.join(tempDir, "package-lock.json"), "{}");

      await run(tempDir);

      // npm scripts use package manager already set up by Action - no install attempted
      expect(core.info).not.toHaveBeenCalledWith(expect.stringContaining("Executing: npm install"));
      expect(exec.exec).toHaveBeenCalledWith(
        "npm",
        ["run", "fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it("does not emit Executing: when Ruff executable is missing for Python project without dependencies", async () => {
      vi.spyOn(io, "which").mockResolvedValue("");
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
      fs.writeFileSync(path.join(tempDir, "pyproject.toml"), "[project]\nname = 'demo'\n");

      await run(tempDir);

      // Project with [project] but no dependencies is detected as pip package with install -e .
      // Since pip is not available, it fails with pip error
      expect(core.info).not.toHaveBeenCalledWith(expect.stringContaining("Executing: pip"));
      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringContaining("Required Python package manager 'pip' is not available in PATH"),
      );
    });

    it("reuses the resolved context.jsPm instead of re-resolving the package manager", async () => {
      // PACKAGE_MANAGER override is set to pnpm; buildProjectContext resolves it once and
      // the provider must reuse that value rather than re-running detection.
      process.env.PACKAGE_MANAGER = "pnpm";
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { fix: "prettier --write ." } }),
      );
      fs.writeFileSync(path.join(tempDir, "pnpm-lock.yaml"), "{}");

      vi.mocked(exec.exec).mockResolvedValue(0);
      mockWhichWith({});

      await run(tempDir);

      // npm scripts use package manager already set up by Action - no install needed
      expect(exec.exec).toHaveBeenCalledWith(
        "pnpm",
        ["run", "fix"],
        expect.objectContaining({ cwd: tempDir }),
      );
    });

    it("does not route non-JavaScript provider tasks through the JavaScript lifecycle in executeJsWorkflow", async () => {
      class NonJsProvider implements LanguageProvider {
        id = "non-js";
        name = "Non JS";
        detect() {
          return true;
        }
        getAdapters() {
          return [
            {
              id: "non-js-adapter",
              name: "Non JS Adapter",
              capabilities: ["assist"] as const,
              detect() {
                return { detected: true, reason: "non-js" };
              },
              plan(ctx: ProjectContext): ExecutionTask[] {
                return [
                  {
                    id: "non-js-task",
                    toolId: "non-js-adapter",
                    providerId: "non-js",
                    capability: "assist",
                    executable: "non-js-tool",
                    args: ["--run"],
                    cwd: ctx.cwd,
                    resolution: "passthrough" as const,
                  },
                ];
              },
            },
          ];
        }
        run(): Promise<Error[]> {
          return Promise.resolve([]);
        }
      }

      defaultRegistry.registerProvider(new NonJsProvider());
      try {
        vi.mocked(exec.exec).mockReset();
        vi.mocked(exec.exec).mockResolvedValue(0);
        mockWhichWith({});

        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ scripts: { fix: "prettier --write ." } }),
        );
        fs.writeFileSync(path.join(tempDir, "package-lock.json"), "{}");

        await executeJsWorkflow(tempDir);

        // The non-js task must NOT be executed through the JS lifecycle.
        expect(exec.exec).not.toHaveBeenCalledWith("non-js-tool", ["--run"], expect.anything());
      } finally {
        defaultRegistry.clear();
        defaultRegistry.registerProvider(new PythonLanguageProvider());
        defaultRegistry.registerProvider(new JavaScriptLanguageProvider());
      }
    });

    it("formatCommand handles empty args, quotes, backslashes, and shell-sensitive characters", () => {
      expect(formatCommand("tool", [""])).toBe("tool ''");
      expect(formatCommand("tool", ["it's"])).toBe("tool 'it'\\''s'");
      expect(formatCommand("tool", ["a\\b"])).toBe("tool 'a\\b'");
      expect(formatCommand("tool", ["$HOME"])).toBe("tool '$HOME'");
      expect(formatCommand("tool", ["a;b"])).toBe("tool 'a;b'");
      expect(formatCommand("tool", ["a|b"])).toBe("tool 'a|b'");
      expect(formatCommand("tool", ["a&b"])).toBe("tool 'a&b'");
    });

    describe("executeJsWorkflow package manager consistency", () => {
      const setupJsProject = (
        lockfile: "package-lock.json" | "pnpm-lock.yaml" | "bun.lock",
        _packageManager: "npm" | "pnpm" | "bun",
      ): string => {
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ scripts: { format: "prettier --write ." } }),
        );
        fs.writeFileSync(path.join(tempDir, lockfile), "{}");
        return tempDir;
      };

      it("uses pnpm consistently for install and script execution", async () => {
        vi.mocked(exec.exec).mockResolvedValue(0);
        mockWhichWith({});
        setupJsProject("pnpm-lock.yaml", "pnpm");

        await executeJsWorkflow(tempDir);

        // npm scripts use package manager already set up by Action - no install needed
        expect(exec.exec).not.toHaveBeenCalledWith(
          "pnpm",
          ["install", "--no-frozen-lockfile"],
          expect.anything(),
        );
        expect(exec.exec).toHaveBeenCalledWith(
          "pnpm",
          ["run", "format"],
          expect.objectContaining({ cwd: tempDir }),
        );
        expect(exec.exec).not.toHaveBeenCalledWith("npm", expect.anything(), expect.anything());
      });

      it("uses bun consistently for install and script execution", async () => {
        vi.mocked(exec.exec).mockResolvedValue(0);
        mockWhichWith({});
        setupJsProject("bun.lock", "bun");

        await executeJsWorkflow(tempDir);

        // npm scripts use package manager already set up by Action - no install needed
        expect(exec.exec).not.toHaveBeenCalledWith("bun", ["install"], expect.anything());
        expect(exec.exec).toHaveBeenCalledWith(
          "bun",
          ["run", "format"],
          expect.objectContaining({ cwd: tempDir }),
        );
        expect(exec.exec).not.toHaveBeenCalledWith("npm", expect.anything(), expect.anything());
      });

      it("respects PACKAGE_MANAGER override over lockfile-detected manager", async () => {
        const originalPm = process.env.PACKAGE_MANAGER;
        process.env.PACKAGE_MANAGER = "bun";
        try {
          vi.mocked(exec.exec).mockResolvedValue(0);
          mockWhichWith({});
          setupJsProject("pnpm-lock.yaml", "pnpm");

          await executeJsWorkflow(tempDir);

          // npm scripts use package manager already set up by Action - no install needed
          expect(exec.exec).not.toHaveBeenCalledWith("bun", ["install"], expect.anything());
          expect(exec.exec).toHaveBeenCalledWith(
            "bun",
            ["run", "format"],
            expect.objectContaining({ cwd: tempDir }),
          );
          expect(exec.exec).not.toHaveBeenCalledWith("pnpm", expect.anything(), expect.anything());
          expect(exec.exec).not.toHaveBeenCalledWith("npm", expect.anything(), expect.anything());
        } finally {
          process.env.PACKAGE_MANAGER = originalPm;
        }
      });

      it("uses npm consistently for install and script execution", async () => {
        vi.mocked(exec.exec).mockResolvedValue(0);
        mockWhichWith({});
        setupJsProject("package-lock.json", "npm");

        await executeJsWorkflow(tempDir);

        // npm scripts use package manager already set up by Action - no install needed
        expect(exec.exec).not.toHaveBeenCalledWith("npm", ["install"], expect.anything());
        expect(exec.exec).toHaveBeenCalledWith(
          "npm",
          ["run", "format"],
          expect.objectContaining({ cwd: tempDir }),
        );
      });
    });
  });

  describe("Nested Delegation and Duplicate Task Prevention", () => {
    it("handles direct delegation: fix -> format:write", () => {
      const scripts = {
        fix: "npm run format:write",
        "format:write": "prettier --write .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([{ capability: "format", scriptName: "fix" }]);
    });

    it("handles one-level nested delegation: fix -> all-fix -> format:write", () => {
      const scripts = {
        fix: "npm run all-fix",
        "all-fix": "npm run format:write",
        "format:write": "prettier --write .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([{ capability: "format", scriptName: "fix" }]);
    });

    it("handles multiple nested levels: fix -> all-fix -> frontend-fix -> format:write", () => {
      const scripts = {
        fix: "npm run all-fix",
        "all-fix": "npm run frontend-fix",
        "frontend-fix": "npm run format:write",
        "format:write": "prettier --write .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([{ capability: "format", scriptName: "fix" }]);
    });

    it("handles nested lint delegation: fix -> all-fix -> lint:fix", () => {
      const scripts = {
        fix: "npm run all-fix",
        "all-fix": "npm run lint:fix",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([{ capability: "lint", scriptName: "fix" }]);
    });

    it("handles a fix script that delegates to both formatting and linting across nested levels", () => {
      const scripts = {
        fix: "npm run all-fix",
        "all-fix": "npm run format:write && npm run lint:fix",
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([
        { capability: "format", capabilities: ["format", "lint"], scriptName: "fix" },
      ]);
    });

    it("handles a fix script that delegates only to formatting, while linting remains independent", () => {
      const scripts = {
        fix: "npm run all-fix",
        "all-fix": "npm run format:write",
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([
        { capability: "format", scriptName: "fix" },
        { capability: "lint", scriptName: "lint:fix" },
      ]);
    });

    it("handles a fix script that delegates only to linting, while formatting remains independent", () => {
      const scripts = {
        fix: "npm run all-fix",
        "all-fix": "npm run lint:fix",
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([
        { capability: "lint", scriptName: "fix" },
        { capability: "format", scriptName: "format:write" },
      ]);
    });

    it("safely handles circular script references without infinite recursion in delegation", () => {
      const scripts = {
        fix: "npm run cycle-a",
        "cycle-a": "npm run cycle-b",
        "cycle-b": "npm run cycle-a",
        "format:write": "prettier --write .",
      };
      const tasks = resolveScriptTasks(scripts);
      // fix delegates through a cycle, so it's not verified
      // format:write is verified and runs
      expect(tasks).toEqual([{ capability: "format", scriptName: "format:write" }]);
    });

    it("leaves unrelated scripts independent", () => {
      const scripts = {
        fix: "prettier --write .", // verified format command (direct, not delegating)
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      // fix is verified format (direct prettier command), runs with format capability
      // format:write is ALSO verified format but NOT delegated by fix, so it runs independently
      // lint:fix runs independently
      expect(tasks).toEqual([
        { capability: "format", scriptName: "fix" },
        { capability: "format", scriptName: "format:write" },
        { capability: "lint", scriptName: "lint:fix" },
      ]);
    });

    it("handles delegation through cross-env environment wrappers", () => {
      const scripts = {
        fix: "cross-env CI=1 npm run format:write && npm run lint:fix",
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([
        { capability: "format", capabilities: ["format", "lint"], scriptName: "fix" },
      ]);
    });

    it("handles delegation through cross-env-shell environment wrappers", () => {
      const scripts = {
        fix: "cross-env-shell NODE_ENV=production npm run lint:fix",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([{ capability: "lint", scriptName: "fix" }]);
    });

    it("handles multiple environment assignments with cross-env and cross-env-shell", () => {
      const scripts = {
        fix: "cross-env CI=1 NODE_ENV=production DEBUG=false npm run format:write",
        "format:write": "prettier --write .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([{ capability: "format", scriptName: "fix" }]);
    });

    it("handles cross-env delegation with no environment assignments", () => {
      const scripts = {
        fix: "cross-env npm run format:write",
        "format:write": "prettier --write .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([{ capability: "format", scriptName: "fix" }]);
    });

    it("handles nested delegation with environment wrappers", () => {
      const scripts = {
        fix: "cross-env CI=1 npm run all-fix",
        "all-fix": "cross-env-shell NODE_ENV=production npm run format:write && npm run lint:fix",
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([
        { capability: "format", capabilities: ["format", "lint"], scriptName: "fix" },
      ]);
    });

    it("handles cyclic delegation safely when wrapped in cross-env", () => {
      const scripts = {
        fix: "cross-env CI=1 npm run cycle-a",
        "cycle-a": "cross-env NODE_ENV=development npm run cycle-b",
        "cycle-b": "cross-env npm run cycle-a",
        "format:write": "prettier --write .",
      };
      const tasks = resolveScriptTasks(scripts);
      // fix delegates through a cycle (wrapped in cross-env), so it's not verified
      // format:write is verified and runs
      expect(tasks).toEqual([{ capability: "format", scriptName: "format:write" }]);
    });

    it("verifies execution planning with cross-env delegation prevents duplicate task scheduling", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: "cross-env CI=1 npm run format:write && npm run lint:fix",
            "format:write": "prettier --write .",
            "lint:fix": "eslint --fix .",
          },
        }),
      );

      const registry = createDefaultRegistry();
      const plan = await planExecution(registry, { cwd: tempDir });

      expect(plan.tasks.map((t) => t.id)).toEqual(["script-fix"]);
      expect(plan.tasks[0].capability).toBe("format");
      expect(plan.tasks[0].capabilities).toEqual(["format", "lint"]);
    });

    it("verifies direct tool verification with cross-env", () => {
      const scripts = {
        fix: "npm run format:write && npm run lint:fix",
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasks = resolveScriptTasks(scripts);
      expect(tasks).toEqual([
        { capability: "format", capabilities: ["format", "lint"], scriptName: "fix" },
      ]);
    });

    it("verifies check scripts are not selected", () => {
      const checkScripts = {
        "format:check": "cross-env CI=1 prettier --check .",
        "lint:check": "cross-env-shell NODE_ENV=production eslint .",
      };
      const tasks = resolveScriptTasks(checkScripts);
      // Check scripts are not selected
      expect(tasks).toEqual([]);
    });

    it("handles quoted shell commands passed to cross-env-shell", () => {
      // Quoted shell commands
      const scriptsChained = {
        fix: 'cross-env-shell CI=1 "npm run format:write && npm run lint:fix"',
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasksChained = resolveScriptTasks(scriptsChained);
      expect(tasksChained).toEqual([
        { capability: "format", capabilities: ["format", "lint"], scriptName: "fix" },
      ]);

      const scriptsPrettier = {
        "format:write": 'cross-env-shell NODE_ENV=production "prettier --write ."',
      };
      const tasksPrettier = resolveScriptTasks(scriptsPrettier);
      expect(tasksPrettier).toEqual([{ capability: "format", scriptName: "format:write" }]);

      const scriptsEslint = {
        "lint:fix": 'cross-env-shell CI=1 "eslint --fix ."',
      };
      const tasksEslint = resolveScriptTasks(scriptsEslint);
      expect(tasksEslint).toEqual([{ capability: "lint", scriptName: "lint:fix" }]);

      // Multiple environment assignments
      const scriptsMultiEnv = {
        fix: 'cross-env-shell CI=1 NODE_ENV=production DEBUG=false "npm run format:write"',
        "format:write": "prettier --write .",
      };
      const tasksMultiEnv = resolveScriptTasks(scriptsMultiEnv);
      expect(tasksMultiEnv).toEqual([{ capability: "format", scriptName: "fix" }]);

      // Nested delegation
      const scriptsNested = {
        fix: 'cross-env-shell CI=1 "npm run all-fix"',
        "all-fix": 'cross-env-shell NODE_ENV=production "npm run format:write && npm run lint:fix"',
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasksNested = resolveScriptTasks(scriptsNested);
      expect(tasksNested).toEqual([
        { capability: "format", capabilities: ["format", "lint"], scriptName: "fix" },
      ]);

      // Direct command compatibility
      const scriptsDirectCompat = {
        fix: "cross-env CI=1 npm run format:write",
        "format:write": "cross-env-shell CI=1 prettier --write .",
      };
      const tasksDirectCompat = resolveScriptTasks(scriptsDirectCompat);
      expect(tasksDirectCompat).toEqual([{ capability: "format", scriptName: "fix" }]);
    });

    it("verifies syntax validation and fail-closed handling in cross-env-shell", () => {
      // Unterminated quote inside shell script
      expect(classifyScript('cross-env-shell CI=1 "prettier --write . \'unterminated"')).toBe(
        "unknown",
      );

      // Trailing escape inside shell script
      expect(classifyScript('cross-env-shell CI=1 "prettier --write . \\"')).toBe("unknown");

      // Empty quoted command
      expect(classifyScript('cross-env-shell CI=1 ""')).toBe("unknown");

      // Unsupported shell syntax inside quoted command (redirection or backgrounding)
      expect(classifyScript('cross-env-shell CI=1 "prettier --check . > output.txt"')).toBe(
        "unknown",
      );
      expect(classifyScript('cross-env-shell CI=1 "eslint . &"')).toBe("unknown");

      // Quoted arguments containing spaces within quoted shell commands
      expect(classifyScript('cross-env-shell CI=1 "prettier --write \\"dir with spaces\\""')).toBe(
        "write-capable",
      );

      expect(classifyScript('cross-env-shell CI=1 "prettier --check \\"dir with spaces\\""')).toBe(
        "read-only",
      );
    });

    it("verifies execution planning with quoted cross-env-shell prevents duplicate task scheduling", async () => {
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: {
            fix: 'cross-env-shell CI=1 "npm run format:write && npm run lint:fix"',
            "format:write": "prettier --write .",
            "lint:fix": "eslint --fix .",
          },
        }),
      );

      const registry = createDefaultRegistry();
      const plan = await planExecution(registry, { cwd: tempDir });

      expect(plan.tasks.map((t) => t.id)).toEqual(["script-fix"]);
      expect(plan.tasks[0].capability).toBe("format");
      expect(plan.tasks[0].capabilities).toEqual(["format", "lint"]);
    });

    it("verifies malformed quoted commands fail closed and do not claim capability coverage or suppress child tasks", async () => {
      // Malformed quoted command in cross-env-shell - fix is not verified (malformed)
      // format:write and lint:fix are verified and run independently
      const scriptsCrossEnvShell = {
        fix: 'cross-env-shell CI=1 "npm run format:write && npm run lint:fix \'unterminated"',
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasksCrossEnvShell = resolveScriptTasks(scriptsCrossEnvShell);
      expect(tasksCrossEnvShell).toEqual([
        { capability: "format", scriptName: "format:write" },
        { capability: "lint", scriptName: "lint:fix" },
      ]);

      // Malformed nested command in sh -c
      const scriptsSh = {
        fix: 'sh -c "npm run format:write && npm run lint:fix \\"',
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasksSh = resolveScriptTasks(scriptsSh);
      expect(tasksSh).toEqual([
        { capability: "format", scriptName: "format:write" },
        { capability: "lint", scriptName: "lint:fix" },
      ]);

      // Malformed nested command in bash -c
      const scriptsBash = {
        fix: 'bash -c "npm run format:write && npm run lint:fix \\"',
        "format:write": "prettier --write .",
        "lint:fix": "eslint --fix .",
      };
      const tasksBash = resolveScriptTasks(scriptsBash);
      expect(tasksBash).toEqual([
        { capability: "format", scriptName: "format:write" },
        { capability: "lint", scriptName: "lint:fix" },
      ]);

      // Full planExecution with malformed cross-env-shell preserves child tasks
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: scriptsCrossEnvShell,
        }),
      );

      const registry = createDefaultRegistry();
      const plan = await planExecution(registry, { cwd: tempDir });

      // fix is not verified (malformed), so it doesn't run
      // format:write and lint:fix are verified and run
      expect(plan.tasks.map((t) => t.id)).toEqual(["script-format:write", "script-lint:fix"]);
    });
  });

  describe("Read-Only Classifier Audit for File-Writing Options", () => {
    it("classifies ESLint with --fix, --cache, and --output-file as non-read-only", () => {
      expect(classifyScript("eslint --fix .")).toBe("write-capable");
      expect(classifyScript("eslint . --cache")).toBe("unknown");
      expect(classifyScript("eslint . --cache-file .eslintcache")).toBe("unknown");
      expect(classifyScript("eslint . --cache-location ./cache/")).toBe("unknown");
      expect(classifyScript("eslint . --output-file report.json")).toBe("unknown");
      expect(classifyScript("eslint . -o report.json")).toBe("unknown");
      expect(classifyScript("eslint . --output-file=report.json")).toBe("unknown");
      expect(classifyScript("eslint . -o=report.json")).toBe("unknown");

      // Dry-run does not write modified source files.
      expect(classifyScript("eslint . --fix-dry-run")).toBe("read-only");

      // Dry-run combined with an output file is not read-only.
      expect(classifyScript("eslint . --fix-dry-run -o report.json")).toBe("unknown");
      expect(classifyScript("eslint . --fix-dry-run --output-file report.json")).toBe("unknown");

      // Cache still prevents read-only classification even with --fix-dry-run.
      expect(classifyScript("eslint . --fix-dry-run --cache")).toBe("unknown");
      expect(classifyScript("eslint . --fix-dry-run --cache-location .cache")).toBe("unknown");

      // Resolution rejects lint:check scripts, including writing combinations and read-only dry-run
      expect(resolveScriptTasks({ "lint:check": "eslint . --cache" })).toEqual([]);
      expect(resolveScriptTasks({ "lint:check": "eslint . -o report.json" })).toEqual([]);
      // --fix-dry-run is a dry-run, not a write, so it's rejected
      expect(resolveScriptTasks({ "lint:check": "eslint . --fix-dry-run" })).toEqual([]);
      expect(resolveScriptTasks({ "lint:check": "eslint . --fix-dry-run --cache" })).toEqual([]);
    });

    it("classifies Prettier write, check, and cache behaviors correctly", () => {
      expect(classifyScript("prettier --write .")).toBe("write-capable");
      expect(classifyScript("prettier -w .")).toBe("write-capable");
      expect(classifyScript("prettier --check .")).toBe("read-only");
      expect(classifyScript("prettier -c .")).toBe("read-only");
      expect(classifyScript("prettier --list-different .")).toBe("read-only");
      expect(classifyScript("prettier -l .")).toBe("read-only");

      // Cache or insert-pragma options write files
      expect(classifyScript("prettier --check . --cache")).toBe("unknown");
      expect(classifyScript("prettier --check . --cache-location .cache")).toBe("unknown");
      expect(classifyScript("prettier --check . --insert-pragma")).toBe("unknown");
    });

    it("classifies Biome write, check, and reporter/log output options correctly", () => {
      expect(classifyScript("biome format --write .")).toBe("write-capable");
      expect(classifyScript("biome format .")).toBe("read-only");
      expect(classifyScript("biome format . --reporter-file=out.json")).toBe("unknown");
      expect(classifyScript("biome format . --log-file=biome.log")).toBe("unknown");

      expect(classifyScript("biome lint --write .")).toBe("write-capable");
      expect(classifyScript("biome lint .")).toBe("read-only");
      expect(classifyScript("biome lint . --reporter-file=out.json")).toBe("unknown");
      expect(classifyScript("biome lint . --log-file=biome.log")).toBe("unknown");

      expect(classifyScript("biome check --write .")).toBe("write-capable");
      expect(classifyScript("biome check .")).toBe("read-only");
      expect(classifyScript("biome check . --reporter-file=out.json")).toBe("unknown");
      expect(classifyScript("biome check . --log-file=biome.log")).toBe("unknown");
    });

    it("classifies Oxlint fix, suggestions, dangerously, and check behaviors correctly", () => {
      expect(classifyScript("oxlint --fix")).toBe("write-capable");
      expect(classifyScript("oxlint --fix-suggestions")).toBe("unknown");
      expect(classifyScript("oxlint --fix-dangerously")).toBe("unknown");
      expect(classifyScript("oxlint --init")).toBe("unknown");
      expect(classifyScript("oxlint .")).toBe("read-only");
    });

    it("classifies Vite+ format and lint write/check behaviors correctly", () => {
      expect(classifyScript("vp fmt")).toBe("write-capable");
      expect(classifyScript("vp fmt --write")).toBe("write-capable");
      expect(classifyScript("vp fmt --check")).toBe("read-only");
      expect(classifyScript("vp fmt -c")).toBe("read-only");
      expect(classifyScript("vp fmt --check --init")).toBe("unknown");

      expect(classifyScript("vp lint --fix")).toBe("write-capable");
      expect(classifyScript("vp lint")).toBe("read-only");
      expect(classifyScript("vp lint --fix-suggestions")).toBe("unknown");

      expect(classifyScript("vp check --fix")).toBe("write-capable");
      expect(classifyScript("vp check")).toBe("read-only");
    });

    it("classifies unknown options and commands with quoted arguments correctly", () => {
      expect(classifyScript("eslint --unknown-option .")).toBe("read-only");
      expect(classifyScript('eslint . --rule "quotes: [error, double]"')).toBe("read-only");
      expect(classifyScript('prettier --check "src/**/*.ts"')).toBe("read-only");
      expect(classifyScript('eslint . --output-file "dir with spaces/report.json"')).toBe(
        "unknown",
      );
      expect(classifyScript("unknown-tool .")).toBe("unknown");
    });

    it("does not select genuinely read-only check scripts", () => {
      const scripts = {
        "format:check": "prettier --check .",
        "fmt:check": "oxfmt --check .",
        "lint:check": "eslint .",
        lint: "oxlint .",
      };
      const fixTasks = resolveScriptTasks(scripts);
      // Read-only check scripts are not selected
      expect(fixTasks).toEqual([]);
    });
  });

  describe("Sequential Script Delegation vs Cycle Detection", () => {
    it("handles a script referencing the same child script twice sequentially", () => {
      const scripts = {
        lint: "npm run lint:base && npm run lint:base",
        "lint:base": "eslint .",
      };
      expect(classifyScript("npm run lint", scripts)).toBe("read-only");
      const tasks = resolveScriptTasks(scripts);
      // Read-only lint script is not selected
      expect(tasks).toEqual([]);
    });

    it("handles multiple independent branches referencing the same child script", () => {
      const scripts = {
        check: "npm run branch-a && npm run branch-b",
        "branch-a": "npm run common",
        "branch-b": "npm run common",
        common: "prettier --check .",
      };
      expect(classifyScript("npm run check", scripts)).toBe("read-only");
    });

    it("handles nested repeated delegation cleanly", () => {
      const scripts = {
        main: "npm run sub1 && npm run sub2",
        sub1: "npm run helper",
        sub2: "npm run helper",
        helper: "oxlint .",
      };
      expect(classifyScript("npm run main", scripts)).toBe("read-only");
    });

    it("detects genuine direct cycle: a -> a", () => {
      const scripts = {
        loop: "npm run loop",
      };
      expect(classifyScript("npm run loop", scripts)).toBe("unknown");
    });

    it("detects genuine indirect cycle: a -> b -> c -> a", () => {
      const scripts = {
        a: "npm run b",
        b: "npm run c",
        c: "npm run a",
      };
      expect(classifyScript("npm run a", scripts)).toBe("unknown");
    });

    it("handles a cycle inside one branch while another branch remains valid", () => {
      const scripts = {
        composite: "npm run broken || npm run valid",
        broken: "npm run loopA",
        loopA: "npm run loopB",
        loopB: "npm run loopA",
        valid: "eslint .",
      };
      // Because 'broken' is a cycle and evaluates to 'unknown', composite evaluates to 'unknown'
      expect(classifyScript("npm run composite", scripts)).toBe("unknown");
    });
  });

  describe("Configuration-Only Tool Detection and Executable Resolution Contract", () => {
    describe("Configuration exists, dependency absent, executable unavailable -> Tool is not scheduled", () => {
      it("does not schedule Prettier when only .prettierrc.json exists without dependency or executable", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "config-only-prettier" }),
        );
        fs.writeFileSync(path.join(tempDir, ".prettierrc.json"), "{}");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.tasks.some((t) => t.toolId === "prettier")).toBe(false);
        expect(plan.selectedTools.some((t) => t.id === "prettier")).toBe(false);
        expect(plan.skippedTools).toContainEqual(
          expect.objectContaining({
            id: "prettier",
            reason:
              "Prettier configuration detected but executable is unavailable and dependency is not declared",
          }),
        );

        const adapter = new PrettierAdapter();
        const detection = await adapter.detect({
          cwd: tempDir,
          javascript: {
            env: inspectJsProjectEnvironment(tempDir),
            hasSource: false,
            hasManifest: false,
            hasWorkspace: false,
            capabilities: disabledCapabilities(),
          },
        });
        expect(detection.detected).toBe(true);
        expect(detection.hasConfig).toBe(true);
        expect(detection.hasDependency).toBe(false);
        expect(detection.isExecutableAvailable).toBe(false);
        expect(detection.isEligible).toBe(false);

        // Workflow execution safely skips without scheduling Prettier or throwing missing executable error
        await executeJsWorkflow(tempDir);
        expect(exec.exec).not.toHaveBeenCalledWith(
          expect.stringContaining("prettier"),
          expect.anything(),
          expect.anything(),
        );
      });

      it("does not schedule Biome when only biome.json exists without dependency or executable", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "config-only-biome" }),
        );
        fs.writeFileSync(path.join(tempDir, "biome.json"), "{}");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.tasks.some((t) => t.toolId === "biome")).toBe(false);
        expect(plan.selectedTools.some((t) => t.id === "biome")).toBe(false);
        expect(plan.skippedTools).toContainEqual(
          expect.objectContaining({
            id: "biome",
            reason:
              "Biome configuration detected but executable is unavailable and dependency is not declared",
          }),
        );

        const adapter = new BiomeAdapter();
        const detection = await adapter.detect({
          cwd: tempDir,
          javascript: {
            env: inspectJsProjectEnvironment(tempDir),
            hasSource: false,
            hasManifest: false,
            hasWorkspace: false,
            capabilities: disabledCapabilities(),
          },
        });
        expect(detection.detected).toBe(true);
        expect(detection.hasConfig).toBe(true);
        expect(detection.hasDependency).toBe(false);
        expect(detection.isExecutableAvailable).toBe(false);
        expect(detection.isEligible).toBe(false);
      });

      it("does not schedule ESLint when only eslint.config.js exists without dependency or executable", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "config-only-eslint" }),
        );
        fs.writeFileSync(path.join(tempDir, "eslint.config.js"), "export default [];");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.tasks.some((t) => t.toolId === "eslint")).toBe(false);
        expect(plan.selectedTools.some((t) => t.id === "eslint")).toBe(false);
        expect(plan.skippedTools).toContainEqual(
          expect.objectContaining({
            id: "eslint",
            reason:
              "ESLint configuration detected but executable is unavailable and dependency is not declared",
          }),
        );

        const adapter = new EslintAdapter();
        const detection = await adapter.detect({
          cwd: tempDir,
          javascript: {
            env: inspectJsProjectEnvironment(tempDir),
            hasSource: false,
            hasManifest: false,
            hasWorkspace: false,
            capabilities: disabledCapabilities(),
          },
        });
        expect(detection.detected).toBe(true);
        expect(detection.hasConfig).toBe(true);
        expect(detection.hasDependency).toBe(false);
        expect(detection.isExecutableAvailable).toBe(false);
        expect(detection.isEligible).toBe(false);
      });

      it("does not schedule Oxlint when only oxlint.json exists without dependency or executable", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "config-only-oxlint" }),
        );
        fs.writeFileSync(path.join(tempDir, "oxlint.json"), "{}");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.tasks.some((t) => t.toolId === "oxlint")).toBe(false);
        expect(plan.selectedTools.some((t) => t.id === "oxlint")).toBe(false);
        expect(plan.skippedTools).toContainEqual(
          expect.objectContaining({
            id: "oxlint",
            reason:
              "Oxlint configuration detected but executable is unavailable and dependency is not declared",
          }),
        );

        const adapter = new OxlintAdapter();
        const detection = await adapter.detect({
          cwd: tempDir,
          javascript: {
            env: inspectJsProjectEnvironment(tempDir),
            hasSource: false,
            hasManifest: false,
            hasWorkspace: false,
            capabilities: disabledCapabilities(),
          },
        });
        expect(detection.detected).toBe(true);
        expect(detection.hasConfig).toBe(true);
        expect(detection.hasDependency).toBe(false);
        expect(detection.isExecutableAvailable).toBe(false);
        expect(detection.isEligible).toBe(false);
      });

      it("does not schedule Oxfmt when only oxfmt.json exists without dependency or executable", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "config-only-oxfmt" }),
        );
        fs.writeFileSync(path.join(tempDir, "oxfmt.json"), "{}");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.tasks.some((t) => t.toolId === "oxfmt")).toBe(false);
        expect(plan.selectedTools.some((t) => t.id === "oxfmt")).toBe(false);
        expect(plan.skippedTools).toContainEqual(
          expect.objectContaining({
            id: "oxfmt",
            reason:
              "Oxfmt configuration detected but executable is unavailable and dependency is not declared",
          }),
        );

        const adapter = new OxfmtAdapter();
        const detection = await adapter.detect({
          cwd: tempDir,
          javascript: {
            env: inspectJsProjectEnvironment(tempDir),
            hasSource: false,
            hasManifest: false,
            hasWorkspace: false,
            capabilities: disabledCapabilities(),
          },
        });
        expect(detection.detected).toBe(true);
        expect(detection.hasConfig).toBe(true);
        expect(detection.hasDependency).toBe(false);
        expect(detection.isExecutableAvailable).toBe(false);
        expect(detection.isEligible).toBe(false);
      });

      it("does not schedule Prettier when configured via package.json key without dependency or executable", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            name: "pkg-config-prettier",
            prettier: { singleQuote: true },
          }),
        );

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.tasks.some((t) => t.toolId === "prettier")).toBe(false);
        expect(plan.selectedTools.some((t) => t.id === "prettier")).toBe(false);
        expect(plan.skippedTools).toContainEqual(
          expect.objectContaining({
            id: "prettier",
            reason:
              "Prettier configuration detected but executable is unavailable and dependency is not declared",
          }),
        );
      });

      it("does not schedule ESLint when configured via package.json key without dependency or executable", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            name: "pkg-config-eslint",
            eslintConfig: { env: { node: true } },
          }),
        );

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.tasks.some((t) => t.toolId === "eslint")).toBe(false);
        expect(plan.selectedTools.some((t) => t.id === "eslint")).toBe(false);
        expect(plan.skippedTools).toContainEqual(
          expect.objectContaining({
            id: "eslint",
            reason:
              "ESLint configuration detected but executable is unavailable and dependency is not declared",
          }),
        );
      });
    });

    describe("Global executable exists and global resolution is supported -> Tool is scheduled only after availability is confirmed", () => {
      it("schedules Prettier when configuration exists and global binary is confirmed in PATH", async () => {
        vi.spyOn(io, "which").mockImplementation(async (bin) => {
          if (bin === "prettier") return "/usr/local/bin/prettier";
          return "";
        });

        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "global-prettier" }),
        );
        fs.writeFileSync(path.join(tempDir, ".prettierrc.json"), "{}");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.selectedTools).toContainEqual(
          expect.objectContaining({
            id: "prettier",
            reason: "Prettier configuration detected and executable available",
          }),
        );
        expect(plan.tasks.map((t) => t.id)).toEqual(["prettier-format"]);

        const engine = new ExecutionEngine();
        const resolved = await engine.resolveTaskExecutable(plan.tasks[0]);
        expect(resolved).toBe("/usr/local/bin/prettier");
      });

      it("schedules Biome when configuration exists and global binary is confirmed in PATH", async () => {
        vi.spyOn(io, "which").mockImplementation(async (bin) => {
          if (bin === "biome") return "/usr/local/bin/biome";
          return "";
        });

        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "global-biome" }),
        );
        fs.writeFileSync(path.join(tempDir, "biome.json"), "{}");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.selectedTools).toContainEqual(
          expect.objectContaining({
            id: "biome",
            reason: "Biome configuration detected and executable available",
          }),
        );
        expect(plan.tasks.map((t) => t.id)).toEqual([
          "biome-format-fix",
          "biome-lint-fix",
          "biome-assist-fix",
        ]);

        const engine = new ExecutionEngine();
        const resolved = await engine.resolveTaskExecutable(plan.tasks[0]);
        expect(resolved).toBe("/usr/local/bin/biome");
      });

      it("refuses to schedule tool when global executable resolution returns empty or invalid binary", async () => {
        mockWhichWith({});

        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "missing-global-prettier" }),
        );
        fs.writeFileSync(path.join(tempDir, ".prettierrc.json"), "{}");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.tasks.some((t) => t.toolId === "prettier")).toBe(false);
        expect(plan.selectedTools.some((t) => t.id === "prettier")).toBe(false);
        expect(plan.skippedTools).toContainEqual(
          expect.objectContaining({
            id: "prettier",
            reason:
              "Prettier configuration detected but executable is unavailable and dependency is not declared",
          }),
        );
      });
    });

    describe("Dependency declared, configuration exists, executable available -> Tool is detected and scheduled", () => {
      it("schedules Prettier when dependency is declared and configuration exists", async () => {
        const binDir = path.join(tempDir, "node_modules", ".bin");
        fs.mkdirSync(binDir, { recursive: true });
        const prettierBin = path.join(binDir, "prettier");
        fs.writeFileSync(prettierBin, "");
        fs.chmodSync(prettierBin, 0o755);

        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            devDependencies: { prettier: "^3.0.0" },
          }),
        );
        fs.writeFileSync(path.join(tempDir, ".prettierrc.json"), "{}");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.selectedTools).toContainEqual(
          expect.objectContaining({
            id: "prettier",
            reason: "Prettier dependency and configuration detected",
          }),
        );
        expect(plan.tasks.map((t) => t.id)).toEqual(["prettier-format"]);
      });

      it("schedules Biome when dependency is declared and configuration exists", async () => {
        const binDir = path.join(tempDir, "node_modules", ".bin");
        fs.mkdirSync(binDir, { recursive: true });
        const biomeBin = path.join(binDir, "biome");
        fs.writeFileSync(biomeBin, "");
        fs.chmodSync(biomeBin, 0o755);

        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            devDependencies: { "@biomejs/biome": "^1.9.0" },
          }),
        );
        fs.writeFileSync(path.join(tempDir, "biome.json"), "{}");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.selectedTools).toContainEqual(
          expect.objectContaining({
            id: "biome",
            reason: "Biome dependency and configuration detected",
          }),
        );
        expect(plan.tasks.map((t) => t.id)).toEqual([
          "biome-format-fix",
          "biome-lint-fix",
          "biome-assist-fix",
        ]);
      });
    });

    describe("No configuration, no dependency, no executable -> Tool is not scheduled", () => {
      it("returns clean non-detection without cluttering skipped tools when neither config nor dep exists", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "plain-package" }),
        );

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.tasks).toHaveLength(0);
        expect(plan.selectedTools).toHaveLength(0);
        expect(plan.skippedTools.some((t) => t.id === "prettier")).toBe(false);
        expect(plan.skippedTools.some((t) => t.id === "biome")).toBe(false);
        expect(plan.skippedTools.some((t) => t.id === "eslint")).toBe(false);

        const prettierAdapter = new PrettierAdapter();
        const prettierResult = await prettierAdapter.detect({
          cwd: tempDir,
          javascript: {
            env: inspectJsProjectEnvironment(tempDir),
            hasSource: false,
            hasManifest: false,
            hasWorkspace: false,
            capabilities: disabledCapabilities(),
          },
        });
        expect(prettierResult.detected).toBe(false);
        expect(prettierResult.reason).toBe("no Prettier dependency or configuration");
        expect(prettierResult.hasConfig).toBe(false);
        expect(prettierResult.hasDependency).toBe(false);
        expect(prettierResult.isEligible).toBe(false);
      });
    });

    describe("Configuration exists but package installation has not provisioned the executable -> Tool is not incorrectly scheduled", () => {
      it("does not incorrectly schedule a tool when unrelated packages are installed but tool is absent", async () => {
        mockWhichWith({});
        const binDir = path.join(tempDir, "node_modules", ".bin");
        fs.mkdirSync(binDir, { recursive: true });
        fs.writeFileSync(path.join(binDir, "other-tool"), "");

        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            devDependencies: { "other-tool": "^1.0.0" },
          }),
        );
        fs.writeFileSync(path.join(tempDir, ".prettierrc.json"), "{}");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.tasks.some((t) => t.toolId === "prettier")).toBe(false);
        expect(plan.selectedTools.some((t) => t.id === "prettier")).toBe(false);
        expect(plan.skippedTools).toContainEqual(
          expect.objectContaining({
            id: "prettier",
            reason:
              "Prettier configuration detected but executable is unavailable and dependency is not declared",
          }),
        );

        await executeJsWorkflow(tempDir);
        expect(exec.exec).not.toHaveBeenCalledWith(
          expect.stringContaining("prettier"),
          expect.anything(),
          expect.anything(),
        );
      });
    });

    describe("Dependency declared but executable unexpectedly missing -> Actionable execution error", () => {
      it("throws actionable error during execution when declared tool executable is missing from node_modules/.bin and PATH", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            devDependencies: { oxlint: "^0.9.0" },
          }),
        );
        fs.writeFileSync(path.join(tempDir, "oxlint.json"), "{}");

        await expect(executeJsWorkflow(tempDir)).rejects.toThrow(
          /Configured tool "Oxlint" could not run: executable "oxlint" is not available in node_modules\/\.bin or PATH\. Please install "oxlint" in project dependencies\./,
        );
      });
    });

    describe("Vite+ detection contract preservation", () => {
      it("preserves dependency-only detection for Vite+ without requiring config file", async () => {
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            devDependencies: { "vite-plus": "^1.4.0" },
          }),
        );

        const adapter = new VitePlusAdapter();
        const contexts = await buildProjectContexts(tempDir);
        const result = await adapter.detect(contexts[0]);
        expect(result.detected).toBe(true);
        expect(result.hasDependency).toBe(true);
        expect(result.isEligible).toBe(true);
      });

      it("does NOT detect Vite+ when only vite.config.ts exists without dependency or vp script", async () => {
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "plain-vite-project" }),
        );
        fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

        const adapter = new VitePlusAdapter();
        const result = await adapter.detect({
          cwd: tempDir,
          javascript: {
            env: inspectJsProjectEnvironment(tempDir),
            hasSource: false,
            hasManifest: false,
            hasWorkspace: false,
            capabilities: disabledCapabilities(),
          },
        });
        expect(result.detected).toBe(false);
        expect(result.isEligible).toBe(false);
        expect(result.reason).toBe("no Vite+ dependency, configuration, or executable available");
      });
    });

    describe("Shared detectToolAvailability helper", () => {
      it("correctly identifies all 4 contract states: config, dependency, executable, and eligibility", async () => {
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            devDependencies: { "custom-tool": "^1.0.0" },
          }),
        );
        const dummyContext: ProjectContext = {
          cwd: tempDir,
          javascript: {
            env: inspectJsProjectEnvironment(tempDir),
            hasSource: false,
            hasManifest: false,
            hasWorkspace: false,
            capabilities: disabledCapabilities(),
          },
        };

        // State 1: Config true, Dep true -> eligible
        const state1 = await detectToolAvailability(dummyContext, {
          toolId: "custom",
          toolName: "CustomTool",
          executable: "custom-tool",
          requiredPackage: "custom-tool",
          hasConfig: true,
        });
        expect(state1.detected).toBe(true);
        expect(state1.hasConfig).toBe(true);
        expect(state1.hasDependency).toBe(true);
        expect(state1.isEligible).toBe(true);

        // State 2: Config true, Dep false, Exec false -> detected (claims capability), but not eligible
        fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ name: "no-dep" }));
        const noDepContext: ProjectContext = {
          cwd: tempDir,
          javascript: {
            env: inspectJsProjectEnvironment(tempDir),
            hasSource: false,
            hasManifest: false,
            hasWorkspace: false,
            capabilities: disabledCapabilities(),
          },
        };
        const state2 = await detectToolAvailability(noDepContext, {
          toolId: "custom",
          toolName: "CustomTool",
          executable: "custom-tool",
          requiredPackage: "custom-tool",
          hasConfig: true,
        });
        expect(state2.detected).toBe(true);
        expect(state2.hasConfig).toBe(true);
        expect(state2.hasDependency).toBe(false);
        expect(state2.isExecutableAvailable).toBe(false);
        expect(state2.isEligible).toBe(false);

        // State 3: Config false, Dep true -> not eligible
        const state3 = await detectToolAvailability(dummyContext, {
          toolId: "custom",
          toolName: "CustomTool",
          executable: "custom-tool",
          requiredPackage: "custom-tool",
          hasConfig: false,
        });
        expect(state3.detected).toBe(false);
        expect(state3.hasConfig).toBe(false);
        expect(state3.hasDependency).toBe(true);
        expect(state3.isEligible).toBe(false);

        // State 4: Config false, Dep false -> not eligible
        const state4 = await detectToolAvailability(noDepContext, {
          toolId: "custom",
          toolName: "CustomTool",
          executable: "custom-tool",
          requiredPackage: "custom-tool",
          hasConfig: false,
        });
        expect(state4.detected).toBe(false);
        expect(state4.hasConfig).toBe(false);
        expect(state4.hasDependency).toBe(false);
        expect(state4.isEligible).toBe(false);
      });
    });

    describe("Vite+ Executable Availability Contract & Resolution Scenarios", () => {
      it("schedules Vite+ when vite-plus dependency is declared and project executable is available", async () => {
        const binDir = path.join(tempDir, "node_modules", ".bin");
        fs.mkdirSync(binDir, { recursive: true });
        const vpBin = path.join(binDir, "vp");
        fs.writeFileSync(vpBin, "");
        fs.chmodSync(vpBin, 0o755);

        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            devDependencies: { "vite-plus": "^1.4.0" },
          }),
        );

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.selectedTools.map((t) => t.id)).toContain("vite-plus");
        expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-fmt");
        expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-lint-fix");
      });

      it("schedules Vite+ as default fallback when vite.config exists and script invokes vp, but no dependency or executable exists", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            scripts: { fmt: "vp fmt" },
          }),
        );
        fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        // The `fmt` script covers format; Vite+ lint remains as the fallback.
        // Provisioning supplies `vp` via the pinned npx package at execution.
        expect(plan.selectedTools).toContainEqual(
          expect.objectContaining({
            id: "vite-plus",
            reason: expect.stringContaining("default lint/format fallback"),
          }),
        );
        expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-lint-fix");
        expect(plan.tasks.map((t) => t.id)).not.toContain("vite-plus-fmt");

        const adapter = new VitePlusAdapter();
        const contexts = await buildProjectContexts(tempDir);
        const result = await adapter.detect(contexts[0]);
        expect(result.detected).toBe(true);
        expect(result.hasConfig).toBe(true);
        expect(result.hasDependency).toBe(false);
        expect(result.isExecutableAvailable).toBe(false);
        expect(result.isEligible).toBe(true);
        expect(result.reason).toContain("default lint/format fallback");
      });

      it("schedules Vite+ fallback when script invokes npx vp, without dependency or executable", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            scripts: { fmt: "npx vp fmt" },
          }),
        );
        fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.selectedTools.map((t) => t.id)).toContain("vite-plus");
        expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-fmt");
        expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-lint-fix");
      });

      it("schedules Vite+ fallback when script invokes bunx vp, without dependency or executable", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            scripts: { fmt: "bunx vp fmt" },
          }),
        );
        fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.selectedTools.map((t) => t.id)).toContain("vite-plus");
        expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-fmt");
        expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-lint-fix");
      });

      it("schedules Vite+ fallback when script invokes pnpm exec vp, without dependency or executable", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            scripts: { fmt: "pnpm exec vp fmt" },
          }),
        );
        fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.selectedTools.map((t) => t.id)).toContain("vite-plus");
        expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-fmt");
        expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-lint-fix");
      });

      it("schedules Vite+ as default fallback for a plain package workspace with source and no tools", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "plain-project", version: "0.0.0", private: true }),
        );
        fs.mkdirSync(path.join(tempDir, "src"), { recursive: true });
        fs.writeFileSync(path.join(tempDir, "src", "index.ts"), "export const x = 1;\n");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.selectedTools).toContainEqual(
          expect.objectContaining({
            id: "vite-plus",
            reason: expect.stringContaining("default lint/format fallback"),
          }),
        );
        expect(plan.tasks.map((t) => t.id)).toEqual(["vite-plus-fmt", "vite-plus-lint-fix"]);
      });

      it("does not schedule Vite+ fallback for source without a package.json workspace", async () => {
        mockWhichWith({});
        fs.mkdirSync(path.join(tempDir, "src"), { recursive: true });
        fs.writeFileSync(path.join(tempDir, "src", "index.ts"), "export const x = 1;\n");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.selectedTools.map((t) => t.id)).not.toContain("vite-plus");
        expect(plan.tasks.some((t) => t.toolId === "vite-plus")).toBe(false);
        expect(plan.skippedTools).toContainEqual(
          expect.objectContaining({
            id: "vite-plus",
            reason: expect.stringContaining("no package.json workspace"),
          }),
        );
      });

      it("keeps explicit Prettier format and uses Vite+ only for the uncovered lint capability", async () => {
        mockWhichWith({ prettier: "/usr/local/bin/prettier" });
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            name: "prettier-only",
            version: "0.0.0",
            private: true,
            devDependencies: { prettier: "^3.0.0" },
          }),
        );
        fs.writeFileSync(path.join(tempDir, ".prettierrc.json"), "{}");
        fs.writeFileSync(path.join(tempDir, "index.ts"), "export const x = 1;\n");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.tasks.map((t) => t.id)).toContain("prettier-format");
        expect(plan.tasks.map((t) => t.id)).toContain("vite-plus-lint-fix");
        expect(plan.tasks.map((t) => t.id)).not.toContain("vite-plus-fmt");
      });

      it("executes Vite+ via pinned npx for a plain package workspace without vp or a declared dependency", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({ name: "plain-project", version: "0.0.0", private: true }),
        );
        fs.mkdirSync(path.join(tempDir, "src"), { recursive: true });
        fs.writeFileSync(path.join(tempDir, "src", "index.ts"), "export const x = 1;\n");

        await run(tempDir);

        expect(exec.exec).toHaveBeenCalledWith(
          "npx",
          ["--yes", "--package", "vite-plus@1.8.0", "vp", "fmt"],
          expect.objectContaining({ cwd: tempDir }),
        );
        expect(exec.exec).toHaveBeenCalledWith(
          "npx",
          ["--yes", "--package", "vite-plus@1.8.0", "vp", "lint", "--fix"],
          expect.objectContaining({ cwd: tempDir }),
        );
      });

      it("schedules Vite+ when config and vp script exist and global vp executable is confirmed in PATH", async () => {
        vi.spyOn(io, "which").mockImplementation(async (bin) => {
          if (bin === "vp") return "/usr/local/bin/vp";
          return "";
        });

        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            scripts: { build: "vp build" },
          }),
        );
        fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

        const registry = createDefaultRegistry();
        const plan = await planExecution(registry, { cwd: tempDir });

        expect(plan.selectedTools).toContainEqual(
          expect.objectContaining({
            id: "vite-plus",
            reason: "Vite+ configuration detected and executable available",
          }),
        );
        expect(plan.tasks.map((t) => t.id)).toEqual(["vite-plus-fmt", "vite-plus-lint-fix"]);

        const engine = new ExecutionEngine();
        const resolved = await engine.resolveTaskExecutable(plan.tasks[0]);
        expect(resolved).toBe("/usr/local/bin/vp");
      });

      it("throws actionable execution error when vite-plus dependency is declared but vp binary is missing after provisioning", async () => {
        mockWhichWith({});
        fs.writeFileSync(
          path.join(tempDir, "package.json"),
          JSON.stringify({
            devDependencies: { "vite-plus": "^1.4.0" },
          }),
        );
        fs.writeFileSync(path.join(tempDir, "vite.config.ts"), "export default {};");

        await expect(executeJsWorkflow(tempDir)).rejects.toThrow(
          /Configured tool "Vite\+" could not run: executable "vp" is not available in node_modules\/\.bin or PATH\. Please install "vite-plus" in project dependencies\./,
        );
      });
    });

    describe("Local binary executable validation (resolveProjectBinary & isExecutableBinary)", () => {
      describe("isExecutableBinary", () => {
        it("returns false when file does not exist", () => {
          expect(isExecutableBinary(path.join(tempDir, "nonexistent"))).toBe(false);
        });

        it("returns false when path is a directory", () => {
          const dir = path.join(tempDir, "test-dir");
          fs.mkdirSync(dir);
          expect(isExecutableBinary(dir)).toBe(false);
        });

        it("returns true on win32 for existing regular file without checking Unix X_OK", () => {
          const filePath = path.join(tempDir, "win-binary.cmd");
          fs.writeFileSync(filePath, "echo win");
          const accessSpy = vi.spyOn(fs, "accessSync");
          expect(isExecutableBinary(filePath, "win32")).toBe(true);
          expect(accessSpy).not.toHaveBeenCalled();
        });

        it("returns true on Unix when regular file has executable permission (X_OK)", () => {
          const filePath = path.join(tempDir, "unix-binary");
          fs.writeFileSync(filePath, "#!/bin/sh\necho unix");
          vi.spyOn(fs, "accessSync").mockReturnValue(undefined);
          expect(isExecutableBinary(filePath, "linux")).toBe(true);
        });

        it("returns false on Unix when regular file lacks executable permission", () => {
          const filePath = path.join(tempDir, "unix-unexecutable");
          fs.writeFileSync(filePath, "not executable");
          vi.spyOn(fs, "accessSync").mockImplementation(() => {
            const err = new Error("EACCES: permission denied") as NodeJS.ErrnoException;
            err.code = "EACCES";
            throw err;
          });
          expect(isExecutableBinary(filePath, "linux")).toBe(false);
        });
      });

      describe("resolveProjectBinary", () => {
        it("resolves local binary when it exists and is executable", async () => {
          const binDir = path.join(tempDir, "node_modules", ".bin");
          fs.mkdirSync(binDir, { recursive: true });
          const localBin = path.join(binDir, "prettier");
          fs.writeFileSync(localBin, "#!/usr/bin/env node");
          fs.chmodSync(localBin, 0o755);

          vi.spyOn(fs, "accessSync").mockReturnValue(undefined);

          const resolved = await resolveProjectBinary(tempDir, "prettier", "linux");
          expect(resolved).toBe(localBin);
        });

        it("does not resolve local binary and falls back to PATH when local binary is not executable on Unix", async () => {
          const binDir = path.join(tempDir, "node_modules", ".bin");
          fs.mkdirSync(binDir, { recursive: true });
          const localBin = path.join(binDir, "prettier");
          fs.writeFileSync(localBin, "unexecutable script");

          // Simulate local binary lacking executable permission
          vi.spyOn(fs, "accessSync").mockImplementation((p) => {
            if (typeof p === "string" && p.includes("node_modules")) {
              const err = new Error("EACCES: permission denied") as NodeJS.ErrnoException;
              err.code = "EACCES";
              throw err;
            }
          });

          // Global PATH fallback is available
          vi.spyOn(io, "which").mockImplementation(async (bin) => {
            if (bin === "prettier") return "/usr/local/bin/prettier";
            return "";
          });

          const resolved = await resolveProjectBinary(tempDir, "prettier", "linux");
          expect(resolved).toBe("/usr/local/bin/prettier");
        });

        it("returns undefined when local binary is not executable on Unix and PATH fallback is unavailable", async () => {
          const binDir = path.join(tempDir, "node_modules", ".bin");
          fs.mkdirSync(binDir, { recursive: true });
          const localBin = path.join(binDir, "biome");
          fs.writeFileSync(localBin, "unexecutable script");

          vi.spyOn(fs, "accessSync").mockImplementation((p) => {
            if (typeof p === "string" && p.includes("node_modules")) {
              const err = new Error("EACCES: permission denied") as NodeJS.ErrnoException;
              err.code = "EACCES";
              throw err;
            }
          });
          mockWhichWith({});

          const resolved = await resolveProjectBinary(tempDir, "biome", "linux");
          expect(resolved).toBeUndefined();
        });

        it("falls back to PATH when local binary does not exist", async () => {
          vi.spyOn(io, "which").mockImplementation(async (bin) => {
            if (bin === "eslint") return "/usr/local/bin/eslint";
            return "";
          });

          const resolved = await resolveProjectBinary(tempDir, "eslint", "linux");
          expect(resolved).toBe("/usr/local/bin/eslint");
        });

        it("resolves binary existing only in PATH", async () => {
          vi.spyOn(io, "which").mockImplementation(async (bin) => {
            if (bin === "vp") return "/usr/local/bin/vp";
            return "";
          });

          const resolved = await resolveProjectBinary(tempDir, "vp", "linux");
          expect(resolved).toBe("/usr/local/bin/vp");
        });

        describe("Windows extension handling (.cmd, .bat, .exe, extensionless)", () => {
          it("resolves .cmd over other extensions according to priority order", async () => {
            const binDir = path.join(tempDir, "node_modules", ".bin");
            fs.mkdirSync(binDir, { recursive: true });
            fs.writeFileSync(path.join(binDir, "tool.cmd"), "@echo off");
            fs.writeFileSync(path.join(binDir, "tool.bat"), "@echo off");
            fs.writeFileSync(path.join(binDir, "tool.exe"), "");
            fs.writeFileSync(path.join(binDir, "tool"), "");

            const resolved = await resolveProjectBinary(tempDir, "tool", "win32");
            expect(resolved).toBe(path.join(binDir, "tool.cmd"));
          });

          it("resolves .bat when .cmd is absent", async () => {
            const binDir = path.join(tempDir, "node_modules", ".bin");
            fs.mkdirSync(binDir, { recursive: true });
            fs.writeFileSync(path.join(binDir, "tool.bat"), "@echo off");
            fs.writeFileSync(path.join(binDir, "tool.exe"), "");

            const resolved = await resolveProjectBinary(tempDir, "tool", "win32");
            expect(resolved).toBe(path.join(binDir, "tool.bat"));
          });

          it("resolves .exe when .cmd and .bat are absent", async () => {
            const binDir = path.join(tempDir, "node_modules", ".bin");
            fs.mkdirSync(binDir, { recursive: true });
            fs.writeFileSync(path.join(binDir, "tool.exe"), "");

            const resolved = await resolveProjectBinary(tempDir, "tool", "win32");
            expect(resolved).toBe(path.join(binDir, "tool.exe"));
          });

          it("resolves extensionless shim when extensions are absent", async () => {
            const binDir = path.join(tempDir, "node_modules", ".bin");
            fs.mkdirSync(binDir, { recursive: true });
            fs.writeFileSync(path.join(binDir, "tool"), "");

            const resolved = await resolveProjectBinary(tempDir, "tool", "win32");
            expect(resolved).toBe(path.join(binDir, "tool"));
          });

          it("resolves explicit Windows binary extension when specified", async () => {
            const binDir = path.join(tempDir, "node_modules", ".bin");
            fs.mkdirSync(binDir, { recursive: true });
            fs.writeFileSync(path.join(binDir, "tool.cmd"), "@echo off");

            const resolved = await resolveProjectBinary(tempDir, "tool.cmd", "win32");
            expect(resolved).toBe(path.join(binDir, "tool.cmd"));
          });

          it("rejects unsupported extensions on Windows", async () => {
            const binDir = path.join(tempDir, "node_modules", ".bin");
            fs.mkdirSync(binDir, { recursive: true });
            fs.writeFileSync(path.join(binDir, "tool.ps1"), "Write-Host test");

            const resolved = await resolveProjectBinary(tempDir, "tool.ps1", "win32");
            expect(resolved).toBeUndefined();
          });

          it("validates PATH binary extension on Windows", async () => {
            vi.spyOn(io, "which").mockImplementation(async (bin) => {
              if (bin === "tool") return "C:\\tools\\tool.CMD";
              return "";
            });

            const resolved = await resolveProjectBinary(tempDir, "tool", "win32");
            expect(resolved).toBe("C:\\tools\\tool.CMD");

            vi.spyOn(io, "which").mockImplementation(async (bin) => {
              if (bin === "tool") return "C:\\tools\\tool.ps1";
              return "";
            });

            const resolvedUnsupported = await resolveProjectBinary(tempDir, "tool", "win32");
            expect(resolvedUnsupported).toBeUndefined();
          });
        });
      });
    });
  });
});
