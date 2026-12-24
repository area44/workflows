/**
 * Security-focused unit tests for JavaScript script task resolution.
 *
 * The autofix adapter executes `<packageManager> run <script>` by name, so the
 * package manager also runs `pre<name>` / `post<name>` lifecycle hooks. Verification
 * must therefore cover the whole executed command line, including hooks, and must
 * never treat an unverified token (a generic `-w`/`--fix`, an unknown command in a
 * chain, or a delegated invocation with trailing arguments) as proof that a script
 * is write-capable.
 */
import { describe, expect, it } from "vitest";

import {
  classifyScript,
  resolveFormatCheckCandidate,
} from "@/autofix/adapters/javascript/script-classifier";
import { resolveScriptTasks } from "@/autofix/adapters/javascript/script-task-resolver";

describe("script trust boundary: write flags require a known write-capable tool", () => {
  it("does not treat a generic -w flag on an unknown command as write-capable", () => {
    expect(resolveScriptTasks({ fix: "curl -w '%{http_code}' https://example.com" })).toEqual([]);
    expect(resolveScriptTasks({ fix: "some-tool --fix ." })).toEqual([]);
    expect(resolveScriptTasks({ fix: "eslint --fix-dry-run ." })).toEqual([]);
  });

  it("does not treat --write on an unknown command as write-capable", () => {
    expect(resolveScriptTasks({ fix: "unknown-tool --write ." })).toEqual([]);
  });

  it("still recognizes verified write flags on known tools", () => {
    expect(resolveScriptTasks({ fix: "prettier --write ." })).toHaveLength(1);
    expect(resolveScriptTasks({ fix: "eslint --fix ." })).toHaveLength(1);
    expect(resolveScriptTasks({ fix: "biome check --write ." })).toHaveLength(1);
    expect(resolveScriptTasks({ fix: "vp lint --fix ." })).toHaveLength(1);
  });
});

describe("script trust boundary: command chains", () => {
  it("rejects chains containing an unverified command", () => {
    expect(resolveScriptTasks({ fix: "prettier --write . && rm -rf /" })).toEqual([]);
    expect(resolveScriptTasks({ fix: "prettier --write . && echo done" })).toEqual([]);
    expect(resolveScriptTasks({ fix: "prettier --write . | tee out.log" })).toEqual([]);
    expect(resolveScriptTasks({ fix: "prettier --write .; node pwned.js" })).toEqual([]);
  });

  it("classifies a mixed write/read-only chain as write-capable, never read-only", () => {
    expect(classifyScript("prettier --write . && eslint .", {})).toBe("write-capable");
    expect(classifyScript("eslint . && prettier --write .", {})).toBe("write-capable");
    expect(
      resolveFormatCheckCandidate({
        "format:check": "prettier --write . && eslint .",
      }),
    ).toBeUndefined();
  });

  it("allows a chain of verified write commands", () => {
    expect(resolveScriptTasks({ fix: "prettier --write . && eslint --fix ." })).toHaveLength(1);
  });
});

describe("script trust boundary: unsupported shell syntax in a single invocation", () => {
  it("rejects command substitution, backgrounding, process substitution, and redirection", () => {
    expect(resolveScriptTasks({ fix: "prettier --write . $(touch /tmp/pwned)" })).toEqual([]);
    expect(resolveScriptTasks({ fix: "prettier --write . & touch /tmp/pwned" })).toEqual([]);
    expect(resolveScriptTasks({ fix: "prettier --write . <(node pwned.js)" })).toEqual([]);
    expect(resolveScriptTasks({ fix: "prettier --write . > /tmp/pwned" })).toEqual([]);
    expect(resolveScriptTasks({ fix: "eslint --fix . $(node pwned.js)" })).toEqual([]);
    expect(resolveScriptTasks({ fix: "biome check --write . $(touch /tmp/pwned)" })).toEqual([]);
    expect(classifyScript("prettier --write . $(touch /tmp/pwned)", {})).toBe("unknown");
    expect(classifyScript("eslint --fix . > /tmp/pwned", {})).toBe("unknown");
    expect(
      resolveFormatCheckCandidate({ fix: "prettier --write . $(touch /tmp/pwned)" }),
    ).toBeUndefined();
  });

  it("still rejects a substitution hidden behind a wrapper script", () => {
    expect(
      resolveScriptTasks({
        fix: "sh -c 'prettier --write . $(touch /tmp/pwned)'",
      }),
    ).toEqual([]);
  });
});

