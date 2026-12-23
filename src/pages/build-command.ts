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
 * output root, with a SHA-256 content hash. Snapshots verify the build produced a fully
 * readable, non-empty output tree; hashes (not mtime/size) keep metadata-only changes from
 * looking like content changes when snapshots are compared.
 */
export interface OutputDirEntry {
  /** SHA-256 hex of the file content. */
  contentHash: string;
  /** Byte size, kept as a cheap pre-check but not sufficient on its own. */
  size: number;
}

/**
 * Filesystem operations used to inspect and move the output directory; injectable for tests.
 * `rename`/`remove` support building against a clean output directory (the previous output is
 * moved aside and restored if the build fails or produces nothing deployable).
 */
export interface OutputDirFileSystem {
  readdir(dir: string): fs.Dirent[];
  readFile(filePath: string): Buffer;
  stat(filePath: string): fs.Stats;
  lstat(filePath: string): fs.Stats;
  realpath(filePath: string): string;
  rename(oldPath: string, newPath: string): void;
  remove(filePath: string): void;
  mkdir(dir: string): void;
}

const realOutputDirFileSystem: OutputDirFileSystem = {
  readdir: (dir) => fs.readdirSync(dir, { withFileTypes: true }),
  readFile: (filePath) => fs.readFileSync(filePath),
  stat: (filePath) => fs.statSync(filePath),
  lstat: (filePath) => fs.lstatSync(filePath),
  realpath: (filePath) => fs.realpathSync(filePath),
  rename: (oldPath, newPath) => fs.renameSync(oldPath, newPath),
  remove: (filePath) => fs.rmSync(filePath, { recursive: true, force: true }),
  mkdir: (dir) => fs.mkdirSync(dir, { recursive: true }),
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

/**
 * Validates the output path before anything is moved or recreated. Rejects paths that escape
 * the project root (including through symlinks) and refuses to replace a symlink at the output
 * path itself, so a previous output is never silently swapped for a new directory. Returns
 * whether an output directory currently exists at the path.
 */
function assertOutputPathIsSafe(resolvedPath: string, fileSystem: OutputDirFileSystem): boolean {
  const cwd = process.cwd();
  const projectRoot = fileSystem.realpath(cwd);
  const targetDir = path.resolve(cwd, resolvedPath);

  const lexicalRelative = path.relative(cwd, targetDir);
  if (lexicalRelative.startsWith("..") || path.isAbsolute(lexicalRelative)) {
    throw new Error(`Configured build output directory '${resolvedPath}' escapes project root.`);
  }

  let targetStat: fs.Stats | undefined;
  try {
    targetStat = fileSystem.lstat(targetDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(
        `Unable to inspect build output path '${resolvedPath}': ${errorMessage(err)}`,
      );
    }
  }

  // Never replace a symlink at the output path itself, even if it points inside the project:
  // moving it aside and recreating a directory would silently change what the path means.
  if (targetStat?.isSymbolicLink()) {
    throw new Error(`Build output path '${resolvedPath}' is a symbolic link; refusing to move it.`);
  }

  // Canonicalize the nearest existing ancestor. This catches symlinks in parent components
  // before any rename/mkdir.
  let existing = targetDir;
  for (;;) {
    try {
      fileSystem.lstat(existing);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error(
          `Unable to inspect build output path '${resolvedPath}': ${errorMessage(err)}`,
        );
      }
      const parent = path.dirname(existing);
      if (parent === existing) {
        throw new Error(`Unable to resolve build output path '${resolvedPath}'.`);
      }
      existing = parent;
    }
  }

  const canonicalExisting = fileSystem.realpath(existing);
  const canonicalRelative = path.relative(projectRoot, canonicalExisting);
  if (canonicalRelative.startsWith("..") || path.isAbsolute(canonicalRelative)) {
    throw new Error(`Configured build output directory '${resolvedPath}' escapes project root.`);
  }

  if (targetStat && !targetStat.isDirectory()) {
    throw new Error(`Build output path '${resolvedPath}' exists but is not a directory.`);
  }

  return targetStat !== undefined;
}

/**
 * Moves the current output directory aside so the build starts from a clean state.
 * Returns the backup path, or undefined when there was no previous output directory.
 * All containment/symlink checks happen before the first filesystem mutation. If recreating
 * the output directory fails, the previous output is restored; if that rollback also fails,
 * the thrown error includes both failures and the backup location.
 */
