import { delegatesToScript, extractDelegatedTarget } from "./delegation-analyzer";
import {
  inspectAndTokenizeCommandLine,
  getCommandInvocationTokens,
  extractShellWrapperScript,
} from "./shell-parser";

function isPrettierWrite(tokens: string[]): boolean {
  const [exe] = tokens;
  if (exe !== "prettier") return false;
  return tokens.some((t) => t === "-w" || t === "--write" || t.startsWith("--write="));
}

function isOxfmtWrite(tokens: string[]): boolean {
  const [exe] = tokens;
  if (exe !== "oxfmt") return false;
  return tokens.some((t) => t === "-w" || t === "--write" || t.startsWith("--write="));
}

function isBiomeFormatWrite(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  if (exe !== "biome" || sub !== "format") return false;
  return tokens.some((t) => t === "-w" || t === "--write" || t.startsWith("--write="));
}

function isEslintFix(tokens: string[]): boolean {
  const [exe] = tokens;
  if (exe !== "eslint") return false;
  return tokens.some((t) => (t === "--fix" || t.startsWith("--fix=")) && t !== "--fix-dry-run");
}

function isOxlintFix(tokens: string[]): boolean {
  const [exe] = tokens;
  if (exe !== "oxlint") return false;
  return tokens.some((t) => t === "--fix" || t.startsWith("--fix="));
}

function isBiomeLintWrite(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  if (exe !== "biome" || sub !== "lint") return false;
  return tokens.some(
    (t) =>
      t === "-w" ||
      t === "--write" ||
      t.startsWith("--write=") ||
      t === "--fix" ||
      t.startsWith("--fix="),
  );
}

function isBiomeCheckWrite(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  if (exe !== "biome" || sub !== "check") return false;
  return tokens.some(
    (t) =>
      t === "-w" ||
      t === "--write" ||
      t.startsWith("--write=") ||
      t === "--fix" ||
      t.startsWith("--fix="),
  );
}

function isVpFmtWrite(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  if (exe !== "vp" || sub !== "fmt") return false;
  return !tokens.some((t) => t === "--check" || t === "-c");
}

function isVpLintFix(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  if (exe !== "vp" || sub !== "lint") return false;
  return tokens.some((t) => t === "--fix" || t.startsWith("--fix="));
}

function hasEslintWriteOption(tokens: string[]): boolean {
  return tokens.some(
    (t) =>
      t === "--fix" ||
      (t.startsWith("--fix=") && t !== "--fix-dry-run") ||
      t === "-o" ||
      t.startsWith("-o=") ||
      t === "--output-file" ||
      t.startsWith("--output-file=") ||
      t === "--cache" ||
      t === "--cache-file" ||
      t.startsWith("--cache-file=") ||
      t === "--cache-location" ||
      t.startsWith("--cache-location="),
  );
}

function hasPrettierWriteOption(tokens: string[]): boolean {
  return tokens.some(
    (t) =>
      t === "-w" ||
      t === "--write" ||
      t.startsWith("--write=") ||
      t === "--cache" ||
      t === "--cache-location" ||
      t.startsWith("--cache-location=") ||
      t === "--insert-pragma",
  );
}

function hasBiomeWriteOption(tokens: string[]): boolean {
  return tokens.some(
    (t) =>
      t === "-w" ||
      t === "--write" ||
      t.startsWith("--write=") ||
      t === "--fix" ||
      t.startsWith("--fix=") ||
      t === "--reporter-file" ||
      t.startsWith("--reporter-file=") ||
      t === "--log-file" ||
      t.startsWith("--log-file="),
  );
}

function hasOxlintWriteOption(tokens: string[]): boolean {
  return tokens.some(
    (t) =>
      t === "--fix" ||
      t.startsWith("--fix=") ||
      t === "--fix-suggestions" ||
      t === "--fix-dangerously" ||
      t === "--init",
  );
}

