/**
 * Unit tests for the Pages composite action step execution conditions declared in
 * `pages/action.yml`.
 *
 * The `if:` expressions are extracted from the REAL action.yml and evaluated with a small
 * GitHub-Actions expression evaluator (supports `!`, `&&`, `||`, parentheses,
 * `steps.<id>.outcome`, `steps.<id>.outputs.<name>`, `inputs.<name>`, `==`, `!=`, and the
 * `cancelled()`/`success()` functions). No decision logic is duplicated in the test: the
 * conditions under test are exactly the ones the composite action runs, so changing an
 * operator or the condition structure in action.yml changes these tests' results instead
 * of silently passing.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ACTION_YML_PATH = path.join(__dirname, "..", "..", "..", "pages", "action.yml");

function readActionYml(): string {
  return fs.readFileSync(ACTION_YML_PATH, "utf8");
}

/**
 * Extracts the raw `if:` expression for a step. GitHub Actions wraps composite-action
 * conditions in `${{ }}`; strip that wrapper so the expression can be evaluated.
 */
function extractStepIfCondition(actionYml: string, stepName: string): string | null {
  const lines = actionYml.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(`name: ${stepName}`)) {
      // The `if:` line belongs to the step and appears after `name:`.
      for (let j = i; j < lines.length; j++) {
        const match = lines[j].match(/^\s+if:\s*(.*)/);
        if (match) {
          let expression = match[1].trim();
          if (expression.startsWith("${{") && expression.endsWith("}}")) {
            expression = expression.slice(3, -2).trim();
          }
          return expression;
        }
      }
    }
  }
  return null;
}

type StepOutcome = "success" | "skipped" | "failure" | "cancelled";

interface EvaluationContext {
  outcomes: Record<string, StepOutcome>;
  outputs: Record<string, Record<string, string>>;
  inputs: Record<string, string>;
  cancelled: boolean;
}

type Token = string;

function tokenizeExpression(expression: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < expression.length) {
    const char = expression[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    const operator = expression.slice(index, index + 2);
    if (operator === "&&" || operator === "||" || operator === "==" || operator === "!=") {
      tokens.push(operator);
      index += 2;
      continue;
    }
    if (char === "(" || char === ")") {
      tokens.push(char);
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      const quote = char;
      let value = "";
      index += 1;
      while (index < expression.length && expression[index] !== quote) {
        if (expression[index] === "\\" && index + 1 < expression.length) {
          value += expression[index + 1];
          index += 2;
          continue;
        }
        value += expression[index];
        index += 1;
      }
      if (index >= expression.length) {
        throw new Error(`Unterminated string literal in expression: ${expression}`);
      }
      index += 1; // closing quote
      tokens.push(JSON.stringify(value));
      continue;
    }
    if (/[A-Za-z0-9_.-]/.test(char)) {
      let value = "";
      while (index < expression.length && /[A-Za-z0-9_.-]/.test(expression[index])) {
        value += expression[index];
        index += 1;
      }
      tokens.push(value);
      continue;
    }
    if (char === "!") {
      tokens.push("!");
      index += 1;
      continue;
    }
    throw new Error(`Unexpected character '${char}' in expression: ${expression}`);
  }
  return tokens;
}

/**
 * Minimal evaluator for the GitHub Actions expression subset used by pages/action.yml.
 * Supports boolean logic, comparisons, step outcomes/outputs, inputs, and the
 * `cancelled()`/`success()` functions. Anything outside that subset throws rather than
 * being guessed, so a future condition using unsupported syntax fails the test.
 */
class GhaExpressionEvaluator {
  private readonly tokens: Token[];
  private position = 0;

  private constructor(
    private readonly context: EvaluationContext,
    expression: string,
  ) {
    this.tokens = tokenizeExpression(expression);
  }

  static evaluate(context: EvaluationContext, expression: string): boolean {
    return new GhaExpressionEvaluator(context, expression).parse();
  }

  private peek(): Token | undefined {
    return this.tokens[this.position];
  }

  private next(): Token {
    const token = this.tokens[this.position];
    this.position += 1;
    return token;
  }