function prepareCleanOutputDir(
  resolvedPath: string,
  fileSystem: OutputDirFileSystem,
): string | undefined {
  if (!assertOutputPathIsSafe(resolvedPath, fileSystem)) return undefined;

  const backupPath = path.join(
    path.dirname(resolvedPath),
    `.${path.basename(resolvedPath)}.before-${process.pid}-${Date.now()}`,
  );
  fileSystem.rename(resolvedPath, backupPath);

  try {
    // Recreate an empty output directory so build commands that expect the path to exist
    // still work; it contains no stale content from the previous build.
    fileSystem.mkdir(resolvedPath);
  } catch (err) {
    try {
      fileSystem.rename(backupPath, resolvedPath);
    } catch (rollbackErr) {
      throw new Error(
        `Unable to recreate build output directory '${resolvedPath}': ${errorMessage(err)}. ` +
          `Unable to restore the previous build output directory '${resolvedPath}': ${errorMessage(rollbackErr)}. ` +
          `The previous output may still be present at '${backupPath}'.`,
      );
    }
    throw err;
  }

  return backupPath;
}

/**
 * Puts the previous output back after a failed/empty build, discarding any partial output the
 * build produced. If there was no previous output there is nothing to restore.
 */
function restorePreviousOutput(
  resolvedPath: string,
  backupPath: string | undefined,
  fileSystem: OutputDirFileSystem,
): void {
  if (backupPath === undefined) return;
  try {
    fileSystem.remove(resolvedPath);
    fileSystem.rename(backupPath, resolvedPath);
  } catch (err) {
    core.warning(
      `Unable to restore the previous build output directory '${resolvedPath}': ${errorMessage(err)}`,
    );
  }
}

/** Removes the moved-aside previous output after a successful build. */
function discardPreviousOutput(
  backupPath: string | undefined,
  fileSystem: OutputDirFileSystem,
): void {
  if (backupPath === undefined) return;
  try {
    fileSystem.remove(backupPath);
  } catch (err) {
    core.warning(
      `Unable to remove the previous build output directory '${backupPath}': ${errorMessage(err)}`,
    );
  }
}

function validateAndPublish(resolvedPath: string): { ok: true } | { ok: false; message: string } {
  try {
    validateBuildOutput(resolvedPath);
    core.setOutput("path", resolvedPath);
    core.info(`Build output directory validation succeeded for '${resolvedPath}'.`);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: `Build output validation failed: ${errorMessage(err)}` };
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

  const resolvedPath = resolveBuildOutputPath(process.env.BUILD_PATH);

  let backupPath: string | undefined;
  let buildSucceeded = false;
  let outputRestored = false;

  const restoreOutput = (): void => {
    if (outputRestored) return;
    restorePreviousOutput(resolvedPath, backupPath, fileSystem);
    outputRestored = true;
  };

  try {
    try {
      backupPath = prepareCleanOutputDir(resolvedPath, fileSystem);
    } catch (err) {
      restoreOutput();
      return handleBuildFailure(
        `Unable to prepare a clean build output directory '${resolvedPath}': ${errorMessage(err)}. Refusing to redeploy stale artifacts.`,
        1,
        exitOnFailure,
      );
    }

    // Build against a clean output directory. The previous output is restored if the build
    // fails or produces nothing deployable, so stale/partial artifacts are never published.
    // Content hashes alone cannot distinguish "rebuilt byte-identical output" from "the build
    // produced nothing", which is why the output directory is cleaned before building.
    let exitCode: number;
    try {
      exitCode = await executeParsedCommand(parsed);
    } catch (err) {
      restoreOutput();
      return handleBuildFailure(
        `Failed to execute build command: ${errorMessage(err)}`,
        1,
        exitOnFailure,
      );
    }

    if (exitCode !== 0) {
      restoreOutput();
      return handleBuildFailure(
        `Build command execution failed with exit code ${exitCode}.`,
        exitCode,
        exitOnFailure,
      );
    }

    let afterBuildState: Map<string, OutputDirEntry>;
    try {
      afterBuildState = captureOutputDirState(resolvedPath, process.cwd(), fileSystem);
    } catch (err) {
      restoreOutput();
      return handleBuildFailure(
        `Unable to fully inspect build output directory '${resolvedPath}' after the build: ${errorMessage(err)}. Refusing to redeploy stale artifacts.`,
        1,
        exitOnFailure,
      );
    }

    if (afterBuildState.size === 0) {
      restoreOutput();
      return handleBuildFailure(
        `Build command succeeded but produced no output in '${resolvedPath}'. Refusing to redeploy stale artifacts.`,
        1,
        exitOnFailure,
      );
    }

    const published = validateAndPublish(resolvedPath);
    if (!published.ok) {
      restoreOutput();
      return handleBuildFailure(published.message, 1, exitOnFailure);
    }

    buildSucceeded = true;
    discardPreviousOutput(backupPath, fileSystem);
    return 0;
  } finally {
    // Restore the previous output unless the new build was validated and published. The
    // explicit restore above also runs before handleBuildFailure exits when exitOnFailure
    // is true; this is the safety net for unexpected throws.
    if (!buildSucceeded) restoreOutput();
  }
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