function hasOxfmtWriteOption(tokens: string[]): boolean {
  return tokens.some(
    (t) =>
      t === "-w" ||
      t === "--write" ||
      t.startsWith("--write=") ||
      t === "--init" ||
      t === "--migrate" ||
      t.startsWith("--migrate="),
  );
}

function isPrettierCheck(tokens: string[]): boolean {
  const [exe] = tokens;
  if (exe !== "prettier") return false;
  const hasCheck = tokens.some(
    (t) => t === "--check" || t === "-c" || t === "--list-different" || t === "-l",
  );
  return hasCheck && !hasPrettierWriteOption(tokens);
}

function isOxfmtCheck(tokens: string[]): boolean {
  const [exe] = tokens;
  if (exe !== "oxfmt") return false;
  const hasCheck = tokens.some((t) => t === "--check" || t === "-c");
  return hasCheck && !hasOxfmtWriteOption(tokens);
}

function isBiomeFormatCheck(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  if (exe !== "biome" || sub !== "format") return false;
  return !hasBiomeWriteOption(tokens);
}

function isEslintCheck(tokens: string[]): boolean {
  const [exe] = tokens;
  if (exe !== "eslint") return false;
  return !hasEslintWriteOption(tokens);
}

function isOxlintCheck(tokens: string[]): boolean {
  const [exe] = tokens;
  if (exe !== "oxlint") return false;
  return !hasOxlintWriteOption(tokens);
}

function isBiomeLintCheck(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  if (exe !== "biome" || sub !== "lint") return false;
  return !hasBiomeWriteOption(tokens);
}

function isBiomeCheckCheck(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  if (exe !== "biome" || sub !== "check") return false;
  return !hasBiomeWriteOption(tokens);
}

function isVpFmtCheck(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  if (exe !== "vp" || sub !== "fmt") return false;
  return tokens.some((t) => t === "--check" || t === "-c") && !hasOxfmtWriteOption(tokens);
}

function isVpLintCheck(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  if (exe !== "vp" || sub !== "lint") return false;
  return !hasOxlintWriteOption(tokens);
}

function isVpCheckCheck(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  if (exe !== "vp" || sub !== "check") return false;
  return !tokens.some((t) => t === "--fix" || t.startsWith("--fix="));
}

function isKnownWriteCommand(tokens: string[]): boolean {
  return (
    isPrettierWrite(tokens) ||
    isOxfmtWrite(tokens) ||
    isBiomeFormatWrite(tokens) ||
    isEslintFix(tokens) ||
    isOxlintFix(tokens) ||
    isBiomeLintWrite(tokens) ||
    isBiomeCheckWrite(tokens) ||
    isVpFmtWrite(tokens) ||
    isVpLintFix(tokens)
  );
}

function isKnownReadOnlyCommand(tokens: string[]): boolean {
  return (
    isPrettierCheck(tokens) ||
    isOxfmtCheck(tokens) ||
    isBiomeFormatCheck(tokens) ||
    isEslintCheck(tokens) ||
    isOxlintCheck(tokens) ||
    isBiomeLintCheck(tokens) ||
    isBiomeCheckCheck(tokens) ||
    isVpFmtCheck(tokens) ||
    isVpLintCheck(tokens) ||
    isVpCheckCheck(tokens)
  );
}

function classifyInvocation(
  tokens: string[],
  scripts: Record<string, string>,
  activePath: Set<string>,
): ScriptClassification {
  if (tokens.length === 0) return "unknown";

  const wrappedScript = extractShellWrapperScript(tokens);
  if (wrappedScript !== undefined) {
    return classifyScriptInternal(wrappedScript, scripts, activePath);
  }

  const target = extractDelegatedTarget(tokens);
  if (target) {
    if (activePath.has(target)) return "unknown";
    const targetScript = expandScriptWithHooks(target, scripts);
    if (!targetScript) return "unknown";
    activePath.add(target);
    try {
      return classifyScriptInternal(targetScript, scripts, activePath);
    } finally {
      activePath.delete(target);
    }
  }

  if (isKnownWriteCommand(tokens)) {
    return "write-capable";
  }

  if (isKnownReadOnlyCommand(tokens)) {
    return "read-only";
  }

  return "unknown";
}

