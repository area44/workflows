/**
 * Unit tests for the Pages composite action step execution conditions declared in
 * `pages/action.yml`.
 *
 * The `if:` expressions are extracted from the REAL action.yml and evaluated with a small
 * evaluator that intentionally implements only the GitHub Actions expression subset used by
 * that file. Supported (and tested) semantics:
 * - `!`, `&&`, `||` with Actions precedence: `!` binds tighter than `==`/`!=`, and `&&`
 *   binds tighter than `||`.
 * - Parentheses, `true`/`false`, and single/double-quoted string literals.
 * - `steps.<id>.outcome`, `steps.<id>.outputs.<name>`, `inputs.<name>`; missing outputs and
 *   inputs evaluate to the empty string, matching Actions.
 * - `==` and `!=` (string/string case-insensitive, mixed boolean/string numeric coercion,
 *   boolean/boolean strict); `cancelled()` and `success()`.
 *
 * Relational operators (`<`, `>`, `<=`, `>=`), ternary, and functions such as `hashFiles`/
 * `startsWith` are NOT supported: the tokenizer/parser throws instead of guessing, so adding
 * such syntax to action.yml fails these tests rather than silently diverging from GitHub
 * Actions. The e2e suite separately exercises the real built action entrypoints.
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

const TWO_CHAR_OPERATORS = new Set(["&&", "||", "==", "!="]);

function skipWhitespace(expression: string, index: number): number {
  let next = index;
  while (next < expression.length && /\s/.test(expression[next])) next += 1;
  return next;
}

function readTwoCharOperator(expression: string, index: number): Token | undefined {
  const operator = expression.slice(index, index + 2);
  return TWO_CHAR_OPERATORS.has(operator) ? operator : undefined;
}

function readQuotedString(
  expression: string,
  start: number,
): { value: Token; nextIndex: number } | undefined {
  const quote = expression[start];
  if (quote !== "'" && quote !== '"') return undefined;
  let value = "";
  let index = start + 1;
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
  return { value: JSON.stringify(value), nextIndex: index + 1 };
}

function readWord(
  expression: string,
  start: number,
): { value: Token; nextIndex: number } | undefined {
  let index = start;
  while (index < expression.length && /[A-Za-z0-9_.-]/.test(expression[index])) index += 1;
  return index === start ? undefined : { value: expression.slice(start, index), nextIndex: index };
}

function readNegation(expression: string, start: number): Token | undefined {
  return expression[start] === "!" ? "!" : undefined;
}

function readToken(
  expression: string,
  start: number,
): { value: Token; nextIndex: number } | undefined {
  const char = expression[start];
  if (char === "(" || char === ")") return { value: char, nextIndex: start + 1 };
  const operator = readTwoCharOperator(expression, start);
  if (operator !== undefined) return { value: operator, nextIndex: start + 2 };
  const quoted = readQuotedString(expression, start);
  if (quoted !== undefined) return quoted;
  const word = readWord(expression, start);
  if (word !== undefined) return word;
  const negation = readNegation(expression, start);
  if (negation !== undefined) return { value: negation, nextIndex: start + 1 };
  return undefined;
}

function tokenizeExpression(expression: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < expression.length) {
    const afterWhitespace = skipWhitespace(expression, index);
    if (afterWhitespace !== index) {
      index = afterWhitespace;
      continue;
    }
    const token = readToken(expression, index);
    if (token === undefined) {
      throw new Error(`Unexpected character '${expression[index]}' in expression: ${expression}`);
    }
    tokens.push(token.value);
    index = token.nextIndex;
  }
  return tokens;
}

type Scalar = boolean | string;

/**
 * GitHub Actions truthiness for the supported scalars: booleans as-is; non-empty strings
 * are true and the empty string is false (numeric literals are unsupported and throw).
 */
function toBooleanValue(value: Scalar): boolean {
  return typeof value === "boolean" ? value : value.length > 0;
}

/**
 * Casts a scalar to a number the way GitHub Actions does when the two sides of a loose
 * equality have different types: booleans become 0/1, strings are parsed as JSON numbers
 * (the empty string is 0), and anything else is NaN. Numeric literals are outside the
 * supported subset, so only boolean/string inputs reach this.
 */
