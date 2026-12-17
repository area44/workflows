import fs from "node:fs";
import path from "node:path";

export function writeFile(baseDir: string, relPath: string, content = ""): string {
  const fullPath = path.join(baseDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
  return fullPath;
}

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
