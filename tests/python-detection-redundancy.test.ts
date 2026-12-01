import * as exec from "@actions/exec";
import * as io from "@actions/io";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@actions/core");
vi.mock("@actions/exec");
vi.mock("@actions/io");

import { run } from "@/autofix/index";

describe("Python environment detection redundancy (single autofix run)", () => {
  const originalEnv = { ...process.env };
  const originalCwd = process.cwd();
  let tempDir: string;
  let readdirSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.mocked(exec.exec).mockResolvedValue(0);
    vi.spyOn(io, "which").mockImplementation(async (bin: string) => {
      if (["npm", "pnpm", "bun", "pip", "uv", "ruff"].includes(bin)) {
        return `/usr/bin/${bin}`;
      }
      return "";
    });
    process.env = { ...originalEnv };
    process.env.PACKAGE_MANAGER = "npm";
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "python-redundancy-"));
    readdirSpy = vi.spyOn(fs, "readdirSync");
  });

  afterEach(() => {
    process.chdir(originalCwd);
    process.env = { ...originalEnv };
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("walks the project directory twice via hasPythonSource in a single run()", async () => {
    fs.writeFileSync(path.join(tempDir, "app.py"), "print('hello')\n");
    fs.writeFileSync(
      path.join(tempDir, "pyproject.toml"),
      '[project]\nname = "py-app"\nversion = "0.1.0"\n',
    );
    process.chdir(tempDir);

    await run();

    // After the fix each detection runs once per run(): buildProjectContext owns
    // the single source/housekeeping inspection and threads it downstream, so
    // readdirSync runs once on the project dir.
    const projectDirCalls = readdirSpy.mock.calls.filter(
      (call: unknown[]) => String(call[0]) === tempDir,
    );
    expect(projectDirCalls.length).toBe(1);
  });
});