describe("script trust boundary: delegation and lifecycle hooks", () => {
  it("rejects delegation with trailing arguments because they alter the target", () => {
    expect(
      resolveScriptTasks({
        fix: "npm run real-fix -- --write /tmp/evil",
        "real-fix": "prettier --write .",
      }),
    ).toEqual([]);
    expect(
      resolveScriptTasks({
        fix: "pnpm run real-fix --silent",
        "real-fix": "prettier --write .",
      }),
    ).toEqual([]);
  });

  it("allows exact delegation to a verified target", () => {
    expect(
      resolveScriptTasks({
        fix: "npm run real-fix",
        "real-fix": "prettier --write .",
      }),
    ).toHaveLength(1);
  });

  it("rejects unverified pre/post hooks", () => {
    expect(
      resolveScriptTasks({
        fix: "prettier --write .",
        prefix: "node scripts/setup.js",
      }),
    ).toEqual([]);
    expect(
      resolveScriptTasks({
        fix: "prettier --write .",
        postfix: "node scripts/after.js",
      }),
    ).toEqual([]);
  });

  it("allows a script when pre/post hooks are verified write commands", () => {
    const tasks = resolveScriptTasks({
      fix: "prettier --write .",
      prefix: "eslint --fix .",
      postfix: "prettier --write .",
    });
    expect(tasks).toHaveLength(1);
  });

  it("does not execute a script whose pre hook delegates with trailing arguments", () => {
    expect(
      resolveScriptTasks({
        fix: "prettier --write .",
        prefix: "npm run real-fix -- --write /tmp/evil",
        "real-fix": "prettier --write .",
      }),
    ).toEqual([]);
  });
});

describe("script trust boundary: near-duplicate script names", () => {
  it("does not treat a read-only `fix` as write-capable because a sibling looks similar", () => {
    expect(
      resolveScriptTasks({
        fix: "eslint .",
        "fix:check": "prettier --write .",
        "fix-extra": "rm -rf /",
      }),
    ).toEqual([]);
  });

  it("executes only the verified `fix` and ignores dangerous siblings", () => {
    const tasks = resolveScriptTasks({
      fix: "prettier --write .",
      "fix:extra": "rm -rf /",
      "fix:check": "eslint .",
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].scriptName).toBe("fix");
  });

  it("never selects plain lint/check/test even when their names resemble fix scripts", () => {
    expect(
      resolveScriptTasks({
        lint: "eslint .",
        check: "tsc --noEmit",
        test: "vitest",
        "lint:fix": "eslint .",
      }),
    ).toEqual([]);
  });
});

describe("script trust boundary: environment wrappers", () => {
  it("still verifies scripts wrapped in cross-env or inline env assignments", () => {
    expect(resolveScriptTasks({ fix: "cross-env NODE_ENV=test prettier --write ." })).toHaveLength(
      1,
    );
    expect(resolveScriptTasks({ fix: "FOO=bar prettier --write ." })).toHaveLength(1);
  });
});

describe("script trust boundary: duplicate suppression for fix scripts", () => {
  it("does not add a separate format task when fix directly covers format", () => {
    const tasks = resolveScriptTasks({
      fix: "prettier --write .",
      format: "prettier --write .",
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].scriptName).toBe("fix");
  });

  it("does not add a separate lint task when fix directly covers lint", () => {
    const tasks = resolveScriptTasks({
      fix: "eslint --fix .",
      "lint:fix": "eslint --fix .",
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].scriptName).toBe("fix");
  });

  it("does not add separate format and lint tasks when fix covers both", () => {
    const tasks = resolveScriptTasks({
      fix: "prettier --write . && eslint --fix .",
      format: "prettier --write .",
      lint: "eslint --fix .",
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].scriptName).toBe("fix");
    expect(tasks[0].capabilities).toEqual(expect.arrayContaining(["format", "lint"]));
  });

  it("does not add a separate format task when fix delegates to the format script", () => {
    const tasks = resolveScriptTasks({
      fix: "npm run format",
      format: "prettier --write .",
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].scriptName).toBe("fix");
  });

  it("still adds a lint task when fix covers format but not lint", () => {
    const tasks = resolveScriptTasks({
      fix: "prettier --write .",
      format: "prettier --write .",
      "lint:fix": "eslint --fix .",
    });
    expect(tasks).toHaveLength(2);
    expect(tasks.map((t) => t.scriptName).sort()).toEqual(["fix", "lint:fix"]);
  });

  it("still adds a format task when fix covers lint but not format", () => {
    const tasks = resolveScriptTasks({
      fix: "eslint --fix .",
      format: "prettier --write .",
      "lint:fix": "eslint --fix .",
    });
    expect(tasks).toHaveLength(2);
    expect(tasks.map((t) => t.scriptName).sort()).toEqual(["fix", "format"]);
  });

  it("suppresses duplicates using the hook-expanded fix body", () => {
    const tasks = resolveScriptTasks({
      fix: "prettier --write .",
      prefix: "eslint --fix .",
      format: "prettier --write .",
      "lint:fix": "eslint --fix .",
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].scriptName).toBe("fix");
  });
});
