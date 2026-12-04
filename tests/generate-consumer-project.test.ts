import {
  createConsumerProject,
  generateConsumerProjectFiles,
  getLockfileTemplates,
  normalizePythonProjectName,
  parseCliArgs,
} from "@tests/helpers/consumer-project/index";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

const isGitHubActions = process.env.GITHUB_ACTIONS === "true";

describe.skipIf(!isGitHubActions)("Consumer Project Generator Unit & Regression Suite", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gen_consumer_test_"));
  });

  afterEach(() => {
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe("File Generation Content & Structure", () => {
    it("generates all required consumer project files with valid structure and default project name", () => {
      const files = generateConsumerProjectFiles();

      expect(files).toHaveProperty("package.json");
      expect(files).toHaveProperty("package-lock.json");
      expect(files).toHaveProperty("pyproject.toml");
      expect(files).toHaveProperty("requirements.txt");
      expect(files).toHaveProperty("index.html");
      expect(files).toHaveProperty("main.py");

      const pkg = JSON.parse(files["package.json"]);
      const lock = JSON.parse(files["package-lock.json"]);
      const pyproject = parseToml(files["pyproject.toml"]) as any;

      // Identity & Lockfile & pyproject.toml alignment with default name
      expect(pkg.name).toBe("consumer-project");
      expect(lock.name).toBe("consumer-project");
      expect(lock.packages[""].name).toBe("consumer-project");
      expect(pyproject.project.name).toBe("consumer-project");
      expect(pkg.packageManager).toBe("npm@10.8.2");

      // HTML Marker content
      expect(files["index.html"]).toContain("Workflows Consumer Project");

      // Python Configuration & Ruff version alignment
      expect(files["pyproject.toml"]).toContain("ruff==0.17.2");
      expect(files["requirements.txt"]).toBe("ruff==0.17.2\n");
      expect(files["main.py"]).toContain('print("Consumer project Python entrypoint")');
    });

    it("applies custom project name consistently across package.json, package-lock.json, and pyproject.toml", () => {
      const files = generateConsumerProjectFiles({
        name: "custom-app",
        pm: "npm@10.8.2",
        packageManager: "npm@10.8.2",
        ruffVersion: "0.18.0",
        markerContent: "Custom Consumer Marker",
      });

      const pkg = JSON.parse(files["package.json"]);
      const lock = JSON.parse(files["package-lock.json"]);
      const pyproject = parseToml(files["pyproject.toml"]) as any;

      expect(pkg.name).toBe("custom-app");
      expect(lock.name).toBe("custom-app");
      expect(lock.packages[""].name).toBe("custom-app");
      expect(pyproject.project.name).toBe("custom-app");

      expect(pkg.packageManager).toBe("npm@10.8.2");
      expect(files["index.html"]).toContain("Custom Consumer Marker");
      expect(files["pyproject.toml"]).toContain("ruff==0.18.0");
      expect(files["requirements.txt"]).toBe("ruff==0.18.0\n");
    });

    it("normalizes custom project names deterministically for Python package naming rules", () => {
      expect(normalizePythonProjectName("custom-app")).toBe("custom-app");
      expect(normalizePythonProjectName("@example/custom_app")).toBe("example-custom-app");
      expect(normalizePythonProjectName("Custom App!")).toBe("custom-app");
      expect(normalizePythonProjectName("")).toBe("consumer-project");
      expect(normalizePythonProjectName(undefined as any)).toBe("consumer-project");

      const files = generateConsumerProjectFiles({
        name: "@example/custom-app!",
      });

      const pkg = JSON.parse(files["package.json"]);
      const lock = JSON.parse(files["package-lock.json"]);
      const pyproject = parseToml(files["pyproject.toml"]) as any;

      expect(pkg.name).toBe("@example/custom-app!");
      expect(lock.name).toBe("@example/custom-app!");
      expect(lock.packages[""].name).toBe("@example/custom-app!");
      expect(pyproject.project.name).toBe("example-custom-app");
    });

    it("handles pythonVersion as exact version versus constraints without operator duplication or stray files", () => {
      // Exact version input
      const exactFiles = generateConsumerProjectFiles({ pythonVersion: "3.11" });
      expect(exactFiles).toHaveProperty(".python-version");
      expect(exactFiles[".python-version"]).toBe("3.11\n");
      expect(exactFiles["pyproject.toml"]).toContain('requires-python = ">=3.11"\n');

      // Lower bound constraint
      const lowerFiles = generateConsumerProjectFiles({ pythonVersion: ">=3.11" });
      expect(lowerFiles).not.toHaveProperty(".python-version");
      expect(lowerFiles["pyproject.toml"]).toContain('requires-python = ">=3.11"\n');
      expect(lowerFiles["pyproject.toml"]).not.toContain(">>=");

      // Range constraint
      const rangeFiles = generateConsumerProjectFiles({ pythonVersion: ">=3.10,<3.14" });
      expect(rangeFiles).not.toHaveProperty(".python-version");
      expect(rangeFiles["pyproject.toml"]).toContain('requires-python = ">=3.10,<3.14"\n');

      // Missing pythonVersion
      const noVerFiles = generateConsumerProjectFiles({});
      expect(noVerFiles).not.toHaveProperty(".python-version");
      expect(noVerFiles["pyproject.toml"]).not.toContain("requires-python");
    });

    it("supports generateConsumerProjectFiles with specific action, runtime, pm, and type scenario combinations", () => {
      // Pages Astro project scenario
      const pagesFiles = generateConsumerProjectFiles({
        action: "pages",
        runtime: "node",
        pm: "pnpm@12.15.0",
        type: "basic",
      });
      expect(pagesFiles).toHaveProperty("astro.config.mjs");
      expect(pagesFiles).toHaveProperty("src/pages/index.astro");
      expect(pagesFiles).toHaveProperty("pnpm-lock.yaml");
      expect(pagesFiles).not.toHaveProperty("main.py");

      // Python UV autofix scenario
      const uvFiles = generateConsumerProjectFiles({
        action: "autofix",
        type: "python-uv",
      });
      expect(uvFiles).toHaveProperty("main.py");
      expect(uvFiles).toHaveProperty("pyproject.toml");
      expect(uvFiles).toHaveProperty("uv.lock");
      expect(uvFiles).not.toHaveProperty("package.json");

      // Vite Plus scenario
      const vpFiles = generateConsumerProjectFiles({
        toolchain: "vite-plus",
        runtime: "node",
        pm: "pnpm",
        type: "vite-plus",
      });
      expect(vpFiles).toHaveProperty("vite.config.ts");
      expect(vpFiles).toHaveProperty("index.html");
      expect(vpFiles).toHaveProperty("pnpm-lock.yaml");
      expect(JSON.parse(vpFiles["package.json"]).devDependencies).toHaveProperty("vite-plus");
    });
  });

  describe("Frozen-lockfile Installation & Framework Build Integration Tests", () => {
    function resolveBinaryCommand(cmd: string): string {
      if (cmd.startsWith("pnpm ")) {
        try {
          execSync("pnpm --version", { stdio: "ignore" });
          return cmd;
        } catch {
          return `npx --yes pnpm@12.15.0 ${cmd.slice(5)}`;
        }
      }
      if (cmd.startsWith("bun ") || cmd.startsWith("/usr/local/bun/bin/bun ")) {
        const subCmd = cmd.replace(/^(\/usr\/local\/bun\/bin\/bun|bun)\s+/, "");
        if (fs.existsSync("/usr/local/bun/bin/bun")) {
          return `/usr/local/bun/bin/bun ${subCmd}`;
        }
        try {
          execSync("bun --version", { stdio: "ignore" });
          return `bun ${subCmd}`;
        } catch {
          throw new Error(
            "Bun runtime is required for this integration test but 'bun' executable was not found on PATH or at /usr/local/bun/bin/bun. Please install Bun (e.g. via oven-sh/setup-bun) before running tests.",
          );
        }
      }
      return cmd;
    }

    function runCommandWithDiagnostics(cmd: string, cwd: string) {
      const resolvedCmd = resolveBinaryCommand(cmd);
      try {
        return execSync(resolvedCmd, { cwd, encoding: "utf8", stdio: "pipe" });
      } catch (err: any) {
        const stdout = err.stdout || "";
        const stderr = err.stderr || "";
        throw new Error(
          `Command failed: '${resolvedCmd}' in directory '${cwd}' (exit code: ${err.status}).\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
        );
      }
    }

    it(
      "verifies Bun Astro scenario can perform frozen lockfile install and build cleanly",
      { timeout: 120000 },
      () => {
        const target = path.join(tempDir, "bun_astro_scenario");
        createConsumerProject(target, {
          action: "pages",
          runtime: "bun",
          pm: "bun",
          type: "basic",
        });

        expect(fs.existsSync(path.join(target, "bun.lock"))).toBe(true);
        expect(fs.readFileSync(path.join(target, "bun.lock"), "utf8").length).toBeGreaterThan(100);

        // Verify bun install --frozen-lockfile
        const bunBin = fs.existsSync("/usr/local/bun/bin/bun") ? "/usr/local/bun/bin/bun" : "bun";
        runCommandWithDiagnostics(`${bunBin} install --frozen-lockfile`, target);
        expect(fs.existsSync(path.join(target, "node_modules"))).toBe(true);

        // Verify real astro build command execution
        runCommandWithDiagnostics(`${bunBin} run build`, target);
        expect(fs.existsSync(path.join(target, "dist/index.html"))).toBe(true);
        expect(fs.readFileSync(path.join(target, "dist/index.html"), "utf8")).toContain(
          "Workflows Consumer Project",
        );
      },
    );

    it(
      "verifies npm Vite scenario can perform npm ci and real vite build cleanly",
      { timeout: 120000 },
      () => {
        const target = path.join(tempDir, "npm_vite_scenario");
        createConsumerProject(target, {
          action: "pages",
          runtime: "node",
          pm: "npm",
          type: "vite",
        });

        expect(fs.existsSync(path.join(target, "package-lock.json"))).toBe(true);

        // Verify npm ci
        runCommandWithDiagnostics("npm ci", target);
        expect(fs.existsSync(path.join(target, "node_modules"))).toBe(true);

        // Verify real vite build command execution
        runCommandWithDiagnostics("npm run build", target);
        expect(fs.existsSync(path.join(target, "dist/index.html"))).toBe(true);
        expect(fs.readFileSync(path.join(target, "dist/index.html"), "utf8")).toContain(
          "Workflows Consumer Project",
        );
      },
    );

    it(
      "verifies pnpm Vite+ scenario generates valid pnpm-lock.yaml for frozen pnpm install and real vp build cleanly",
      { timeout: 120000 },
      () => {
        const target = path.join(tempDir, "pnpm_vp_scenario");
        createConsumerProject(target, {
          action: "pages",
          runtime: "node",
          pm: "pnpm",
          type: "vite-plus",
        });

        expect(fs.existsSync(path.join(target, "pnpm-lock.yaml"))).toBe(true);
        expect(fs.existsSync(path.join(target, "pnpm-workspace.yaml"))).toBe(true);

        // Verify pnpm install --frozen-lockfile
        runCommandWithDiagnostics("pnpm install --frozen-lockfile", target);
        expect(fs.existsSync(path.join(target, "node_modules"))).toBe(true);

        // Verify real vp build execution
        runCommandWithDiagnostics("pnpm run build", target);
        expect(fs.existsSync(path.join(target, "dist/index.html"))).toBe(true);
        expect(fs.readFileSync(path.join(target, "dist/index.html"), "utf8")).toContain(
          "Workflows Consumer Project",
        );
      },
    );

    it(
      "verifies no-framework Bun scenario (none:bun) generates valid project and frozen install passes cleanly",
      { timeout: 120000 },
      () => {
        const target = path.join(tempDir, "bun_none_scenario");
        createConsumerProject(target, {
          runtime: "bun",
          pm: "bun",
          toolchain: "none",
          type: "basic",
        });

        const bunBin = fs.existsSync("/usr/local/bun/bin/bun") ? "/usr/local/bun/bin/bun" : "bun";
        runCommandWithDiagnostics(`${bunBin} install --frozen-lockfile`, target);
        expect(fs.existsSync(path.join(target, "bun.lock"))).toBe(true);
      },
    );
  });

  describe("Template Error Handling & Validation Suite", () => {
    it("successfully loads valid lockfile templates file and verifies required keys", () => {
      const templates = getLockfileTemplates();
      expect(templates).toHaveProperty("astro:npm");
      expect(templates).toHaveProperty("astro:pnpm");
      expect(templates).toHaveProperty("astro:bun");
      expect(templates).toHaveProperty("vite:npm");
      expect(templates).toHaveProperty("vite:pnpm");
      expect(templates).toHaveProperty("vite:bun");
      expect(templates).toHaveProperty("vite-plus:npm");
      expect(templates).toHaveProperty("vite-plus:pnpm");
      expect(templates).toHaveProperty("vite-plus:bun");
      expect(templates).toHaveProperty("none:npm");
      expect(templates).toHaveProperty("none:pnpm");
      expect(templates).toHaveProperty("none:bun");

      expect(typeof templates["none:bun"]).toBe("string");
      expect(templates["none:bun"].trim().length).toBeGreaterThan(0);
    });

    it("throws explicit error when template file is missing", () => {
      const nonExistentPath = path.join(tempDir, "non_existent_templates.json");
      expect(() => getLockfileTemplates(nonExistentPath)).toThrow(
        "Missing lockfile templates file",
      );
    });

    it("throws explicit error when template JSON is malformed", () => {
      const malformedPath = path.join(tempDir, "malformed.json");
      fs.writeFileSync(malformedPath, "{ invalid json content }");
      expect(() => getLockfileTemplates(malformedPath)).toThrow(
        "Malformed JSON in lockfile templates file",
      );
    });

    it("throws explicit error when template file structure is not an object", () => {
      const invalidArrayPath = path.join(tempDir, "array_structure.json");
      fs.writeFileSync(invalidArrayPath, JSON.stringify(["not", "an", "object"]));
      expect(() => getLockfileTemplates(invalidArrayPath)).toThrow("Invalid template structure");
    });

    it("throws explicit error when template value is empty or whitespace-only", () => {
      const emptyValPath = path.join(tempDir, "empty_val.json");
      fs.writeFileSync(emptyValPath, JSON.stringify({ "astro:npm": "   " }));
      expect(() => getLockfileTemplates(emptyValPath)).toThrow(
        "Invalid or empty template value for key 'astro:npm'",
      );
    });

    it("throws explicit error when template value is an invalid type (number, object, null)", () => {
      const invalidTypePath = path.join(tempDir, "invalid_type.json");
      fs.writeFileSync(invalidTypePath, JSON.stringify({ "astro:npm": 123 }));
      expect(() => getLockfileTemplates(invalidTypePath)).toThrow(
        "Invalid or empty template value for key 'astro:npm'",
      );
    });

    it("throws explicit error during project creation when template key is missing", () => {
      const incompletePath = path.join(tempDir, "incomplete_templates.json");
      fs.writeFileSync(incompletePath, JSON.stringify({ "none:npm": "{}" }));

      const target = path.join(tempDir, "missing_key_target");
      expect(() =>
        createConsumerProject(target, {
          action: "pages",
          pm: "pnpm",
          toolchain: "astro",
          customTemplatePath: incompletePath,
        } as any),
      ).toThrow("Missing lockfile template for key 'astro:pnpm'");
    });
  });

  describe("Directory Creation Safety & Overwrite Protection", () => {
    it("writes consumer project files into a target directory safely", () => {
      const target = path.join(tempDir, "my_project");
      createConsumerProject(target);

      expect(fs.existsSync(path.join(target, "package.json"))).toBe(true);
      expect(fs.existsSync(path.join(target, "index.html"))).toBe(true);
      expect(fs.existsSync(path.join(target, "pyproject.toml"))).toBe(true);
    });

    it("creates isolated independent projects in separate temporary directories", () => {
      const proj1 = path.join(tempDir, "proj1");
      const proj2 = path.join(tempDir, "proj2");

      createConsumerProject(proj1, { name: "proj-1" });
      createConsumerProject(proj2, { name: "proj-2" });

      const pkg1 = JSON.parse(fs.readFileSync(path.join(proj1, "package.json"), "utf8"));
      const pkg2 = JSON.parse(fs.readFileSync(path.join(proj2, "package.json"), "utf8"));

      expect(pkg1.name).toBe("proj-1");
      expect(pkg2.name).toBe("proj-2");
    });

    it("refuses to overwrite an existing non-empty target directory unless allowNonEmpty is true", () => {
      const target = path.join(tempDir, "non_empty");
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, "pre_existing.txt"), "pre-existing content");

      expect(() => createConsumerProject(target)).toThrow(
        "Refusing to generate consumer project into non-empty directory",
      );

      // Pre-existing file remains untouched
      expect(fs.readFileSync(path.join(target, "pre_existing.txt"), "utf8")).toBe(
        "pre-existing content",
      );

      // Succeeds when allowNonEmpty is true
      createConsumerProject(target, { allowNonEmpty: true });
      expect(fs.existsSync(path.join(target, "package.json"))).toBe(true);
      expect(fs.readFileSync(path.join(target, "pre_existing.txt"), "utf8")).toBe(
        "pre-existing content",
      );
    });

    it("refuses to overwrite colliding generated files even when allowNonEmpty is true unless overwrite is true", () => {
      const target = path.join(tempDir, "colliding");
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, "package.json"), "original-package-json");

      expect(() => createConsumerProject(target, { allowNonEmpty: true })).toThrow(
        "Refusing to overwrite existing generated files",
      );

      // Colliding file remains untouched
      expect(fs.readFileSync(path.join(target, "package.json"), "utf8")).toBe(
        "original-package-json",
      );

      // Succeeds when overwrite: true is passed
      createConsumerProject(target, { allowNonEmpty: true, overwrite: true });
      expect(fs.readFileSync(path.join(target, "package.json"), "utf8")).not.toBe(
        "original-package-json",
      );
    });

    it("refuses to write if target path exists and is a file", () => {
      const filePath = path.join(tempDir, "existing_file.txt");
      fs.writeFileSync(filePath, "file data");

      expect(() => createConsumerProject(filePath)).toThrow("exists and is not a directory");
      expect(fs.readFileSync(filePath, "utf8")).toBe("file data");
    });
  });

  describe("CLI Invocation Safety", () => {
    const generatorScript = "./tests/helpers/consumer-project/generate-consumer-project.ts";
    const resolverScript = "./tests/helpers/consumer-project/resolver.js";
    // Relative paths are required on Windows with Node.js ESM loader; absolute paths
    // with drive letters trigger ERR_UNSUPPORTED_ESM_URL_SCHEME (protocol 'c:').
    const nodeCmd = `node --import "${resolverScript}" "${generatorScript}"`;

    it("fails with error code 1 when CLI is invoked without a target directory argument", () => {
      let failed = false;
      let output = "";
      try {
        execSync(nodeCmd, { encoding: "utf8", stdio: "pipe" });
      } catch (err: any) {
        failed = true;
        output = err.stderr || err.stdout || err.message;
      }

      expect(failed).toBe(true);
      expect(output).toContain("Missing target directory argument");
    });

    it("generates project files when target directory is explicitly provided to CLI", () => {
      const target = path.join(tempDir, "cli_target");
      execSync(`${nodeCmd} "${target}"`, { encoding: "utf8" });

      expect(fs.existsSync(path.join(target, "package.json"))).toBe(true);
      expect(fs.existsSync(path.join(target, "index.html"))).toBe(true);
    });

    it("supports --allow-non-empty flag in CLI execution", () => {
      const target = path.join(tempDir, "cli_non_empty");
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, "existing.txt"), "data");

      // Without flag, CLI fails
      expect(() => {
        execSync(`${nodeCmd} "${target}"`, { stdio: "pipe" });
      }).toThrow("Command failed");

      // With flag, CLI succeeds
      execSync(`${nodeCmd} "${target}" --allow-non-empty`, { encoding: "utf8" });
      expect(fs.existsSync(path.join(target, "package.json"))).toBe(true);
    });

    it("refuses to overwrite colliding files via CLI unless --overwrite is passed", () => {
      const target = path.join(tempDir, "cli_colliding");
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, "package.json"), "pre-existing-json");

      // With --allow-non-empty alone, it fails because package.json collides
      expect(() => {
        execSync(`${nodeCmd} "${target}" --allow-non-empty`, { stdio: "pipe" });
      }).toThrow("Command failed");

      expect(fs.readFileSync(path.join(target, "package.json"), "utf8")).toBe("pre-existing-json");

      // With --overwrite, it succeeds
      execSync(`${nodeCmd} "${target}" --allow-non-empty --overwrite`, {
        encoding: "utf8",
      });
      expect(fs.readFileSync(path.join(target, "package.json"), "utf8")).not.toBe(
        "pre-existing-json",
      );
    });
  });

  describe("parseCliArgs Argument Handling Suite", () => {
    it("parses normal option value correctly", () => {
      const parsed = parseCliArgs(["target", "--ruff-version", "0.17.2"]);
      expect(parsed.targetDir).toBe("target");
      expect(parsed.options.ruffVersion).toBe("0.17.2");
    });

    it("parses empty string option value correctly without treating it as boolean", () => {
      const parsed = parseCliArgs(["target", "--ruff-version", ""]);
      expect(parsed.targetDir).toBe("target");
      expect(parsed.options.ruffVersion).toBe("");
    });

    it("parses boolean flags correctly", () => {
      const parsed = parseCliArgs(["target", "--allow-non-empty"]);
      expect(parsed.targetDir).toBe("target");
      expect(parsed.options.allowNonEmpty).toBe(true);
    });

    it("handles option with missing value before another flag without consuming flag", () => {
      const parsed = parseCliArgs(["target", "--ruff-version", "--action", "pages"]);
      expect(parsed.targetDir).toBe("target");
      expect(parsed.options.ruffVersion).toBe(true);
      expect(parsed.options.action).toBe("pages");
    });

    it("handles empty option value followed by another option correctly", () => {
      const parsed = parseCliArgs(["target", "--ruff-version", "", "--action", "pages"]);
      expect(parsed.targetDir).toBe("target");
      expect(parsed.options.ruffVersion).toBe("");
      expect(parsed.options.action).toBe("pages");
    });
  });
});