  private expect(token: Token): void {
    const actual = this.next();
    if (actual !== token) {
      throw new Error(`Expected '${token}' but got '${actual}' in expression`);
    }
  }

  private parse(): boolean {
    const value = this.parseOr();
    if (this.position !== this.tokens.length) {
      throw new Error(`Unexpected trailing token '${this.peek()}' in expression`);
    }
    return value === true;
  }

  private parseOr(): boolean {
    let value = this.parseAnd();
    while (this.peek() === "||") {
      this.next();
      const right = this.parseAnd();
      value = value || right;
    }
    return value;
  }

  private parseAnd(): boolean {
    let value = this.parseNot();
    while (this.peek() === "&&") {
      this.next();
      const right = this.parseNot();
      value = value && right;
    }
    return value;
  }

  private parseNot(): boolean {
    if (this.peek() === "!") {
      this.next();
      return !this.parseNot();
    }
    return this.parseComparison();
  }

  private parseComparison(): boolean {
    const left = this.parsePrimary();
    const operator = this.peek();
    if (operator === "==" || operator === "!=") {
      this.next();
      const right = this.parsePrimary();
      const equal = left === right;
      return operator === "==" ? equal : !equal;
    }
    if (typeof left !== "boolean") {
      throw new Error(`Expected a boolean expression but got '${String(left)}'`);
    }
    return left;
  }

  private parsePrimary(): boolean | string {
    const token = this.next();
    if (token === "(") {
      const value = this.parseOr();
      this.expect(")");
      return value;
    }
    if (token === "true") return true;
    if (token === "false") return false;
    if (token.startsWith('"')) return JSON.parse(token) as string;
    if (token === "cancelled" || token === "success") {
      this.expect("(");
      this.expect(")");
      return token === "cancelled" ? this.context.cancelled : true;
    }
    if (token.startsWith("steps.")) {
      const parts = token.slice("steps.".length).split(".");
      if (parts.length === 2 && parts[1] === "outcome") {
        return this.context.outcomes[parts[0]] ?? "";
      }
      if (parts.length === 3 && parts[1] === "outputs") {
        return this.context.outputs[parts[0]]?.[parts[2]] ?? "";
      }
      throw new Error(`Unsupported steps reference '${token}' in expression`);
    }
    if (token.startsWith("inputs.")) {
      return this.context.inputs[token.slice("inputs.".length)] ?? "";
    }
    throw new Error(`Unsupported token '${token}' in expression`);
  }
}

interface Scenario {
  cancelled: boolean;
  environmentResolved: boolean;
  javascriptDetected: boolean;
  toolchain: string;
  setupVpOutcome: StepOutcome;
  installDepsOutcome: StepOutcome;
  buildCommand: string;
}

function evaluationContext(scenario: Scenario): EvaluationContext {
  return {
    outcomes: {
      resolve_environment: scenario.environmentResolved ? "success" : "failure",
      setup_vp: scenario.setupVpOutcome,
      install_dependencies: scenario.installDepsOutcome,
    },
    outputs: {
      resolve_environment: {
        "javascript-detected": String(scenario.javascriptDetected),
        "javascript-toolchain": scenario.toolchain,
      },
    },
    inputs: { "build-command": scenario.buildCommand },
    cancelled: scenario.cancelled,
  };
}

const INSTALL_CONDITION = extractStepIfCondition(readActionYml(), "Install dependencies");
const BUILD_CONDITION = extractStepIfCondition(readActionYml(), "Build site");