function classifyScriptInternal(
  command: string,
  scripts: Record<string, string>,
  activePath: Set<string>,
): ScriptClassification {
  const { commands, hasSyntaxError } = splitChainedCommandsDetailed(command);
  if (hasSyntaxError) {
    return "unknown";
  }

  if (commands.length === 0) return "unknown";

  let hasWrite = false;
  let hasReadOnly = false;

  for (const cmd of commands) {
    const inspection = inspectAndTokenizeCommandLine(cmd);
    const tokens = getCommandInvocationTokens(inspection.tokens);
    const classification = classifyInvocation(tokens, scripts, activePath);

    if (inspection.hasUnsupportedSyntax) {
      return "unknown";
    }

    if (classification === "unknown") {
      return "unknown";
    }
    if (classification === "write-capable") {
      hasWrite = true;
    } else {
      hasReadOnly = true;
    }
  }

  // A script is write-capable when any verified invocation writes. It is read-only
  // only when every verified invocation is read-only. Mixed chains are write-capable,
  // never read-only: a write in the chain must not be hidden by an adjacent check.
  return hasWrite ? "write-capable" : hasReadOnly ? "read-only" : "unknown";
}

export function classifyScript(
  command: string,
  scripts: Record<string, string> = {},
): ScriptClassification {
  return classifyScriptInternal(command, scripts, new Set());
}

/**
 * Expands a script name to the exact command line npm/pnpm/yarn/bun would run,
 * including the `pre<name>` and `post<name>` lifecycle hooks. Verification must
 * cover hooks because the adapter executes the script by name and the package
 * manager runs the hooks automatically.
 */
export function expandScriptWithHooks(
  scriptName: string,
  scripts: Record<string, string>,
): string | undefined {
  const body = scripts[scriptName];
  if (body === undefined) return undefined;
  const pre = scripts[`pre${scriptName}`];
  const post = scripts[`post${scriptName}`];
  if (pre === undefined && post === undefined) return body;
  return [pre, body, post]
    .filter((part): part is string => part !== undefined && part !== "")
    .join("\n");
}

function hasVerifiedFormattingCommand(
  command: string,
  scripts: Record<string, string> = {},
  activePath: Set<string> = new Set(),
): boolean {
  const { invocations, hasSyntaxError, hasUnsupportedSyntax } =
    parseCommandInvocationsDetailed(command);
  if (hasSyntaxError || hasUnsupportedSyntax || invocations.length === 0) {
    return false;
  }
  return invocations.every((tokens) => {
    const target = extractDelegatedTarget(tokens);
    if (target) {
      if (activePath.has(target)) return false;
      const targetScript = expandScriptWithHooks(target, scripts);
      if (!targetScript) return false;
      activePath.add(target);
      try {
        return hasVerifiedFormattingCommand(targetScript, scripts, activePath);
      } finally {
        activePath.delete(target);
      }
    }
    const wrappedScript = extractShellWrapperScript(tokens);
    if (wrappedScript !== undefined) {
      return hasVerifiedFormattingCommand(wrappedScript, scripts, activePath);
    }
    return (
      isPrettierWrite(tokens) ||
      isOxfmtWrite(tokens) ||
      isBiomeFormatWrite(tokens) ||
      isVpFmtWrite(tokens)
    );
  });
}

