import * as core from "@actions/core";
import * as exec from "@actions/exec";
import * as io from "@actions/io";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isMain } from "@/utils/is-main";

export interface ParsedCommand {
  command: string;
  args: string[];
}

/**
 * A single file's identity in the output directory, keyed by its path RELATIVE to the
 * output root. The content hash (SHA-256 of the file bytes) is what proves the build
 * actually produced new output; mtime/size alone can be spoofed by metadata-only
 * changes (e.g. `touch`), so content hash is the primary signal.
 */
export interface OutputDirEntry {
  /** SHA-256 hex of the file content. */
  contentHash: string;
  /** Byte size, kept as a cheap pre-check but not sufficient on its own. */
  size: number;
}

/** Filesystem operations used to snapshot the output directory; injectable for tests. */
export interface OutputDirFileSystem {
  readdir(dir: string): fs.Dirent[];
  readFile(filePath: string): Buffer;
  stat(filePath: string): fs.Stats;
}

const realOutputDirFileSystem: OutputDirFileSystem = {
  readdir: (dir) => fs.readdirSync(dir, { withFileTypes: true }),
  readFile: (filePath) => fs.readFileSync(filePath),
  stat: (filePath) => fs.statSync(filePath),
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Recursively snapshots every regular file under the output directory, keyed by its path
 * relative to the output root (forward-slash separated), with a SHA-256 content hash.
 *
 * Returns an empty map only when the output directory does not exist (ENOENT). Any other
 * problem — an unreadable directory or file, or a path that exists but is not a directory —
 * throws, so callers fail closed instead of treating an incomplete snapshot as "no change".
 * Symlinks are skipped (not build content we deploy); the directory itself is never deleted
 * or modified.
 */
export function captureOutputDirState(
  outputPath: string,
  cwd: string = process.cwd(),
  fileSystem: OutputDirFileSystem = realOutputDirFileSystem,
): Map<string, OutputDirEntry> {
  const targetDir = path.resolve(cwd, outputPath);
  const state = new Map<string, OutputDirEntry>();

  let targetStat: fs.Stats;
  try {
    targetStat = fileSystem.stat(targetDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return state;
    }
    throw new Error(
      `Unable to inspect build output directory '${outputPath}': ${errorMessage(error)}`,
    );
  }
  if (!targetStat.isDirectory()) {
    throw new Error(`Build output path '${outputPath}' exists but is not a directory.`);
  }

  const errors: string[] = [];
  const walk = (dir: string, relPrefix: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fileSystem.readdir(dir);
    } catch (error) {
      errors.push(`cannot list '${relPrefix || "."}': ${errorMessage(error)}`);
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        try {
          const fileStat = fileSystem.stat(full);
          state.set(rel, { contentHash: hashFileContent(fileSystem, full), size: fileStat.size });
        } catch (error) {
          errors.push(`cannot read '${rel}': ${errorMessage(error)}`);
        }
      }
      // Symlinks are intentionally skipped (not build content we deploy).
    }
  };
  walk(targetDir, "");

  if (errors.length > 0) {
    throw new Error(
      `Unable to fully inspect build output directory '${outputPath}': ${errors.join("; ")}`,
    );
  }
  return state;
}

/** Reads a file and returns a SHA-256 hex digest of its bytes. Throws on read failure. */
function hashFileContent(fileSystem: OutputDirFileSystem, fullPath: string): string {
  const content = fileSystem.readFile(fullPath);
  return crypto.createHash("sha256").update(content).digest("hex");
}

/**
 * Compares two recursive output-directory snapshots. Returns `true` when the set of
 * relative file paths AND their content hashes are identical, meaning the build produced
 * no new output content. Metadata-only changes (mtime, or rewriting identical bytes)
 * do NOT count as new output, so `touch` or an idempotent rebuild cannot bypass the
 * stale-artifact guard.
 */
export function outputDirStatesEqual(
  before: Map<string, OutputDirEntry>,
  after: Map<string, OutputDirEntry>,
): boolean {
  if (before.size !== after.size) {
    return false;
  }
  for (const [rel, entry] of before) {
    const other = after.get(rel);
    if (!other) {
      return false;
    }
    if (entry.contentHash !== other.contentHash) {
      return false;
    }
  }
  return true;
}

