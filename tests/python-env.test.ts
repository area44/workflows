import { createConsumerProject } from "@tests/helpers/consumer-project/index";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@actions/core");

import {
  detectPythonPackageManager,
  findPythonProjectContext,
  hasPythonSource,
  parseToml,
  PYTHON_PACKAGE_MANAGER_PRIORITY,
  resolvePythonEnvironment,
  stripTomlStringsAndComments,
  DEFAULT_EXCLUDED_DIRS,
  type ParsedTomlSuccess,
  type ParsedTomlError,
} from "@/python-env";
import { isWorkspaceMember } from "@/python-env/uv-workspace";
import { isWithin } from "@/utils/directory";

describe("Python Package Manager Detection", () => {
  const fixturesDir = os.tmpdir();

  describe("parseToml() and Standard TOML Parsing", () => {
    describe("Valid TOML constructs", () => {
      it("should parse a basic [project] table", () => {
        const content = '[project]\nname = "package"\nversion = "1.0.0"\n';
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect(res.data.project).toEqual({
          name: "package",
          version: "1.0.0",
        });
      });

      it("should parse a [build-system] table", () => {
        const content =
          '[build-system]\nrequires = ["flit_core>=3.2,<4"]\nbuild-backend = "flit_core.buildapi"\n';
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect(res.data["build-system"]).toEqual({
          requires: ["flit_core>=3.2,<4"],
          "build-backend": "flit_core.buildapi",
        });
      });

      it("should parse a [tool.uv] table", () => {
        const content = '[tool.uv]\ndev-dependencies = ["pytest>=7.0.0"]\n';
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect(res.data.tool).toEqual({
          uv: {
            "dev-dependencies": ["pytest>=7.0.0"],
          },
        });
      });

      it("should parse a valid [[tool.uv.index]] array table", () => {
        const content =
          '[[tool.uv.index]]\nname = "custom"\nurl = "https://pypi.example.com/simple"\n';
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect(res.data.tool).toEqual({
          uv: {
            index: [
              {
                name: "custom",
                url: "https://pypi.example.com/simple",
              },
            ],
          },
        });
      });

      it("should parse multiple array-table entries", () => {
        const content = `
[[tool.uv.index]]
name = "first"
url = "https://first.example.com"

[[tool.uv.index]]
name = "second"
url = "https://second.example.com"
`;
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect(res.data.tool).toEqual({
          uv: {
            index: [
              { name: "first", url: "https://first.example.com" },
              { name: "second", url: "https://second.example.com" },
            ],
          },
        });
      });

      it("should parse nested tables and dotted keys", () => {
        const content = `
[tool.uv]
dev-dependencies = ["ruff==0.4.2"]

[tool.uv.sources]
foo = { path = "pkgs/foo" }
`;
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        const tool = res.data.tool as Record<string, unknown>;
        const uv = tool.uv as Record<string, unknown>;
        expect(uv.sources).toEqual({ foo: { path: "pkgs/foo" } });
        expect(uv["dev-dependencies"]).toEqual(["ruff==0.4.2"]);
      });

      it("should parse comments following values", () => {
        const content =
          '[project]\nname = "demo" # inline comment\nversion = "0.1.0" # version comment\n';
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect(res.data.project).toEqual({
          name: "demo",
          version: "0.1.0",
        });
      });

      it("should handle # inside basic and literal strings without treating it as a comment", () => {
        const content = `
[project]
name = "app#1"
description = 'hash # inside literal string'
url = "https://example.com/path#section"
`;
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect(res.data.project).toEqual({
          name: "app#1",
          description: "hash # inside literal string",
          url: "https://example.com/path#section",
        });
      });

      it("should parse multiline basic and literal strings", () => {
        const content = `
[project]
readme = """
# Header
This is a multiline
basic string with # character.
"""
license-text = '''
Copyright (c) 2026
All rights reserved # comment inside literal
'''
`;
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        const project = res.data.project as Record<string, unknown>;
        expect(project.readme).toContain("# Header");
        expect(project["license-text"]).toContain("Copyright (c) 2026");
      });

      it("should parse escaped quotation marks and backslashes in basic strings", () => {
        const content = `
[project]
escaped = "quoted \\"hello\\" and backslash \\\\ path"
`;
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect((res.data.project as Record<string, unknown>).escaped).toBe(
          'quoted "hello" and backslash \\ path',
        );
      });

      it("should parse valid arrays and inline tables", () => {
        const content = `
[project]
dependencies = ["a", "b", "c"]
authors = [{ name = "Alice", email = "alice@example.com" }]
`;
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect(res.data.project).toEqual({
          dependencies: ["a", "b", "c"],
          authors: [{ name: "Alice", email: "alice@example.com" }],
        });
      });

      it("should parse empty optional tables", () => {
        const content = "[project]\n[build-system]\n[tool.uv]\n";
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect(res.data.project).toEqual({});
        expect(res.data["build-system"]).toEqual({});
        expect(res.data.tool).toEqual({ uv: {} });
      });
    });

    describe("Invalid TOML syntax rejection", () => {
      it("should reject unterminated basic strings", () => {
        const content = '[project]\nname = "unterminated\n';
        const res = parseToml(content) as ParsedTomlError;
        expect(res.success).toBe(false);
        expect(res.error).toBeInstanceOf(Error);
      });

      it("should reject unclosed arrays", () => {
        const content = '[project]\ndependencies = ["a", "b"\n';
        const res = parseToml(content);
        expect(res.success).toBe(false);
      });

      it("should reject unclosed inline tables", () => {
        const content = '[project]\nauthor = { name = "Alice"\n';
        const res = parseToml(content);
        expect(res.success).toBe(false);
      });

      it("should reject invalid table headers", () => {
        const content = "[project\nname = 'invalid'\n";
        const res = parseToml(content);
        expect(res.success).toBe(false);
      });

      it("should reject duplicate keys prohibited by TOML specification", () => {
        const content = '[project]\nname = "first"\nname = "second"\n';
        const res = parseToml(content);
        expect(res.success).toBe(false);
      });

      it("should reject invalid key-value syntax", () => {
        const content = '[project]\nname == "invalid"\n';
        const res = parseToml(content);
        expect(res.success).toBe(false);
      });

      it("should reject malformed multiline strings", () => {
        const content = '[project]\nreadme = """unclosed multiline string\n';
        const res = parseToml(content);
        expect(res.success).toBe(false);
      });
    });

    describe("Integration & Invariant Regression Tests", () => {
      it("should strip comments and string contents correctly in stripTomlStringsAndComments", () => {
        const content = `
# [project]
[tool.uv]
description = """
[project]
name = "string-content"
"""
notes = '''
[project]
'''
key = " [project] "
lit = ' [project] '
`;
        const stripped = stripTomlStringsAndComments(content);
        expect(stripped).not.toContain("[project]");
        expect(stripped).toContain("[tool.uv]");
      });

      it("should correctly handle escaped quotation marks and backslashes in multiline basic strings during stripping", () => {
        const content = `
[tool.uv]
description = """
Escaped quote \\""" inside multiline string
Fake header:
[project]
[build-system]
Escaped backslash before quote \\\\
"""
# Real header after string closes:
[project]
name = "real-app"
`;
        const res = parseToml(content);
        expect(res.success).toBe(true);

        const stripped = stripTomlStringsAndComments(content);
        expect(stripped.indexOf("[project]")).toBe(stripped.lastIndexOf("[project]"));
        expect(stripped).not.toContain("[build-system]");
        expect(stripped).toContain("[project]");
      });

      it("should not falsely treat commented-out table headers as active tables", () => {
        const content = `
# [project]
# name = "commented"
[tool.uv]
dev-dependencies = ["pytest"]
`;
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect(res.data.project).toBeUndefined();
        expect(res.data.tool).toEqual({ uv: { "dev-dependencies": ["pytest"] } });
      });

      it("should not falsely extract table headers from multiline string values", () => {
        const content = `
[tool.uv]
description = """
[project]
name = "string-content"
[build-system]
"""
`;
        const res = parseToml(content) as ParsedTomlSuccess;
        expect(res.success).toBe(true);
        expect(res.data.project).toBeUndefined();
        expect(res.data["build-system"]).toBeUndefined();
        expect((res.data.tool as Record<string, unknown>).uv).toBeDefined();
      });

      it("should classify pyproject.toml as standalone pip when [project] header appears only inside a multiline string", () => {
        const tempDir = path.join(fixturesDir, "project-in-multiline-str-temp");
        fs.mkdirSync(tempDir, { recursive: true });
        fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
        fs.writeFileSync(
          path.join(tempDir, "pyproject.toml"),
          `[tool.uv]
description = """
[project]
name = "fake"
"""

[project.optional-dependencies]
dev = ["pytest"]
`,
        );

        try {
          const pmInfo = detectPythonPackageManager(tempDir);
          expect(pmInfo).not.toBeNull();
          expect(pmInfo?.name).toBe("pip");
          expect(pmInfo?.isStandalone).toBe(true);
        } finally {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      });

      it("should successfully parse [[tool.uv.index]] configuration into structured object", () => {
        const tempDir = path.join(fixturesDir, "uv-index-temp");
        fs.mkdirSync(tempDir, { recursive: true });
        fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
        fs.writeFileSync(
          path.join(tempDir, "pyproject.toml"),
          '[[tool.uv.index]]\nname = "internal"\nurl = "https://pypi.org/simple"\n',
        );

        try {
          const pmInfo = detectPythonPackageManager(tempDir);
          expect(pmInfo).not.toBeNull();
          expect(pmInfo?.name).toBe("pip");
          expect(pmInfo?.isStandalone).toBe(true);
        } finally {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      });
    });
  });

  describe("UV Configuration Table Type Validation Regression Tests", () => {
    it("should not trigger UV detection when tool.uv is represented as a string", () => {
      const tempDir = path.join(fixturesDir, "tool-uv-string-temp");
      fs.mkdirSync(tempDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
      fs.writeFileSync(path.join(tempDir, "pyproject.toml"), '[tool]\nuv = "example"\n');

      try {
        const pmInfo = detectPythonPackageManager(tempDir);
        expect(pmInfo).not.toBeNull();
        expect(pmInfo?.name).toBe("pip");
        expect(pmInfo?.isStandalone).toBe(true);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should not leak parent root uv.toml to an independent child project with its own pyproject.toml", () => {
      const tempDir = path.join(fixturesDir, "parent-uv-toml-leak-temp");
      const childDir = path.join(tempDir, "tools/standalone");
      fs.mkdirSync(childDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, ".git"), "");
      fs.writeFileSync(
        path.join(tempDir, "uv.toml"),
        "[pip]\nindex-url = 'https://root.pypi.org'\n",
      );
      fs.writeFileSync(
        path.join(childDir, "pyproject.toml"),
        "[project]\nname = 'standalone-pkg'\nversion = '0.1.0'\n",
      );
      fs.writeFileSync(path.join(childDir, "tool.py"), "print('standalone')\n");

      try {
        const pmInfo = detectPythonPackageManager(childDir);
        expect(pmInfo?.name).toBe("pip");
        expect(pmInfo?.configFile).toBe("pyproject.toml");
        expect(pmInfo?.installCommands).toEqual([
          { executable: "pip", args: ["install", "-e", "."] },
        ]);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should resolve uv with requirements.txt when uv.toml and requirements.txt exist without pyproject.toml", () => {
      const tempDir = path.join(fixturesDir, "uv-toml-reqs-temp");
      fs.mkdirSync(tempDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
      fs.writeFileSync(
        path.join(tempDir, "uv.toml"),
        "[pip]\nindex-url = 'https://pypi.org/simple'\n",
      );
      fs.writeFileSync(path.join(tempDir, "requirements.txt"), "requests==2.31.0\n");

      try {
        const pmInfo = detectPythonPackageManager(tempDir);
        expect(pmInfo).toEqual({
          name: "uv",
          configFile: "uv.toml",
          installCommands: [
            { executable: "uv", args: ["pip", "install", "-r", "requirements.txt"] },
          ],
          execPrefix: "uv run",
        });
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should handle malformed uv.toml safely without crashing", () => {
      const tempDir = path.join(fixturesDir, "malformed-uv-toml-temp");
      fs.mkdirSync(tempDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
      fs.writeFileSync(path.join(tempDir, "uv.toml"), "[pip\nindex-url = 'broken'\n");

      try {
        const pmInfo = detectPythonPackageManager(tempDir);
        expect(pmInfo?.name).toBe("pip");
        expect(pmInfo?.isStandalone).toBe(true);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should throw actionable error when uv.lock is combined with uv.toml without valid pyproject.toml", () => {
      const tempDir = path.join(fixturesDir, "uv-lock-uv-toml-orphaned-temp");
      fs.mkdirSync(tempDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, "main.py"), "print('hello')\n");
      fs.writeFileSync(path.join(tempDir, "uv.lock"), "version = 1\n");
      fs.writeFileSync(
        path.join(tempDir, "uv.toml"),
        "[pip]\nindex-url = 'https://pypi.org/simple'\n",
      );

      try {
        expect(() => detectPythonPackageManager(tempDir)).toThrow(
          "Invalid Python project configuration: 'uv.lock' was detected without a valid 'pyproject.toml' project or workspace configuration ('[project]', '[build-system]', or '[tool.uv.workspace]'). 'uv sync' requires a valid 'pyproject.toml' file.",
        );
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should ensure independent child project isolates package manager and lockfiles from parent workspace", () => {
      const tempDir = path.join(fixturesDir, "workspace-vs-independent-isolation-temp");
      const memberDir = path.join(tempDir, "packages/sub");
      const independentDir = path.join(tempDir, "tools/standalone");

      fs.mkdirSync(memberDir, { recursive: true });
      fs.mkdirSync(independentDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, ".git"), "");

      // Workspace Root
      fs.writeFileSync(
        path.join(tempDir, "pyproject.toml"),
        "[project]\nrequires-python = '>=3.11'\n\n[tool.uv.workspace]\nmembers = ['packages/*']\n\n[dependency-groups]\ndev = ['ruff==0.4.2']\n",
      );
      fs.writeFileSync(
        path.join(tempDir, "uv.lock"),
        'version = 1\n\n[[package]]\nname = "ruff"\nversion = "0.4.2"\n',
      );

      // Workspace Member
      fs.writeFileSync(
        path.join(memberDir, "pyproject.toml"),
        "[project]\nname = 'sub'\nversion = '0.1.0'\n",
      );
      fs.writeFileSync(path.join(memberDir, "sub.py"), "print('sub')\n");

      // Independent Child
      fs.writeFileSync(
        path.join(independentDir, "pyproject.toml"),
        "[project]\nname = 'standalone-tool'\nversion = '0.1.0'\ndependencies = ['requests']\n",
      );
      fs.writeFileSync(path.join(independentDir, "tool.py"), "print('tool')\n");

      try {
        const memberEnv = resolvePythonEnvironment(memberDir);
        expect(memberEnv.packageManager?.name).toBe("uv");
        expect(memberEnv.packageManager?.lockfile).toBe("uv.lock");

        const independentEnv = resolvePythonEnvironment(independentDir);
        expect(independentEnv.packageManager?.name).toBe("pip");
        expect(independentEnv.packageManager?.lockfile).toBeUndefined();
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should respect workspace exclude patterns and not assign workspace lockfile to excluded packages", () => {
      const tempDir = path.join(fixturesDir, "uv-workspace-exclude-temp");
      const memberDir = path.join(tempDir, "packages/included");
      const excludedDir = path.join(tempDir, "packages/excluded");
      fs.mkdirSync(memberDir, { recursive: true });
      fs.mkdirSync(excludedDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, ".git"), "");
      fs.writeFileSync(
        path.join(tempDir, "pyproject.toml"),
        "[tool.uv.workspace]\nmembers = ['packages/*']\nexclude = ['packages/excluded']\n",
      );
      fs.writeFileSync(path.join(tempDir, "uv.lock"), "version = 1\n");
      fs.writeFileSync(path.join(memberDir, "mem.py"), "print('mem')\n");
      fs.writeFileSync(
        path.join(memberDir, "pyproject.toml"),
        "[project]\nname = 'included-pkg'\nversion = '0.1.0'\n",
      );
      fs.writeFileSync(path.join(excludedDir, "ex.py"), "print('ex')\n");
      fs.writeFileSync(
        path.join(excludedDir, "pyproject.toml"),
        "[project]\nname = 'excluded-pkg'\nversion = '0.1.0'\n",
      );

      try {
        const memberPmInfo = detectPythonPackageManager(memberDir);
        expect(memberPmInfo?.name).toBe("uv");
        expect(memberPmInfo?.lockfile).toBe("uv.lock");

        const excludedPmInfo = detectPythonPackageManager(excludedDir);
        expect(excludedPmInfo?.name).toBe("pip");
        expect(excludedPmInfo?.lockfile).toBeUndefined();
      } finally {
        fs.rmSync(tempDir, { recursive: true });
      }
    });

    it("exclude pattern takes priority when package matches both members and exclude", () => {
      const tempDir = path.join(fixturesDir, "uv-workspace-exclude-priority-temp");
      const memberDir = path.join(tempDir, "packages/alpha");
      const excludedDir = path.join(tempDir, "packages/beta");
      fs.mkdirSync(memberDir, { recursive: true });
      fs.mkdirSync(excludedDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, ".git"), "");
      fs.writeFileSync(
        path.join(tempDir, "pyproject.toml"),
        "[tool.uv.workspace]\nmembers = ['packages/*']\nexclude = ['packages/beta']\n",
      );
      fs.writeFileSync(path.join(tempDir, "uv.lock"), "version = 1\n");
      fs.writeFileSync(path.join(memberDir, "mem.py"), "print('mem')\n");
      fs.writeFileSync(
        path.join(memberDir, "pyproject.toml"),
        "[project]\nname = 'included-pkg'\nversion = '0.1.0'\n",
      );
      fs.writeFileSync(path.join(excludedDir, "ex.py"), "print('ex')\n");
      fs.writeFileSync(
        path.join(excludedDir, "pyproject.toml"),
        "[project]\nname = 'excluded-pkg'\nversion = '0.1.0'\n",
      );

      try {
        const memberPmInfo = detectPythonPackageManager(memberDir);
        expect(memberPmInfo?.name).toBe("uv");
        expect(memberPmInfo?.lockfile).toBe("uv.lock");

        const excludedPmInfo = detectPythonPackageManager(excludedDir);
        expect(excludedPmInfo?.name).toBe("pip");
        expect(excludedPmInfo?.lockfile).toBeUndefined();
      } finally {
        fs.rmSync(tempDir, { recursive: true });
      }
    });

    it("matches nested member glob packages/**/tools", () => {
      const tempDir = path.join(fixturesDir, "uv-workspace-nested-temp");
      const nestedDir = path.join(tempDir, "packages/app/tools");
      fs.mkdirSync(nestedDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, ".git"), "");
      fs.writeFileSync(
        path.join(tempDir, "pyproject.toml"),
        "[tool.uv.workspace]\nmembers = ['packages/**/tools']\n",
      );
      fs.writeFileSync(path.join(tempDir, "uv.lock"), "version = 1\n");
      fs.writeFileSync(path.join(nestedDir, "t.py"), "print('t')\n");
      fs.writeFileSync(
        path.join(nestedDir, "pyproject.toml"),
        "[project]\nname = 'tools-pkg'\nversion = '0.1.0'\n",
      );

      try {
        const nestedPmInfo = detectPythonPackageManager(nestedDir);
        expect(nestedPmInfo?.name).toBe("uv");
        expect(nestedPmInfo?.lockfile).toBe("uv.lock");
      } finally {
        fs.rmSync(tempDir, { recursive: true });
      }
    });

    it("matches character-class member glob packages/[ab]eta", () => {
      const tempDir = path.join(fixturesDir, "uv-workspace-charclass-temp");
      const aetaDir = path.join(tempDir, "packages/aeta");
      const betaDir = path.join(tempDir, "packages/beta");
      const gammaDir = path.join(tempDir, "packages/gamma");
      fs.mkdirSync(aetaDir, { recursive: true });
      fs.mkdirSync(betaDir, { recursive: true });
      fs.mkdirSync(gammaDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, ".git"), "");
      fs.writeFileSync(
        path.join(tempDir, "pyproject.toml"),
        "[tool.uv.workspace]\nmembers = ['packages/[ab]eta']\n",
      );
      fs.writeFileSync(path.join(tempDir, "uv.lock"), "version = 1\n");
      fs.writeFileSync(path.join(aetaDir, "a.py"), "print('a')\n");
      fs.writeFileSync(
        path.join(aetaDir, "pyproject.toml"),
        "[project]\nname = 'aeta-pkg'\nversion = '0.1.0'\n",
      );
      fs.writeFileSync(path.join(betaDir, "b.py"), "print('b')\n");
      fs.writeFileSync(
        path.join(betaDir, "pyproject.toml"),
        "[project]\nname = 'beta-pkg'\nversion = '0.1.0'\n",
      );
      fs.writeFileSync(path.join(gammaDir, "g.py"), "print('g')\n");
      fs.writeFileSync(
        path.join(gammaDir, "pyproject.toml"),
        "[project]\nname = 'gamma-pkg'\nversion = '0.1.0'\n",
      );

      try {
        const aetaPmInfo = detectPythonPackageManager(aetaDir);
        expect(aetaPmInfo?.name).toBe("uv");
        expect(aetaPmInfo?.lockfile).toBe("uv.lock");

        const betaPmInfo = detectPythonPackageManager(betaDir);
        expect(betaPmInfo?.name).toBe("uv");
        expect(betaPmInfo?.lockfile).toBe("uv.lock");

        const gammaPmInfo = detectPythonPackageManager(gammaDir);
        expect(gammaPmInfo?.name).toBe("pip");
        expect(gammaPmInfo?.lockfile).toBeUndefined();
      } finally {
        fs.rmSync(tempDir, { recursive: true });
      }
    });

    it("does not match any package when members glob does not apply", () => {
      const tempDir = path.join(fixturesDir, "uv-workspace-no-match-temp");
      const pkgDir = path.join(tempDir, "packages/unlisted");
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, ".git"), "");
      fs.writeFileSync(
        path.join(tempDir, "pyproject.toml"),
        "[tool.uv.workspace]\nmembers = ['packages/listed']\n",
      );
      fs.writeFileSync(path.join(tempDir, "uv.lock"), "version = 1\n");
      fs.writeFileSync(path.join(pkgDir, "u.py"), "print('u')\n");
      fs.writeFileSync(
        path.join(pkgDir, "pyproject.toml"),
        "[project]\nname = 'unlisted-pkg'\nversion = '0.1.0'\n",
      );

      try {
        const pkgPmInfo = detectPythonPackageManager(pkgDir);
        expect(pkgPmInfo?.name).toBe("pip");
        expect(pkgPmInfo?.lockfile).toBeUndefined();
      } finally {
        fs.rmSync(tempDir, { recursive: true });
      }
    });

    it("should resolve workspace member environment end-to-end via public resolvePythonEnvironment()", () => {
      const tempDir = path.join(fixturesDir, "resolve-env-workspace-temp");
      const pkgDir = path.join(tempDir, "packages/sub");
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(tempDir, ".git"), "");
      fs.writeFileSync(
        path.join(tempDir, "pyproject.toml"),
        "[project]\nrequires-python = '>=3.11'\n\n[tool.uv.workspace]\nmembers = ['packages/*']\n\n[dependency-groups]\ndev = ['ruff==0.4.2']\n",
      );
      fs.writeFileSync(
        path.join(tempDir, "uv.lock"),
        'version = 1\n\n[[package]]\nname = "ruff"\nversion = "0.4.2"\n',
      );
      fs.writeFileSync(path.join(pkgDir, "sub.py"), "print('sub')\n");
      fs.writeFileSync(
        path.join(pkgDir, "pyproject.toml"),
        "[project]\nname = 'sub'\nversion = '0.1.0'\n",
      );

      try {
        const resolved = resolvePythonEnvironment(pkgDir);
        expect(resolved.detected).toBe(true);
        expect(resolved.packageManager?.name).toBe("uv");
        expect(resolved.packageManager?.installCommands).toEqual([
          { executable: "uv", args: ["sync"] },
        ]);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  function createConsumerProjectInTmp(options: any): { dir: string; cleanup: () => void } {
    const dir = fs.mkdtempSync(path.join(fixturesDir, "py-proj-"));
    createConsumerProject(dir, options);
    return {
      dir,
      cleanup: () => {
        if (fs.existsSync(dir)) {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      },
    };
  }

  describe("resolvePythonEnvironment()", () => {
    it("should return detected=false when no python source exists", () => {
      const proj = createConsumerProjectInTmp({ type: "python-none" });
      try {
        const resolved = resolvePythonEnvironment(proj.dir);
        expect(resolved).toEqual({
          detected: false,
          packageManager: null,
          hasSource: false,
        });
      } finally {
        proj.cleanup();
      }
    });

    it("should resolve package manager when python source exists", () => {
      const proj = createConsumerProjectInTmp({ type: "python-uv" });
      try {
        const resolved = resolvePythonEnvironment(proj.dir);
        expect(resolved.detected).toBe(true);
        expect(resolved.packageManager?.name).toBe("uv");
      } finally {
        proj.cleanup();
      }
    });
  });

  describe("hasPythonSource()", () => {
    it("should return true when .py file exists in directory", () => {
      const proj = createConsumerProjectInTmp({ type: "python-uv" });
      try {
        expect(hasPythonSource(proj.dir).found).toBe(true);
      } finally {
        proj.cleanup();
      }
    });

    it("should return true when .pyi file exists in directory", () => {
      const tempDir = fs.mkdtempSync(path.join(fixturesDir, "pyi-temp-"));
      fs.writeFileSync(path.join(tempDir, "types.pyi"), "# stubs\n");

      try {
        expect(hasPythonSource(tempDir).found).toBe(true);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("should return false when directory has no python source files", () => {
      const proj = createConsumerProjectInTmp({ type: "python-none" });
      try {
        expect(hasPythonSource(proj.dir).found).toBe(false);
      } finally {
        proj.cleanup();
      }
    });
  });

  describe("PYTHON_PACKAGE_MANAGER_PRIORITY Constant", () => {
    it("should define priority order as uv > pip", () => {
      expect(PYTHON_PACKAGE_MANAGER_PRIORITY).toEqual(["uv", "pip"]);
    });

    it("should prioritize uv over pip when both uv and pip configuration files exist", () => {
      const proj = createConsumerProjectInTmp({ type: "python-conflicting" });
      try {
        const pmInfo = detectPythonPackageManager(proj.dir);
        expect(pmInfo).not.toBeNull();
        expect(pmInfo?.name).toBe("uv");
      } finally {
        proj.cleanup();
      }
    });
  });

  describe("Precomputed Context Reuse Optimization", () => {
    it("resolvePythonEnvironment reuses precomputed context and avoids redundant manifest file reads", () => {
      const proj = createConsumerProjectInTmp({ type: "python-uv" });
      const readFileSyncSpy = vi.spyOn(fs, "readFileSync");

      try {
        // Initial resolution: pyproject.toml is read from disk exactly once during context discovery and reused for PM detection
        readFileSyncSpy.mockClear();
        const resolved = resolvePythonEnvironment(proj.dir);
        expect(resolved.detected).toBe(true);
        expect(resolved.packageManager?.name).toBe("uv");
        const pyprojectReads = readFileSyncSpy.mock.calls.filter((call) =>
          String(call[0]).endsWith("pyproject.toml"),
        );
        expect(pyprojectReads.length).toBe(1);

        // Direct call without precomputed context reads pyproject.toml independently
        readFileSyncSpy.mockClear();
        const directPm = detectPythonPackageManager(proj.dir);
        expect(directPm?.name).toBe("uv");
        const directReads = readFileSyncSpy.mock.calls.filter((call) =>
          String(call[0]).endsWith("pyproject.toml"),
        );
        expect(directReads.length).toBe(1);

        // Passing precomputed context directly into detectPythonPackageManager avoids redundant file reads
        const precomputedCtx = findPythonProjectContext(proj.dir);
        readFileSyncSpy.mockClear();
        const reusedPm = detectPythonPackageManager(proj.dir, undefined, {
          ctx: precomputedCtx,
          hasSource: true,
          isProject: true,
        });
        expect(reusedPm?.name).toBe("uv");
        const reusedReads = readFileSyncSpy.mock.calls.filter((call) =>
          String(call[0]).endsWith("pyproject.toml"),
        );
        expect(reusedReads.length).toBe(0);
      } finally {
        readFileSyncSpy.mockRestore();
        proj.cleanup();
      }
    });
  });
});

describe("isWithin() — segment-aware containment (Python parity with Rust)", () => {
  const fixturesDir = os.tmpdir();

  it("treats a child directory whose name starts with '..' as inside the root", () => {
    const root = path.resolve(path.sep === "\\" ? "C:\\repo" : "/repo");
    const child = path.join(root, "packages", "..shared");
    expect(isWithin(root, child)).toBe(true);
    expect(isWithin(root, root)).toBe(true);
  });

  it("rejects a real parent directory and unrelated siblings", () => {
    const root = path.resolve(path.sep === "\\" ? "C:\\repo" : "/repo");
    expect(isWithin(root, path.join(root, ".."))).toBe(false);
    expect(isWithin(root, path.join(root, "..", "other"))).toBe(false);
  });

  it("detects the workspace for a member directory named '..shared'", () => {
    const tempDir = fs.mkdtempSync(path.join(fixturesDir, "py-dotdot-member-"));
    fs.writeFileSync(path.join(tempDir, ".git"), "");
    fs.writeFileSync(
      path.join(tempDir, "pyproject.toml"),
      "[project]\nname = 'root'\nversion = '0.1.0'\n\n[tool.uv.workspace]\nmembers = ['packages/*']\n",
    );
    fs.writeFileSync(path.join(tempDir, "uv.lock"), "version = 1\n");
    fs.mkdirSync(path.join(tempDir, "packages", "..shared"), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, "packages", "..shared", "pyproject.toml"),
      "[project]\nname = 'shared'\nversion = '0.1.0'\n",
    );
    fs.writeFileSync(path.join(tempDir, "packages", "..shared", "shared.py"), "print('shared')\n");

    const memberDir = path.join(tempDir, "packages", "..shared");
    try {
      const ctx = findPythonProjectContext(memberDir);
      expect(ctx.workspaceRootDir).toBe(path.resolve(tempDir));
      expect(ctx.pyprojectDir).toBe(path.resolve(memberDir));
      // uvTomlDir is undefined because workspace config is in pyproject.toml, not a separate uv.toml file
      expect(
        isWorkspaceMember(tempDir, memberDir, {
          members: ["packages/*"],
          exclude: [],
        }),
      ).toBe(true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("hasPythonSource() scan limits", () => {
  const fixturesDir = os.tmpdir();

  function createTempProject(structure: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(fixturesDir, "py-scan-test-"));
    for (const [filePath, content] of Object.entries(structure)) {
      const fullPath = path.join(dir, filePath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content);
    }
    return dir;
  }

  it("scans fully when project manifest exists (uses DEFAULT_MAX_SCAN_DIRS)", () => {
    const dir = createTempProject({
      "pyproject.toml": "[project]\nname = 'test'\nversion = '0.1.0'\n",
      "main.py": "print('hello')\n",
    });
    try {
      // Should find source even with default high limit
      expect(hasPythonSource(dir).found).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses low limit when no project manifest exists (uses DEFAULT_NO_PROJECT_SCAN_DIRS)", () => {
    const dir = createTempProject({
      "README.md": "# No Python project here\n",
    });
    try {
      // Should not find source (no .py files)
      expect(hasPythonSource(dir).found).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops scanning when maxDirs limit is reached (best-effort returns false)", () => {
    // Create a deep directory structure without Python source
    const dir = fs.mkdtempSync(path.join(fixturesDir, "py-deep-scan-"));
    try {
      let current = dir;
      for (let i = 0; i < 100; i++) {
        current = path.join(current, `level${i}`);
        fs.mkdirSync(current, { recursive: true });
      }
      // No .py files anywhere
      // With a very low limit, should return false without scanning all
      expect(hasPythonSource(dir, DEFAULT_EXCLUDED_DIRS, 10).found).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("excluded directories do not count toward scan limit", () => {
    const dir = fs.mkdtempSync(path.join(fixturesDir, "py-excluded-scan-"));
    try {
      // Create excluded directory structure
      fs.mkdirSync(path.join(dir, "node_modules", "deeply", "nested", "dirs"), { recursive: true });
      // Create source in a non-excluded directory
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.writeFileSync(path.join(dir, "src", "main.py"), "print('hello')\n");
      // node_modules is in DEFAULT_EXCLUDED_DIRS, so it shouldn't count toward the limit
      // Even with a low limit, we should still find the source in src/
      expect(hasPythonSource(dir, DEFAULT_EXCLUDED_DIRS, 5).found).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finds source before hitting limit when source is shallow", () => {
    const dir = createTempProject({
      "level1/level2/level3/main.py": "print('deep')\n",
    });
    try {
      // Source is at depth 3, should be found with limit >= 4 (root + 3 levels)
      expect(hasPythonSource(dir, DEFAULT_EXCLUDED_DIRS, 10).found).toBe(true);
      // With limit 3, we visit root, level1, level2 - then hit limit before level3
      expect(hasPythonSource(dir, DEFAULT_EXCLUDED_DIRS, 3).found).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns false for non-existent directory", () => {
    expect(hasPythonSource("/non/existent/path").found).toBe(false);
  });
});