function hasVerifiedLintingCommand(
  command: string,
  scripts: Record<string, string> = {},
  activePath: Set<string> = new Set(),
): boolean {
  const { invocations, hasSyntaxError, hasUnsupportedSyntax } =
    parseCommandInvocationsDetailed(command);
  if (hasSyntaxError || hasUnsupportedSyntax || invocations.length === 0) {
    return false;
  }
  return invocations.every((tokens) => {
    const target = extractDelegatedTarget(tokens);
    if (target) {
      if (activePath.has(target)) return false;
      const targetScript = expandScriptWithHooks(target, scripts);
      if (!targetScript) return false;
      activePath.add(target);
      try {
        return hasVerifiedLintingCommand(targetScript, scripts, activePath);
      } finally {
        activePath.delete(target);
      }
    }
    const wrappedScript = extractShellWrapperScript(tokens);
    if (wrappedScript !== undefined) {
      return hasVerifiedLintingCommand(wrappedScript, scripts, activePath);
    }
    return (
      isEslintFix(tokens) || isOxlintFix(tokens) || isBiomeLintWrite(tokens) || isVpLintFix(tokens)
    );
  });
}

function hasVerifiedFullCheckCommand(
  command: string,
  scripts: Record<string, string> = {},
  activePath: Set<string> = new Set(),
): boolean {
  const { invocations, hasSyntaxError, hasUnsupportedSyntax } =
    parseCommandInvocationsDetailed(command);
  if (hasSyntaxError || hasUnsupportedSyntax || invocations.length === 0) {
    return false;
  }
  return invocations.every((tokens) => {
    const target = extractDelegatedTarget(tokens);
    if (target) {
      if (activePath.has(target)) return false;
      const targetScript = expandScriptWithHooks(target, scripts);
      if (!targetScript) return false;
      activePath.add(target);
      try {
        return hasVerifiedFullCheckCommand(targetScript, scripts, activePath);
      } finally {
        activePath.delete(target);
      }
    }
    const wrappedScript = extractShellWrapperScript(tokens);
    if (wrappedScript !== undefined) {
      return hasVerifiedFullCheckCommand(wrappedScript, scripts, activePath);
    }
    if (isBiomeCheckWrite(tokens)) return true;
    const [exe, sub] = tokens;
    if (exe === "vp" && sub === "check") {
      return tokens.some((t) => t === "--fix" || t.startsWith("--fix="));
    }
    return false;
  });
}

function getVerifiedCapabilities(
  command: string,
  scripts: Record<string, string> = {},
  activePath: Set<string> = new Set(),
): Set<string> | null {
  const { invocations, hasSyntaxError, hasUnsupportedSyntax } =
    parseCommandInvocationsDetailed(command);
  if (hasSyntaxError || hasUnsupportedSyntax || invocations.length === 0) {
    return null;
  }
  const capabilities = new Set<string>();
  for (const tokens of invocations) {
    const invocationCapabilities = getCapabilitiesForInvocation(tokens, scripts, activePath);
    if (invocationCapabilities === null) return null;
    for (const cap of invocationCapabilities) capabilities.add(cap);
  }
  return capabilities;
}

function getCapabilitiesForInvocation(
  tokens: string[],
  scripts: Record<string, string>,
  activePath: Set<string>,
): Set<string> | null {
  const delegated = getDelegatedCapabilities(tokens, scripts, activePath);
  if (delegated !== undefined) return delegated;
  return getDirectCapabilities(tokens);
}

/**
 * Resolves a delegated script invocation or a shell wrapper. Returns `undefined` when the
 * invocation is a direct command (not delegated/wrapped), `null` when it cannot be verified
 * (cycle or missing target), and the verified capabilities otherwise.
 */
function getDelegatedCapabilities(
  tokens: string[],
  scripts: Record<string, string>,
  activePath: Set<string>,
): Set<string> | null | undefined {
  const target = extractDelegatedTarget(tokens);
  if (target) {
    if (activePath.has(target)) return null;
    const targetScript = expandScriptWithHooks(target, scripts);
    if (!targetScript) return null;
    activePath.add(target);
    try {
      return getVerifiedCapabilities(targetScript, scripts, activePath);
    } finally {
      activePath.delete(target);
    }
  }
  const wrappedScript = extractShellWrapperScript(tokens);
  if (wrappedScript === undefined) return undefined;
  return getVerifiedCapabilities(wrappedScript, scripts, activePath);
}