export async function resolveBuildCommandToParse(
  customCommand?: string,
  defaultCommand?: string,
  pm: string = "npm",
  isExecutableCheckAvailable: (cmd: string) => Promise<boolean> = async (cmd) =>
    Boolean(await io.which(cmd, false)),
): Promise<string> {
  const custom = customCommand?.trim();
  if (custom) {
    return custom;
  }

  const defaultCmd = defaultCommand?.trim();
  if (defaultCmd) {
    if (defaultCmd.startsWith("vp ")) {
      const preferredExec = "vp";
      const fallbackExec = "vpr";
      if (!(await isExecutableCheckAvailable(preferredExec))) {
        if (await isExecutableCheckAvailable(fallbackExec)) {
          core.info(
            `Primary Vite+ executable "${preferredExec}" unavailable. Falling back to "${fallbackExec}".`,
          );
          return defaultCmd.replace(/^vp\b/, fallbackExec);
        } else {
          throw new Error(
            `Primary Vite+ executable "${preferredExec}" and fallback executable "${fallbackExec}" are both unavailable in PATH.`,
          );
        }
      }
    }
    return defaultCmd;
  }

  return `${pm} run build`;
}

interface TokenizerState {
  currentToken: string;
  inDoubleQuote: boolean;
  inSingleQuote: boolean;
  escaped: boolean;
  wasQuoted: boolean;
}

function shouldEscapeBackslash(nextChar: string | undefined, inDoubleQuote: boolean): boolean {
  if (!nextChar) {
    return false;
  }
  if (nextChar === '"' || nextChar === "'" || nextChar === "\\") {
    return true;
  }
  return !inDoubleQuote && /\s/.test(nextChar);
}

function handleBackslash(nextChar: string | undefined, state: TokenizerState): TokenizerState {
  if (shouldEscapeBackslash(nextChar, state.inDoubleQuote)) {
    return { ...state, escaped: true };
  }
  return { ...state, currentToken: state.currentToken + "\\", escaped: false };
}

function handleWhitespace(state: TokenizerState, tokens: string[]): TokenizerState {
  if (state.currentToken.length > 0 || state.wasQuoted) {
    tokens.push(state.currentToken);
  }
  return { ...state, currentToken: "", escaped: false, wasQuoted: false };
}

function handleSingleQuoteState(char: string, state: TokenizerState): TokenizerState {
  if (char === "'") {
    return { ...state, inSingleQuote: false, escaped: false, wasQuoted: true };
  }
  return { ...state, currentToken: state.currentToken + char, escaped: false };
}

function processChar(
  char: string,
  nextChar: string | undefined,
  state: TokenizerState,
  tokens: string[],
): TokenizerState {
  if (state.escaped) {
    return { ...state, currentToken: state.currentToken + char, escaped: false };
  }

  if (state.inSingleQuote) {
    return handleSingleQuoteState(char, state);
  }

  if (char === "\\") {
    return handleBackslash(nextChar, state);
  }

  if (char === '"') {
    return { ...state, inDoubleQuote: !state.inDoubleQuote, escaped: false, wasQuoted: true };
  }

  if (char === "'") {
    return { ...state, inSingleQuote: !state.inSingleQuote, escaped: false, wasQuoted: true };
  }

  if (/\s/.test(char) && !state.inDoubleQuote) {
    return handleWhitespace(state, tokens);
  }

  return { ...state, currentToken: state.currentToken + char, escaped: false };
}

function tokenizeCommand(trimmed: string): string[] {
  const tokens: string[] = [];
  let state: TokenizerState = {
    currentToken: "",
    inDoubleQuote: false,
    inSingleQuote: false,
    escaped: false,
    wasQuoted: false,
  };

  for (let i = 0; i < trimmed.length; i++) {
    state = processChar(trimmed[i], trimmed[i + 1], state, tokens);
  }

  if (state.escaped) {
    state.currentToken += "\\";
  }

  if (state.inDoubleQuote || state.inSingleQuote) {
    throw new Error("Unterminated quote in build command string.");
  }

  if (state.currentToken.length > 0 || state.wasQuoted) {
    tokens.push(state.currentToken);
  }

  return tokens;
}

