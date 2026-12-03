import path from "node:path";

import { parseToml, parseTomlFile } from "@/utils/toml";

import type { ParsedToml } from "./types";

export { parseToml, parseTomlFile };

export function readPyprojectToml(dir: string): ParsedToml | null {
  return parseTomlFile(path.join(dir, "pyproject.toml"));
}

export function readUvToml(dir: string): ParsedToml | null {
  return parseTomlFile(path.join(dir, "uv.toml"));
}