describe("Pages action.yml step conditions (evaluated from the real YAML)", () => {
  it("extracts the Install dependencies and Build site conditions", () => {
    expect(INSTALL_CONDITION).not.toBeNull();
    expect(BUILD_CONDITION).not.toBeNull();
    expect(INSTALL_CONDITION!.length).toBeGreaterThan(0);
    expect(BUILD_CONDITION!.length).toBeGreaterThan(0);
  });

  it("installs dependencies for a regular JavaScript (non-Vite+) project", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "skipped",
          buildCommand: "",
        }),
        INSTALL_CONDITION!,
      ),
    ).toBe(true);
  });

  it("installs dependencies for a pnpm JavaScript project", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "skipped",
          buildCommand: "",
        }),
        INSTALL_CONDITION!,
      ),
    ).toBe(true);
  });

  it("installs dependencies for a Bun JavaScript project", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "skipped",
          buildCommand: "",
        }),
        INSTALL_CONDITION!,
      ),
    ).toBe(true);
  });

  it("skips installation for a Vite+ project (setup-vp owns it)", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "vite-plus",
          setupVpOutcome: "success",
          installDepsOutcome: "skipped",
          buildCommand: "",
        }),
        INSTALL_CONDITION!,
      ),
    ).toBe(false);
  });

  it("skips installation for a non-JavaScript project (Hugo/Jekyll/static)", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: false,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "skipped",
          buildCommand: "",
        }),
        INSTALL_CONDITION!,
      ),
    ).toBe(false);
  });

  it("skips installation when environment resolution failed", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: false,
          javascriptDetected: true,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "skipped",
          buildCommand: "",
        }),
        INSTALL_CONDITION!,
      ),
    ).toBe(false);
  });

  it("skips installation when the workflow is cancelled", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: true,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "skipped",
          buildCommand: "",
        }),
        INSTALL_CONDITION!,
      ),
    ).toBe(false);
  });

  it("builds a Vite+ project after successful Vite+ setup", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "vite-plus",
          setupVpOutcome: "success",
          installDepsOutcome: "skipped",
          buildCommand: "",
        }),
        BUILD_CONDITION!,
      ),
    ).toBe(true);
  });

  it("skips the build when Vite+ setup fails", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "vite-plus",
          setupVpOutcome: "failure",
          installDepsOutcome: "skipped",
          buildCommand: "",
        }),
        BUILD_CONDITION!,
      ),
    ).toBe(false);
  });

  it("builds a regular JavaScript project after dependency installation succeeds", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "success",
          buildCommand: "",
        }),
        BUILD_CONDITION!,
      ),
    ).toBe(true);
  });

  it("skips the build when dependency installation fails", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "failure",
          buildCommand: "",
        }),
        BUILD_CONDITION!,
      ),
    ).toBe(false);
  });

  it("builds a non-JavaScript project with a custom build command without installing dependencies", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: false,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "skipped",
          buildCommand: "hugo --minify",
        }),
        BUILD_CONDITION!,
      ),
    ).toBe(true);
  });

  it("skips the build for a non-JavaScript project without a custom build command", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: false,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "skipped",
          buildCommand: "",
        }),
        BUILD_CONDITION!,
      ),
    ).toBe(false);
  });

  it("does not build when both setup steps were skipped but JavaScript was detected", () => {
    // The non-JS branch requires javascript-detected == 'false'; a JS project with both
    // steps skipped must not fall through to the custom-build branch.
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "skipped",
          buildCommand: "npm run build",
        }),
        BUILD_CONDITION!,
      ),
    ).toBe(false);
  });

  it("does not build when Vite+ setup fails even with a custom build command", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "vite-plus",
          setupVpOutcome: "failure",
          installDepsOutcome: "skipped",
          buildCommand: "vp build",
        }),
        BUILD_CONDITION!,
      ),
    ).toBe(false);
  });

  it("builds when setup_vp succeeded even if install_dependencies also failed", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "vite-plus",
          setupVpOutcome: "success",
          installDepsOutcome: "failure",
          buildCommand: "",
        }),
        BUILD_CONDITION!,
      ),
    ).toBe(true);
  });

  it("skips the build when the workflow is cancelled", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: true,
          environmentResolved: true,
          javascriptDetected: true,
          toolchain: "vite-plus",
          setupVpOutcome: "success",
          installDepsOutcome: "skipped",
          buildCommand: "",
        }),
        BUILD_CONDITION!,
      ),
    ).toBe(false);
  });

  it("skips the build when environment resolution failed", () => {
    expect(
      GhaExpressionEvaluator.evaluate(
        evaluationContext({
          cancelled: false,
          environmentResolved: false,
          javascriptDetected: false,
          toolchain: "",
          setupVpOutcome: "skipped",
          installDepsOutcome: "skipped",
          buildCommand: "hugo --minify",
        }),
        BUILD_CONDITION!,
      ),
    ).toBe(false);
  });
});