/**
 * Parses a command line string into an executable command and an array of arguments,
 * respecting single/double quotes and escaped characters, without using shell expansion.
 */
export function parseCommand(cmdStr: string): ParsedCommand {
  const trimmed = cmdStr.trim();
  if (!trimmed) {
    throw new Error("Build command string is empty.");
  }

  const tokens = tokenizeCommand(trimmed);

  if (tokens.length === 0 || !tokens[0]) {
    throw new Error("Failed to parse build command: no valid executable found.");
  }

  return {
    command: tokens[0],
    args: tokens.slice(1),
  };
}

export interface RunBuildCommandOptions {
  exitOnFailure?: boolean;
}

/**
 * Resolves and normalizes the build output path.
 * Trims whitespace and defaults empty or whitespace-only paths to "dist".
 */
export function resolveBuildOutputPath(outputPath?: string): string {
  if (!outputPath) {
    return "dist";
  }
  const trimmed = outputPath.trim();
  return trimmed || "dist";
}

export function validateBuildOutput(
  outputPath: string = process.env.BUILD_PATH || "dist",
  cwd: string = process.cwd(),
): string {
  const targetPath = resolveBuildOutputPath(outputPath);
  const targetDir = path.resolve(cwd, targetPath);

  if (!isPathWithinDirectory(targetDir, cwd)) {
    throw new Error(`Configured build output directory '${targetPath}' escapes project root.`);
  }

  let stat: fs.Stats;
  try {
    if (!fs.existsSync(targetDir)) {
      throw new Error(`Configured build output directory '${targetPath}' does not exist.`);
    }
    stat = fs.statSync(targetDir);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Configured build output")) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to access configured build output path '${targetPath}': ${msg}`);
  }

  if (!stat.isDirectory()) {
    throw new Error(`Configured build output path '${targetPath}' is not a directory.`);
  }

  let files: string[];
  try {
    files = fs.readdirSync(targetDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to read configured build output directory '${targetPath}': ${msg}`);
  }

  if (files.length === 0) {
    throw new Error(`Configured build output directory '${targetPath}' is empty.`);
  }

  return targetPath;
}

function isPathWithinDirectory(child: string, parent: string): boolean {
  const canonicalParent = fs.realpathSync(parent);

  // Try to resolve the canonical path of child. If it doesn't exist yet,
  // fall back to a lexical check (no symlink can exist on a nonexistent path).
  let canonicalChild: string;
  try {
    canonicalChild = fs.realpathSync(child);
  } catch {
    const relative = path.relative(canonicalParent, child);
    return !relative.startsWith("..") && !path.isAbsolute(relative);
  }

  const relative = path.relative(canonicalParent, canonicalChild);
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

function handleBuildFailure(message: string, exitCode: number, exitOnFailure: boolean): number {
  core.setFailed(message);
  const runnerTemp = process.env.RUNNER_TEMP;
  if (runnerTemp) {
    try {
      fs.writeFileSync(path.join(runnerTemp, "pages_build_error.log"), message, "utf8");
    } catch {
      // Ignore write errors in restricted or non-standard environments
    }
  }
  if (exitOnFailure) {
    process.exit(exitCode);
  }
  return exitCode;
}

async function executeParsedCommand(parsed: ParsedCommand): Promise<number> {
  core.info(`Executing build command: ${parsed.command}`);

  return await exec.exec(parsed.command, parsed.args, {
    ignoreReturnCode: true,
  });
}

export async function runBuildCommand(options?: RunBuildCommandOptions): Promise<number> {
  return runBuildCommandWithOutputDirFs(options, realOutputDirFileSystem);
}

async function prepareBuildCommand(
  pm: string,
  exitOnFailure: boolean,
): Promise<ParsedCommand | number> {
  let commandToParse: string;
  try {
    commandToParse = await resolveBuildCommandToParse(
      process.env.BUILD_COMMAND,
      process.env.DEFAULT_BUILD_COMMAND,
      pm,
    );
  } catch (err) {
    return handleBuildFailure(
      `Failed to resolve build command: ${errorMessage(err)}`,
      1,
      exitOnFailure,
    );
  }

  core.info("Preparing build command execution.");

  try {
    return parseCommand(commandToParse);
  } catch (err) {
    return handleBuildFailure(
      `Failed to parse build command: ${errorMessage(err)}`,
      1,
      exitOnFailure,
    );
  }
}

function snapshotBuildOutput(
  resolvedPath: string,
  phase: "before the build" | "after the build",
  fileSystem: OutputDirFileSystem,
  exitOnFailure: boolean,
): Map<string, OutputDirEntry> | number {
  try {
    return captureOutputDirState(resolvedPath, process.cwd(), fileSystem);
  } catch (err) {
    return handleBuildFailure(
      `Unable to fully inspect build output directory '${resolvedPath}' ${phase}: ${errorMessage(err)}. Refusing to redeploy stale artifacts.`,
      1,
      exitOnFailure,
    );
  }
}

function publishBuildOutput(resolvedPath: string, exitOnFailure: boolean): number {
  try {
    validateBuildOutput(resolvedPath);
    core.setOutput("path", resolvedPath);
    core.info(`Build output directory validation succeeded for '${resolvedPath}'.`);
    return 0;
  } catch (err) {
    handleBuildFailure(`Build output validation failed: ${errorMessage(err)}`, 1, exitOnFailure);
    return 1;
  }
}

export async function runBuildCommandWithOutputDirFs(
  options: RunBuildCommandOptions | undefined,
  fileSystem: OutputDirFileSystem,
): Promise<number> {
  const exitOnFailure = options?.exitOnFailure ?? true;
  const pm = process.env.PACKAGE_MANAGER || "npm";

  const prepared = await prepareBuildCommand(pm, exitOnFailure);
  if (typeof prepared === "number") return prepared;
  const parsed = prepared;

  // Resolve the output path and snapshot its state before the build runs, so we can detect
  // whether the build actually produced new output (stale-artifact protection).
  const resolvedPath = resolveBuildOutputPath(process.env.BUILD_PATH);

  const beforeBuildState = snapshotBuildOutput(
    resolvedPath,
    "before the build",
    fileSystem,
    exitOnFailure,
  );
  if (typeof beforeBuildState === "number") return beforeBuildState;

  let exitCode: number;
  try {
    exitCode = await executeParsedCommand(parsed);
  } catch (err) {
    return handleBuildFailure(
      `Failed to execute build command: ${errorMessage(err)}`,
      1,
      exitOnFailure,
    );
  }
  if (exitCode !== 0) {
    return handleBuildFailure(
      `Build command execution failed with exit code ${exitCode}.`,
      exitCode,
      exitOnFailure,
    );
  }

  // Stale-artifact protection: compare the output directory state before and after the build.
  // If nothing changed, or the directory could not be fully inspected, fail closed instead of
  // redeploying stale/unknown artifacts.
  const afterBuildState = snapshotBuildOutput(
    resolvedPath,
    "after the build",
    fileSystem,
    exitOnFailure,
  );
  if (typeof afterBuildState === "number") return afterBuildState;

  if (outputDirStatesEqual(beforeBuildState, afterBuildState)) {
    return handleBuildFailure(
      `Build command succeeded but produced no new output in '${resolvedPath}'. Refusing to redeploy stale artifacts.`,
      1,
      exitOnFailure,
    );
  }

  return publishBuildOutput(resolvedPath, exitOnFailure);
}

if (process.env.NODE_ENV !== "test" && isMain(import.meta.url)) {
  if (process.argv.includes("--validate-only")) {
    try {
      const resolvedPath = validateBuildOutput();
      core.setOutput("path", resolvedPath);
      core.info(`Build output directory validation succeeded for '${resolvedPath}'.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      core.setFailed(msg);
      process.exit(1);
    }
  } else {
    runBuildCommand().catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      core.setFailed(`Unhandled error during build command execution: ${msg}`);
      process.exit(1);
    });
  }
}