function getDirectCapabilities(tokens: string[]): Set<string> | null {
  const capabilities = new Set<string>();
  if (isFormatCommand(tokens)) capabilities.add("format");
  if (isLintCommand(tokens)) capabilities.add("lint");
  return capabilities.size > 0 ? capabilities : null;
}

function isFormatCommand(tokens: string[]): boolean {
  if (
    isPrettierWrite(tokens) ||
    isOxfmtWrite(tokens) ||
    isBiomeFormatWrite(tokens) ||
    isVpFmtWrite(tokens)
  ) {
    return true;
  }
  if (isBiomeCheckWrite(tokens)) return true;
  return isVpCheckWithFix(tokens);
}

function isLintCommand(tokens: string[]): boolean {
  if (
    isEslintFix(tokens) ||
    isOxlintFix(tokens) ||
    isBiomeLintWrite(tokens) ||
    isVpLintFix(tokens)
  ) {
    return true;
  }
  if (isBiomeCheckWrite(tokens)) return true;
  return isVpCheckWithFix(tokens);
}

function isVpCheckWithFix(tokens: string[]): boolean {
  const [exe, sub] = tokens;
  return (
    exe === "vp" && sub === "check" && tokens.some((t) => t === "--fix" || t.startsWith("--fix="))
  );
}

function hasVerifiedCombinedFixCommand(
  command: string,
  scripts: Record<string, string> = {},
  activePath: Set<string> = new Set(),
): boolean {
  const capabilities = getVerifiedCapabilities(command, scripts, activePath);
  return capabilities !== null && capabilities.has("format") && capabilities.has("lint");
}

function checkCoverage(
  body: string,
  targetScript: string | undefined,
  scripts: Record<string, string>,
  hasCommand: (b: string) => boolean,
): boolean {
  if (targetScript && delegatesToScript(body, targetScript, scripts)) {
    return true;
  }
  return hasCommand(body);
}

import { splitChainedCommandsDetailed } from "./shell-parser";
import { parseCommandInvocationsDetailed } from "./shell-parser";

export type ScriptClassification = "read-only" | "write-capable" | "unknown";

export function resolveFormatFixCandidate(scripts: Record<string, string>): string | undefined {
  const candidates = ["format:write", "format:fix", "format", "fmt"];
  for (const name of candidates) {
    const body = expandScriptWithHooks(name, scripts);
    if (body && hasVerifiedFormattingCommand(body, scripts)) {
      return name;
    }
  }
  return undefined;
}

export function resolveFormatCheckCandidate(scripts: Record<string, string>): string | undefined {
  const formatCheck = expandScriptWithHooks("format:check", scripts);
  if (formatCheck && classifyScript(formatCheck, scripts) === "read-only") {
    return "format:check";
  }
  const fmtCheck = expandScriptWithHooks("fmt:check", scripts);
  if (fmtCheck && classifyScript(fmtCheck, scripts) === "read-only") {
    return "fmt:check";
  }
  return undefined;
}

export function resolveFormatScript(scripts: Record<string, string>): string | undefined {
  return resolveFormatFixCandidate(scripts);
}

export function resolveLintScript(scripts: Record<string, string>): string | undefined {
  const candidates = ["lint:fix", "lint:write"];
  for (const name of candidates) {
    const body = expandScriptWithHooks(name, scripts);
    if (body && hasVerifiedLintingCommand(body, scripts)) {
      return name;
    }
  }
  return undefined;
}

export {
  hasVerifiedFormattingCommand,
  hasVerifiedLintingCommand,
  hasVerifiedFullCheckCommand,
  hasVerifiedCombinedFixCommand,
  checkCoverage,
  getVerifiedCapabilities,
};
