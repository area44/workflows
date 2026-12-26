import fs from "node:fs";
import path from "node:path";

/**
 * Safely write a file into a workspace, creating parent directories.
 * Throws when the resolved path escapes the workspace root (path traversal).
 */
export function writeFile(baseDir: string, relPath: string, content = ""): string {
  const root = path.resolve(baseDir);
  const filePath = path.resolve(root, relPath);
  if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Scenario file path escapes project root: ${relPath}`);
  }
  const parent = path.dirname(filePath);
  if (!fs.existsSync(parent)) {
    fs.mkdirSync(parent, { recursive: true });
  }
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

/**
 * Write a `package.json` into a workspace directory, deriving `name` from the
 * relative directory when not supplied.
 */
export function writePkg(
  baseDir: string,
  relDir: string,
  extra: Record<string, unknown> = {},
): string {
  return writeFile(
    baseDir,
    path.join(relDir, "package.json"),
    JSON.stringify({ name: path.basename(relDir) || "root", ...extra }),
  );
}
