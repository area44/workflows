import type { Capability } from "@/autofix/types";

export interface ScriptMapping {
  capability: Capability;
  capabilities?: Capability[];
  scriptName: string;
}

import {
  expandScriptWithHooks,
  resolveFormatScript,
  resolveLintScript,
  hasVerifiedFormattingCommand,
  hasVerifiedLintingCommand,
  hasVerifiedFullCheckCommand,
  hasVerifiedCombinedFixCommand,
  checkCoverage,
  getVerifiedCapabilities,
} from "./script-classifier";

function shouldIncludeFormatWithFix(
  scripts: Record<string, string>,
  fixScript: string,
  formatScript?: string,
): boolean {
  if (!formatScript || formatScript === fixScript) return false;
  const fixBody = expandScriptWithHooks(fixScript, scripts) || scripts[fixScript] || "";
  // Suppress the independent format task when the fix script itself (lifecycle
  // hooks expanded) already verifiably covers formatting, directly or by
  // delegating to the format script. Otherwise the same capability would be
  // executed twice: once by `fix` and once by the standalone `format` script.
  const capabilities = getVerifiedCapabilities(fixBody, scripts);
  return capabilities === null || !capabilities.has("format");
}

function shouldIncludeLintWithFix(
  scripts: Record<string, string>,
  fixScript: string,
  lintScript?: string,
): boolean {
  if (!lintScript || lintScript === fixScript) return false;
  const fixBody = expandScriptWithHooks(fixScript, scripts) || scripts[fixScript] || "";
  const capabilities = getVerifiedCapabilities(fixBody, scripts);
  return capabilities === null || !capabilities.has("lint");
}

function createFixScriptMappings(
  scripts: Record<string, string>,
  body: string,
  fixScript: string,
  formatScript: string | undefined,
  lintScript: string | undefined,
): ScriptMapping[] {
  const isFormat = checkCoverage(body, formatScript, scripts, (b) =>
    hasVerifiedFormattingCommand(b, scripts),
  );
  const isLint = checkCoverage(body, lintScript, scripts, (b) =>
    hasVerifiedLintingCommand(b, scripts),
  );
  const isFull = hasVerifiedFullCheckCommand(body, scripts);
  const isCombined = hasVerifiedCombinedFixCommand(body, scripts);

  if (isFormat && isLint) {
    return [{ capability: "format", capabilities: ["format", "lint"], scriptName: fixScript }];
  }
  if (isCombined) {
    // A `fix` body may itself combine formatter and linter invocations even when
    // the package.json has no separate `format`/`lint` scripts.
    return [{ capability: "format", capabilities: ["format", "lint"], scriptName: fixScript }];
  }
  if (isFormat && !isFull) {
    return [{ capability: "format", scriptName: fixScript }];
  }
  if (isLint && !isFull) {
    return [{ capability: "lint", scriptName: fixScript }];
  }
  if (isFull) {
    return [{ capability: "autofix", scriptName: fixScript }];
  }
  // Unverified fix script: do not create a task (never fall back to "typecheck"
  // to execute an unproven command).
  return [];
}

function createFallbackFormatMapping(
  formatScript: string,
  scripts: Record<string, string>,
): ScriptMapping | undefined {
  const body = expandScriptWithHooks(formatScript, scripts);
  const isVerified = body ? hasVerifiedFormattingCommand(body, scripts) : false;
  return isVerified ? { capability: "format", scriptName: formatScript } : undefined;
}

function createFallbackLintMapping(
  lintScript: string,
  scripts: Record<string, string>,
): ScriptMapping | undefined {
  const body = expandScriptWithHooks(lintScript, scripts);
  const isVerified = body ? hasVerifiedLintingCommand(body, scripts) : false;
  return isVerified ? { capability: "lint", scriptName: lintScript } : undefined;
}

function resolveFixlessTasks(
  formatScript: string | undefined,
  lintScript: string | undefined,
  scripts: Record<string, string>,
): ScriptMapping[] {
  const fallback: ScriptMapping[] = [];
  if (formatScript) {
    const mapping = createFallbackFormatMapping(formatScript, scripts);
    if (mapping) fallback.push(mapping);
  }
  if (lintScript) {
    const mapping = createFallbackLintMapping(lintScript, scripts);
    if (mapping) fallback.push(mapping);
  }
  return fallback;
}

function appendIndependentFixTasks(
  mappings: ScriptMapping[],
  scripts: Record<string, string>,
  fixScript: string,
  formatScript: string | undefined,
  lintScript: string | undefined,
): void {
  if (formatScript && shouldIncludeFormatWithFix(scripts, fixScript, formatScript)) {
    const mapping = createFallbackFormatMapping(formatScript, scripts);
    if (mapping) mappings.push(mapping);
  }
  if (lintScript && shouldIncludeLintWithFix(scripts, fixScript, lintScript)) {
    const mapping = createFallbackLintMapping(lintScript, scripts);
    if (mapping) mappings.push(mapping);
  }
}

function resolveVerifiedFixScript(scripts: Record<string, string>): string | undefined {
  const candidates = ["fix", "check:fix"];
  for (const name of candidates) {
    const body = expandScriptWithHooks(name, scripts);
    if (!body) continue;
    if (
      hasVerifiedFormattingCommand(body, scripts) ||
      hasVerifiedLintingCommand(body, scripts) ||
      hasVerifiedFullCheckCommand(body, scripts) ||
      hasVerifiedCombinedFixCommand(body, scripts)
    ) {
      return name;
    }
  }
  return undefined;
}

export function resolveFixScriptTasks(scripts: Record<string, string>): ScriptMapping[] {
  const fixScript = resolveVerifiedFixScript(scripts);
  const formatScript = resolveFormatScript(scripts);
  const lintScript = resolveLintScript(scripts);

  if (!fixScript) {
    return resolveFixlessTasks(formatScript, lintScript, scripts);
  }

  const fixBody = expandScriptWithHooks(fixScript, scripts) || scripts[fixScript] || "";
  const mappings = createFixScriptMappings(scripts, fixBody, fixScript, formatScript, lintScript);
  appendIndependentFixTasks(mappings, scripts, fixScript, formatScript, lintScript);
  return mappings;
}

export function resolveScriptTasks(scripts: Record<string, string>): ScriptMapping[] {
  return resolveFixScriptTasks(scripts);
}