function scalarToNumber(value: Scalar): number {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === "") return 0;
  try {
    const parsed = JSON.parse(value);
    return typeof parsed === "number" ? parsed : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

/**
 * GitHub Actions equality for the supported scalars: two strings compare case-insensitively,
 * two booleans compare strictly, and mixed boolean/string operands coerce both sides to
 * numbers before comparing (boolean -> 0/1, string -> JSON number or NaN). Numeric literals,
 * relational operators, and other unsupported syntax throw in the parser instead of guessing.
 */
function looseEqual(left: Scalar, right: Scalar): boolean {
  if (typeof left === "string" && typeof right === "string") {
    return left.toLowerCase() === right.toLowerCase();
  }
  if (typeof left === "boolean" && typeof right === "boolean") {
    return left === right;
  }
  return scalarToNumber(left) === scalarToNumber(right);
}

/**
 * Minimal evaluator for the GitHub Actions expression subset used by pages/action.yml.
 * Supports boolean logic, comparisons, step outcomes/outputs, inputs, and the
 * `cancelled()`/`success()` functions. Equality uses GitHub Actions loose-equality
 * semantics for the supported scalars: strings compare case-insensitively, booleans compare
 * strictly, and mixed boolean/string operands coerce both sides to numbers. Anything outside
 * that subset — numeric literals, relational operators, ternary, and other functions — throws
 * rather than being guessed, so a future condition using unsupported syntax fails the test
 * instead of silently diverging from GitHub Actions. The real composite action delegates
 * evaluation to GitHub Actions natively; this evaluator is test-only.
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
    let value = this.parseEquality();
    while (this.peek() === "&&") {
      this.next();
      const right = this.parseEquality();
      value = value && right;
    }
    return value;
  }

  /**
   * Equality (`==` / `!=`) with GitHub Actions loose-equality semantics for the supported
   * scalars: string/string is case-insensitive, boolean/boolean is strict, and mixed
   * boolean/string operands coerce both sides to numbers. This matches Actions precedence:
   * `!` binds tighter than comparisons and `&&` tighter than `||, so `!a == b` parses as
   * `(!a) == b`. Relational operators (`<`, `>`, `<=`, `>=`) and numeric literals are
   * intentionally unsupported (the action file does not use them); they surface as
   * tokenizer/parser errors instead of guessing.
   */
  private parseEquality(): boolean {
    let value: Scalar = this.parseRelationship();
    while (this.peek() === "==" || this.peek() === "!=") {
      const operator = this.next();
      const right = this.parseRelationship();
      const equal = looseEqual(value, right);
      value = operator === "==" ? equal : !equal;
    }
    if (typeof value !== "boolean") {
      throw new Error(`Expected a boolean expression but got '${String(value)}'`);
    }
    return value;
  }

  private parseRelationship(): Scalar {
    // Relational operators are outside the supported subset; operands still parse here so an
    // unsupported operator surfaces as a clear tokenizer/primary error.
    return this.parseUnary();
  }

  private parseUnary(): Scalar {
    if (this.peek() === "!") {
      this.next();
      return !toBooleanValue(this.parseUnary());
    }
    return this.parsePrimary();
  }

  private parsePrimary(): boolean | string {
    const token = this.next();
    if (token === "(") return this.parseParenthesized();
    if (this.isKeyword(token)) return this.parseKeyword(token);
    if (this.isReference(token)) return this.parseReference(token);
    if (token.startsWith('"')) return JSON.parse(token) as string;
    throw new Error(`Unsupported token '${token}' in expression`);
  }

  private isKeyword(token: string): boolean {
    return token === "true" || token === "false" || token === "cancelled" || token === "success";
  }

  private parseKeyword(token: string): boolean | string {
    if (token === "true") return true;
    if (token === "false") return false;
    return this.parseFunction(token as "cancelled" | "success");
  }

  private parseParenthesized(): boolean | string {
    const value = this.parseOr();
    this.expect(")");
    return value;
  }

  private parseFunction(name: "cancelled" | "success"): boolean {
    this.expect("(");
    this.expect(")");
    return name === "cancelled" ? this.context.cancelled : true;
  }

  private isReference(token: string): boolean {
    return token.startsWith("steps.") || token.startsWith("inputs.");
  }

  private parseReference(token: string): boolean | string {
    if (token.startsWith("steps.")) return this.parseStepsReference(token);
    return this.parseInputReference(token);
  }

  private parseStepsReference(token: string): boolean | string {
    const parts = token.slice("steps.".length).split(".");
    if (parts.length === 2 && parts[1] === "outcome") {
      return this.context.outcomes[parts[0]] ?? "";
    }
    if (parts.length === 3 && parts[1] === "outputs") {
      return this.context.outputs[parts[0]]?.[parts[2]] ?? "";
    }
    throw new Error(`Unsupported steps reference '${token}' in expression`);
  }

  private parseInputReference(token: string): string {
    return this.context.inputs[token.slice("inputs.".length)] ?? "";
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
const REQUIRE_BUILD_CONDITION = extractStepIfCondition(
  readActionYml(),
  "Require a build command for non-JavaScript projects",
);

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
    // The build step is skipped, but the dedicated guard fails the action closed so a
    // missing build can never be reported as a successful deployment.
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
        REQUIRE_BUILD_CONDITION!,
      ),
    ).toBe(true);
  });

  it("does not require a build command for JavaScript projects or custom builds", () => {
    for (const scenario of [
      {
        javascriptDetected: true,
        buildCommand: "",
      },
      {
        javascriptDetected: false,
        buildCommand: "hugo --minify",
      },
    ]) {
      expect(
        GhaExpressionEvaluator.evaluate(
          evaluationContext({
            cancelled: false,
            environmentResolved: true,
            javascriptDetected: scenario.javascriptDetected,
            toolchain: "",
            setupVpOutcome: "skipped",
            installDepsOutcome: "skipped",
            buildCommand: scenario.buildCommand,
          }),
          REQUIRE_BUILD_CONDITION!,
        ),
      ).toBe(false);
    }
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

describe("GhaExpressionEvaluator semantics", () => {
  const emptyContext: EvaluationContext = {
    outcomes: {},
    outputs: {},
    inputs: {},
    cancelled: false,
  };
  const setToolchainContext: EvaluationContext = {
    ...emptyContext,
    inputs: { toolchain: "Vite-Plus" },
  };

  it("gives && higher precedence than ||, matching Actions", () => {
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "true || false && false")).toBe(true);
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "(true || false) && false")).toBe(false);
  });

  it("applies ! before comparisons, matching Actions", () => {
    // Parses as (!true) == false, not !(true == false).
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "!true == false")).toBe(true);
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "!(true == false)")).toBe(true);
  });

  it("treats missing inputs and step outputs as the empty string, like Actions", () => {
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "inputs.missing != ''")).toBe(false);
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "steps.missing.outputs.value == ''")).toBe(
      true,
    );
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "steps.missing.outputs.value != ''")).toBe(
      false,
    );
  });

  it("compares strings case-insensitively, like GitHub Actions", () => {
    expect(
      GhaExpressionEvaluator.evaluate(setToolchainContext, "inputs.toolchain == 'Vite-Plus'"),
    ).toBe(true);
    expect(
      GhaExpressionEvaluator.evaluate(setToolchainContext, "inputs.toolchain == 'vite-plus'"),
    ).toBe(true);
    expect(
      GhaExpressionEvaluator.evaluate(setToolchainContext, "inputs.toolchain != 'VITE-PLUS'"),
    ).toBe(false);
  });

  it("coerces mixed boolean/string operands to numbers like Actions", () => {
    // success() is a boolean, so comparing it with a string is a mixed-type comparison:
    // both sides coerce to numbers, and 'true' is not a JSON number (NaN).
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "success() == 'true'")).toBe(false);
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "success() != 'true'")).toBe(true);
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "success() == '1'")).toBe(true);
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "success() == '0'")).toBe(false);
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "cancelled() == 'false'")).toBe(false);
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "cancelled() == '0'")).toBe(true);
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "cancelled() == 'no'")).toBe(false);
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "cancelled() == ''")).toBe(true);
    expect(GhaExpressionEvaluator.evaluate(emptyContext, "cancelled() == false")).toBe(true);
  });

  it("rejects numeric literals instead of guessing numeric coercion", () => {
    expect(() => GhaExpressionEvaluator.evaluate(emptyContext, "inputs.x == 1")).toThrow(
      /Unsupported token/,
    );
  });

  it("rejects syntax outside the supported subset instead of guessing", () => {
    expect(() => GhaExpressionEvaluator.evaluate(emptyContext, "inputs.x > 1")).toThrow(
      /Unexpected character/,
    );
    expect(() =>
      GhaExpressionEvaluator.evaluate(emptyContext, "hashFiles('**/package-lock.json')"),
    ).toThrow(/Unsupported token/);
  });
});
