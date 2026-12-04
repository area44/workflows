import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@actions/core");

import {
  DEFAULT_EXCLUDED_DIRS,
  hasRustProject,
  hasRustSource,
  inspectRustProject,
  isWithin,
  parseToml,
  resolveRustEnvironment,
  type ParsedTomlSuccess,
} from "@/rust-env";

describe("Rust Environment Detection", () => {
  const fixturesDir = os.tmpdir();

  function makeTempDir(prefix: string): string {
    return fs.mkdtempSync(path.join(fixturesDir, prefix));
  }

  function writeFile(dir: string, name: string, content: string): void {
    const fullPath = path.join(dir, name);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content);
  }

  describe("parseToml()", () => {
    it("parses a Cargo [package] table", () => {
      const res = parseToml('[package]\nname = "demo"\nversion = "0.1.0"\n') as ParsedTomlSuccess;
      expect(res.success).toBe(true);
      expect(res.data.package).toEqual({ name: "demo", version: "0.1.0" });
    });

    it("parses a [workspace] table with members", () => {
      const res = parseToml(
        '[workspace]\nmembers = ["crates/*"]\nexclude = ["crates/legacy"]\n',
      ) as ParsedTomlSuccess;
      expect(res.success).toBe(true);
      expect(res.data.workspace).toEqual({
        members: ["crates/*"],
        exclude: ["crates/legacy"],
      });
    });

    it("classifies malformed TOML as an error", () => {
      const res = parseToml("[workspace\nmembers = [");
      expect(res.success).toBe(false);
    });
  });

  describe("inspectRustProject() — Cargo project detection", () => {
    it("detects a Cargo.toml project and parses it", () => {
      const dir = makeTempDir("rust-cargo-project-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "src/main.rs", "fn main() {}\n");
      writeFile(dir, "Cargo.lock", "version = 3\n");

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.cargoToml?.success).toBe(true);
        expect(ctx.cargoTomlDir).toBe(path.resolve(dir));
        expect(ctx.projectDir).toBe(path.resolve(dir));
        expect(ctx.hasCargoLock).toBe(true);
        expect(ctx.isWorkspace).toBe(false);
        expect(hasRustProject(dir)).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("detects a Cargo project located in a subdirectory of cwd", () => {
      const dir = makeTempDir("rust-subdir-project-");
      writeFile(dir, "frontend/package.json", '{"name":"web"}\n');
      writeFile(dir, "backend/Cargo.toml", '[package]\nname = "api"\nversion = "0.1.0"\n');
      writeFile(dir, "backend/src/main.rs", "fn main() {}\n");
      writeFile(dir, "backend/rust-toolchain.toml", '[toolchain]\nchannel = "1.75.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.cargoTomlDir).toBe(path.join(path.resolve(dir), "backend"));
        expect(ctx.toolchain?.channel).toBe("1.75.0");
        expect(ctx.toolchain?.fileName).toBe("rust-toolchain.toml");
        expect(hasRustProject(dir)).toBe(true);

        const resolved = resolveRustEnvironment(dir);
        expect(resolved.detected).toBe(true);
        expect(resolved.hasProject).toBe(true);
        expect(resolved.toolchain?.channel).toBe("1.75.0");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("distinguishes Rust source (no Cargo.toml) from a Cargo project", () => {
      const sourceOnly = makeTempDir("rust-source-only-");
      writeFile(sourceOnly, "src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");

      try {
        expect(hasRustSource(sourceOnly)).toBe(true);
        expect(hasRustProject(sourceOnly)).toBe(false);

        const resolved = resolveRustEnvironment(sourceOnly);
        expect(resolved.detected).toBe(true);
        expect(resolved.hasSource).toBe(true);
        expect(resolved.hasProject).toBe(false);
      } finally {
        fs.rmSync(sourceOnly, { recursive: true, force: true });
      }
    });

    it("detects a Cargo project even without .rs source files", () => {
      const dir = makeTempDir("rust-project-no-source-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "empty"\nversion = "0.1.0"\n');

      try {
        expect(hasRustSource(dir)).toBe(false);
        expect(hasRustProject(dir)).toBe(true);

        const resolved = resolveRustEnvironment(dir);
        expect(resolved.detected).toBe(true);
        expect(resolved.hasSource).toBe(false);
        expect(resolved.hasProject).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("returns detected=false when neither source nor manifest exists", () => {
      const dir = makeTempDir("rust-none-");
      writeFile(dir, "README.md", "# nothing here\n");

      try {
        const resolved = resolveRustEnvironment(dir);
        expect(resolved).toEqual({
          detected: false,
          hasSource: false,
          hasProject: false,
          isWorkspace: false,
        });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("finds an ancestor Cargo.toml from a nested subdirectory", () => {
      const dir = makeTempDir("rust-ancestor-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "root"\nversion = "0.1.0"\n');
      const nested = path.join(dir, "src", "deep");
      fs.mkdirSync(nested, { recursive: true });

      try {
        const ctx = inspectRustProject(nested);
        expect(ctx.cargoTomlDir).toBe(path.resolve(dir));
        expect(ctx.projectDir).toBe(path.resolve(dir));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("inspectRustProject() — Cargo workspace", () => {
    it("recognizes a workspace with multiple crates", () => {
      const dir = makeTempDir("rust-workspace-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n');
      writeFile(dir, "crates/alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/beta/Cargo.toml", '[package]\nname = "beta"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/alpha/src/lib.rs", "pub fn a() {}\n");

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.isWorkspace).toBe(true);
        expect(ctx.workspaceMembers.length).toBe(2);
        const names = ctx.workspaceMembers.map((m) => path.basename(m)).sort();
        expect(names).toEqual(["alpha", "beta"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("recognizes a member crate as part of the enclosing workspace", () => {
      const dir = makeTempDir("rust-workspace-member-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
      writeFile(dir, "crates/alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');

      const memberDir = path.join(dir, "crates", "alpha");
      try {
        const ctx = inspectRustProject(memberDir);
        expect(ctx.isWorkspace).toBe(true);
        expect(ctx.workspaceRootDir).toBe(path.resolve(dir));
        expect(ctx.workspaceMembers.length).toBe(1);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("honors workspace exclude globs when resolving members", () => {
      const dir = makeTempDir("rust-workspace-exclude-");
      writeFile(dir, ".git", "");
      writeFile(
        dir,
        "Cargo.toml",
        '[workspace]\nmembers = ["crates/*"]\nexclude = ["crates/legacy"]\n',
      );
      writeFile(dir, "crates/alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/legacy/Cargo.toml", '[package]\nname = "legacy"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        const names = ctx.workspaceMembers.map((m) => path.basename(m));
        expect(names).toEqual(["alpha"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("inspectRustProject() — toolchain", () => {
    it("reads rust-toolchain.toml channel", () => {
      const dir = makeTempDir("rust-toolchain-toml-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "rust-toolchain.toml", '[toolchain]\nchannel = "1.75.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.toolchain?.fileName).toBe("rust-toolchain.toml");
        expect(ctx.toolchain?.channel).toBe("1.75.0");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("reads a plain rust-toolchain file channel from the first line", () => {
      const dir = makeTempDir("rust-toolchain-plain-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "rust-toolchain", "nightly-2024-01-01\n");

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.toolchain?.fileName).toBe("rust-toolchain");
        expect(ctx.toolchain?.channel).toBe("nightly-2024-01-01");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("prefers rust-toolchain.toml over the plain rust-toolchain file", () => {
      const dir = makeTempDir("rust-toolchain-precedence-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "rust-toolchain.toml", '[toolchain]\nchannel = "stable"\n');
      writeFile(dir, "rust-toolchain", "1.70.0\n");

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.toolchain?.fileName).toBe("rust-toolchain.toml");
        expect(ctx.toolchain?.channel).toBe("stable");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("finds a toolchain file in an ancestor directory", () => {
      const dir = makeTempDir("rust-toolchain-ancestor-");
      writeFile(dir, ".git", "");
      writeFile(dir, "rust-toolchain.toml", '[toolchain]\nchannel = "beta"\n');
      const nested = path.join(dir, "crates", "app");
      fs.mkdirSync(nested, { recursive: true });

      try {
        const ctx = inspectRustProject(nested);
        expect(ctx.toolchain?.channel).toBe("beta");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("surfaces the toolchain through resolveRustEnvironment", () => {
      const dir = makeTempDir("rust-resolve-toolchain-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "rust-toolchain.toml", '[toolchain]\nchannel = "stable"\n');

      try {
        const resolved = resolveRustEnvironment(dir);
        expect(resolved.toolchain?.channel).toBe("stable");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("inspectRustProject() — formatter & linter config", () => {
    it("detects rustfmt.toml", () => {
      const dir = makeTempDir("rust-rustfmt-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "rustfmt.toml", 'edition = "2021"\n');

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.hasRustfmtConfig).toBe(true);
        expect(ctx.rustfmtConfigDir).toBe(path.resolve(dir));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("detects .rustfmt.toml", () => {
      const dir = makeTempDir("rust-dot-rustfmt-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, ".rustfmt.toml", "max_width = 100\n");

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.hasRustfmtConfig).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("detects clippy.toml", () => {
      const dir = makeTempDir("rust-clippy-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "clippy.toml", 'msrv = "1.70.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.hasClippyConfig).toBe(true);
        expect(ctx.clippyConfigDir).toBe(path.resolve(dir));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("reports no formatter/linter config when none exist", () => {
      const dir = makeTempDir("rust-no-config-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.hasRustfmtConfig).toBe(false);
        expect(ctx.hasClippyConfig).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("hasRustSource() — directory exclusion", () => {
    it("returns true when a .rs file exists", () => {
      const dir = makeTempDir("rust-has-source-");
      writeFile(dir, "src/lib.rs", "pub fn f() {}\n");

      try {
        expect(hasRustSource(dir)).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("returns false when no .rs files exist", () => {
      const dir = makeTempDir("rust-no-source-");
      writeFile(dir, "README.md", "# docs\n");

      try {
        expect(hasRustSource(dir)).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("skips target/ build output", () => {
      const dir = makeTempDir("rust-skip-target-");
      writeFile(dir, "target/debug/build/generated.rs", "// generated\n");

      try {
        expect(hasRustSource(dir)).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("excludes vendor/ by default", () => {
      const dir = makeTempDir("rust-vendor-default-");
      writeFile(dir, "vendor/dep/src/lib.rs", "pub fn vendored() {}\n");

      try {
        expect(hasRustSource(dir)).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("excludes generated/ by default", () => {
      const dir = makeTempDir("rust-generated-default-");
      writeFile(dir, "generated/output.rs", "// generated\n");

      try {
        expect(hasRustSource(dir)).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("skips .git/ directories", () => {
      const dir = makeTempDir("rust-skip-git-");
      writeFile(dir, ".git/hooks/sample.rs", "// git internal\n");

      try {
        expect(hasRustSource(dir)).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("still detects source outside excluded directories", () => {
      const dir = makeTempDir("rust-mixed-excluded-");
      writeFile(dir, "target/generated.rs", "// generated\n");
      writeFile(dir, "src/lib.rs", "pub fn real() {}\n");

      try {
        expect(hasRustSource(dir)).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("honors a caller-supplied excluded-directories list", () => {
      const dir = makeTempDir("rust-custom-excluded-");
      writeFile(dir, "vendor/dep/src/lib.rs", "pub fn vendored() {}\n");
      writeFile(dir, "src/lib.rs", "pub fn real() {}\n");

      try {
        // Vendor excluded via custom list; real source still detected.
        expect(hasRustSource(dir, [".git", "target", "node_modules", "vendor"])).toBe(true);

        const vendorOnly = makeTempDir("rust-custom-excluded-vendor-");
        writeFile(vendorOnly, "vendor/dep/src/lib.rs", "pub fn vendored() {}\n");
        try {
          expect(hasRustSource(vendorOnly, ["vendor"])).toBe(false);
        } finally {
          fs.rmSync(vendorOnly, { recursive: true, force: true });
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("default excluded-directories list", () => {
      expect(DEFAULT_EXCLUDED_DIRS).toContain("target");
      expect(DEFAULT_EXCLUDED_DIRS).toContain(".git");
      expect(DEFAULT_EXCLUDED_DIRS).toContain("vendor");
      expect(DEFAULT_EXCLUDED_DIRS).toContain("generated");
      expect(DEFAULT_EXCLUDED_DIRS).toContain("node_modules");
      // Build-named dirs are not excluded by default.
      expect(DEFAULT_EXCLUDED_DIRS).not.toContain("build");
      expect(DEFAULT_EXCLUDED_DIRS).not.toContain("dist");
      expect(DEFAULT_EXCLUDED_DIRS).not.toContain("out");
    });
  });

  describe("inspectRustProject() — glob member patterns", () => {
    it('supports members = ["*"] (wildcard at first segment)', () => {
      const dir = makeTempDir("rust-glob-star-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["*"]\n');
      writeFile(dir, "alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');
      writeFile(dir, "beta/Cargo.toml", '[package]\nname = "beta"\nversion = "0.1.0"\n');
      // A non-member directory without Cargo.toml must be ignored.
      writeFile(dir, "docs/readme.md", "# docs\n");

      try {
        const ctx = inspectRustProject(dir);
        const names = ctx.workspaceMembers.map((m) => path.basename(m)).sort();
        expect(names).toEqual(["alpha", "beta"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('supports members = ["foo*"] (prefix wildcard at first segment)', () => {
      const dir = makeTempDir("rust-glob-foo-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["foo*"]\n');
      writeFile(dir, "foo_a/Cargo.toml", '[package]\nname = "foo_a"\nversion = "0.1.0"\n');
      writeFile(dir, "foo_b/Cargo.toml", '[package]\nname = "foo_b"\nversion = "0.1.0"\n');
      writeFile(dir, "bar/Cargo.toml", '[package]\nname = "bar"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        const names = ctx.workspaceMembers.map((m) => path.basename(m)).sort();
        expect(names).toEqual(["foo_a", "foo_b"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('supports members = ["crates/*"] (wildcard in a later segment)', () => {
      const dir = makeTempDir("rust-glob-crates-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
      writeFile(dir, "crates/alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/beta/Cargo.toml", '[package]\nname = "beta"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.workspaceMembers.length).toBe(2);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("supports a literal nested member path", () => {
      const dir = makeTempDir("rust-glob-literal-nested-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/alpha/nested"]\n');
      writeFile(
        dir,
        "crates/alpha/nested/Cargo.toml",
        '[package]\nname = "nested"\nversion = "0.1.0"\n',
      );

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.workspaceMembers.length).toBe(1);
        expect(path.basename(ctx.workspaceMembers[0])).toBe("nested");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("supports a multi-segment wildcard (crates/*/sub)", () => {
      const dir = makeTempDir("rust-glob-multiseg-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/*/sub"]\n');
      writeFile(
        dir,
        "crates/alpha/sub/Cargo.toml",
        '[package]\nname = "alpha-sub"\nversion = "0.1.0"\n',
      );
      writeFile(
        dir,
        "crates/beta/sub/Cargo.toml",
        '[package]\nname = "beta-sub"\nversion = "0.1.0"\n',
      );
      // A crate directly under crates/ (not under a sub dir) must not match.
      writeFile(dir, "crates/gamma/Cargo.toml", '[package]\nname = "gamma"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        const names = ctx.workspaceMembers.map((m) => path.basename(m)).sort();
        expect(names).toEqual(["sub", "sub"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("supports a recursive ** member glob", () => {
      const dir = makeTempDir("rust-glob-doublestar-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/**"]\n');
      writeFile(dir, "crates/alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');
      writeFile(
        dir,
        "crates/alpha/tools/Cargo.toml",
        '[package]\nname = "tools"\nversion = "0.1.0"\n',
      );

      try {
        const ctx = inspectRustProject(dir);
        const names = ctx.workspaceMembers.map((m) => path.basename(m)).sort();
        expect(names).toEqual(["alpha", "tools"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("honors exclude globs alongside member globs", () => {
      const dir = makeTempDir("rust-glob-exclude-");
      writeFile(dir, ".git", "");
      writeFile(
        dir,
        "Cargo.toml",
        '[workspace]\nmembers = ["crates/*"]\nexclude = ["crates/legacy"]\n',
      );
      writeFile(dir, "crates/alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/legacy/Cargo.toml", '[package]\nname = "legacy"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        const names = ctx.workspaceMembers.map((m) => path.basename(m));
        expect(names).toEqual(["alpha"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("exclude pattern takes priority when crate matches both members and exclude", () => {
      const dir = makeTempDir("rust-exclude-priority-");
      writeFile(dir, ".git", "");
      writeFile(
        dir,
        "Cargo.toml",
        '[workspace]\nmembers = ["crates/*"]\nexclude = ["crates/beta"]\n',
      );
      writeFile(dir, "crates/alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/beta/Cargo.toml", '[package]\nname = "beta"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        const names = ctx.workspaceMembers.map((m) => path.basename(m)).sort();
        expect(names).toEqual(["alpha"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("matches nested member glob crates/**/tools", () => {
      const dir = makeTempDir("rust-nested-member-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/**/tools"]\n');
      writeFile(
        dir,
        "crates/app/tools/Cargo.toml",
        '[package]\nname = "tools-pkg"\nversion = "0.1.0"\n',
      );

      try {
        const ctx = inspectRustProject(dir);
        const names = ctx.workspaceMembers.map((m) => path.basename(m)).sort();
        expect(names).toEqual(["tools"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("matches character-class member glob crates/[ab]eta", () => {
      const dir = makeTempDir("rust-charclass-member-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/[ab]eta"]\n');
      writeFile(dir, "crates/aeta/Cargo.toml", '[package]\nname = "aeta"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/beta/Cargo.toml", '[package]\nname = "beta"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/gamma/Cargo.toml", '[package]\nname = "gamma"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        const names = ctx.workspaceMembers.map((m) => path.basename(m)).sort();
        expect(names).toEqual(["aeta", "beta"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("does not match any crate when members glob does not apply", () => {
      const dir = makeTempDir("rust-no-match-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/listed"]\n');
      writeFile(
        dir,
        "crates/unlisted/Cargo.toml",
        '[package]\nname = "unlisted"\nversion = "0.1.0"\n',
      );

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.workspaceMembers).toEqual([]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("auto-includes path dependencies inside the workspace directory as members", () => {
      const dir = makeTempDir("rust-path-dep-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/alpha"]\n');
      writeFile(
        dir,
        "crates/alpha/Cargo.toml",
        '[package]\nname = "alpha"\nversion = "0.1.0"\n\n[dependencies]\nbeta = { path = "../beta" }\n',
      );
      // beta is not listed in members but is a path dependency inside the workspace dir.
      writeFile(dir, "crates/beta/Cargo.toml", '[package]\nname = "beta"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        const names = ctx.workspaceMembers.map((m) => path.basename(m)).sort();
        expect(names).toEqual(["alpha", "beta"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("does not auto-include path dependencies outside the workspace directory", () => {
      const dir = makeTempDir("rust-path-dep-outside-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/alpha"]\n');
      writeFile(
        dir,
        "crates/alpha/Cargo.toml",
        '[package]\nname = "alpha"\nversion = "0.1.0"\n\n[dependencies]\nexternal = { path = "../../../external" }\n',
      );
      const externalDir = makeTempDir("rust-external-dep-");
      writeFile(externalDir, "Cargo.toml", '[package]\nname = "external"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        const names = ctx.workspaceMembers.map((m) => path.basename(m));
        expect(names).toEqual(["alpha"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(externalDir, { recursive: true, force: true });
      }
    });
  });

  describe("inspectRustProject() — hasSource scoping", () => {
    it("computes hasSource during inspection (scoped to the project)", () => {
      const dir = makeTempDir("rust-has-source-ctx-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "src/lib.rs", "pub fn f() {}\n");

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.hasSource).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("reports hasSource=false for a Cargo project without .rs files", () => {
      const dir = makeTempDir("rust-has-source-empty-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.hasSource).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("detects source-only trees (no Cargo.toml) independently", () => {
      const dir = makeTempDir("rust-source-only-ctx-");
      writeFile(dir, "src/lib.rs", "pub fn f() {}\n");

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.hasSource).toBe(true);
        expect(ctx.cargoTomlDir).toBeUndefined();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("resolveRustEnvironment reuses the inspection hasSource (no second scan)", () => {
      const dir = makeTempDir("rust-resolve-source-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "src/lib.rs", "pub fn f() {}\n");
      const readSpy = vi.spyOn(fs, "readdirSync");

      try {
        readSpy.mockClear();
        const resolved = resolveRustEnvironment(dir);
        expect(resolved.hasSource).toBe(true);
        // A Cargo project with a single src dir: the scoped scan reads the project root and src.
        // The key guarantee is that source detection does not re-walk from a broader root.
        expect(readSpy.mock.calls.length).toBeLessThanOrEqual(2);
      } finally {
        readSpy.mockRestore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("resolveRustEnvironment() — workspace", () => {
    it("reports isWorkspace=true for a virtual workspace manifest", () => {
      const dir = makeTempDir("rust-resolve-ws-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
      writeFile(dir, "crates/alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/alpha/src/lib.rs", "pub fn a() {}\n");

      try {
        const resolved = resolveRustEnvironment(dir);
        expect(resolved.detected).toBe(true);
        expect(resolved.hasProject).toBe(true);
        expect(resolved.isWorkspace).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("inspectRustProject() — cwd nested inside a member crate", () => {
    it("detects the workspace when cwd is member/src", () => {
      const dir = makeTempDir("rust-member-src-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
      writeFile(dir, "crates/app/Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/app/src/main.rs", "fn main() {}\n");

      const nested = path.join(dir, "crates", "app", "src");
      try {
        const ctx = inspectRustProject(nested);
        expect(ctx.isWorkspace).toBe(true);
        expect(ctx.workspaceRootDir).toBe(path.resolve(dir));
        expect(ctx.workspaceMembers.length).toBe(1);
        // Source scan is scoped to the whole workspace, so the member's source is found.
        expect(ctx.hasSource).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("detects the workspace when cwd is member/tests", () => {
      const dir = makeTempDir("rust-member-tests-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
      writeFile(dir, "crates/app/Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/app/tests/it.rs", "#[test]\nfn it() {}\n");

      const nested = path.join(dir, "crates", "app", "tests");
      try {
        const ctx = inspectRustProject(nested);
        expect(ctx.isWorkspace).toBe(true);
        expect(ctx.workspaceRootDir).toBe(path.resolve(dir));
        expect(ctx.hasSource).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("inspectRustProject() — package.workspace (external member)", () => {
    it("links an out-of-tree member to its workspace via package.workspace", () => {
      const wsDir = makeTempDir("rust-ext-ws-");
      writeFile(wsDir, ".git", "");
      writeFile(wsDir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
      writeFile(wsDir, "crates/alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');

      // Member lives outside the workspace directory and points back via package.workspace.
      const memberDir = makeTempDir("rust-ext-member-");
      writeFile(
        memberDir,
        "Cargo.toml",
        `[package]\nname = "external-member"\nversion = "0.1.0"\nworkspace = ${JSON.stringify(
          wsDir.replace(/\\/g, "/"),
        )}\n`,
      );
      writeFile(memberDir, "src/lib.rs", "pub fn f() {}\n");

      try {
        const ctx = inspectRustProject(memberDir);
        expect(ctx.isWorkspace).toBe(true);
        expect(ctx.workspaceRootDir).toBe(path.resolve(wsDir));
        const resolvedMembers = ctx.workspaceMembers.map((m) => path.resolve(m)).sort();
        expect(resolvedMembers).toEqual(
          [path.resolve(wsDir, "crates", "alpha"), path.resolve(memberDir)].sort(),
        );
        expect(ctx.hasSource).toBe(true);
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true });
        fs.rmSync(memberDir, { recursive: true, force: true });
      }
    });

    it("ignores a package.workspace path that does not exist", () => {
      const dir = makeTempDir("rust-ext-missing-");
      writeFile(dir, ".git", "");
      writeFile(
        dir,
        "Cargo.toml",
        '[package]\nname = "app"\nversion = "0.1.0"\nworkspace = "../does-not-exist"\n',
      );
      writeFile(dir, "src/lib.rs", "pub fn f() {}\n");

      try {
        const ctx = inspectRustProject(dir);
        // Falls back to treating cwd as a standalone package (not a workspace).
        expect(ctx.isWorkspace).toBe(false);
        expect(ctx.cargoTomlDir).toBe(path.resolve(dir));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("inspectRustProject() — .clippy.toml", () => {
    it("detects .clippy.toml (dotfile)", () => {
      const dir = makeTempDir("rust-dot-clippy-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, ".clippy.toml", 'msrv = "1.70.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.hasClippyConfig).toBe(true);
        expect(ctx.clippyConfigDir).toBe(path.resolve(dir));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("prefers clippy.toml over .clippy.toml when both exist", () => {
      const dir = makeTempDir("rust-clippy-precedence-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      writeFile(dir, "clippy.toml", 'msrv = "1.70.0"\n');
      writeFile(dir, ".clippy.toml", 'msrv = "1.60.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.hasClippyConfig).toBe(true);
        expect(ctx.clippyConfigDir).toBe(path.resolve(dir));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("hasRustSource() — bounded scan", () => {
    it("stops after maxDirs directory reads on a large source-free tree", () => {
      const dir = makeTempDir("rust-bounded-");
      // Create 50 sibling directories, none containing .rs.
      for (let i = 0; i < 50; i++) {
        writeFile(dir, `d${i}/file.txt`, "no rust here\n");
      }
      const readSpy = vi.spyOn(fs, "readdirSync");

      try {
        readSpy.mockClear();
        const result = hasRustSource(dir, undefined, 10);
        expect(result).toBe(false);
        // At most maxDirs readdir calls (the root + up to 9 children).
        expect(readSpy.mock.calls.length).toBeLessThanOrEqual(10);
      } finally {
        readSpy.mockRestore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("still finds source when it exists within the bound", () => {
      const dir = makeTempDir("rust-bounded-found-");
      writeFile(dir, "a/b/lib.rs", "pub fn f() {}\n");

      try {
        expect(hasRustSource(dir, undefined, 100)).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("exclude globs — consistent character-class semantics", () => {
    it("honors a character-class exclude glob like crates/[ab]*", () => {
      const dir = makeTempDir("rust-exclude-class-");
      writeFile(dir, ".git", "");
      writeFile(
        dir,
        "Cargo.toml",
        '[workspace]\nmembers = ["crates/*"]\nexclude = ["crates/[ab]*"]\n',
      );
      writeFile(dir, "crates/alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/beta/Cargo.toml", '[package]\nname = "beta"\nversion = "0.1.0"\n');
      writeFile(dir, "crates/gamma/Cargo.toml", '[package]\nname = "gamma"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        // alpha and beta are excluded by the character class; gamma remains.
        const names = ctx.workspaceMembers.map((m) => path.basename(m));
        expect(names).toEqual(["gamma"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("workspace root package without members (path deps only)", () => {
    it("resolves the workspace and its path-dependency member from the root", () => {
      const dir = makeTempDir("rust-root-pkg-");
      writeFile(dir, ".git", "");
      writeFile(
        dir,
        "Cargo.toml",
        '[package]\nname = "root-app"\nversion = "0.1.0"\n\n[workspace]\n\n[dependencies]\ninternal = { path = "crates/internal" }\n',
      );
      writeFile(
        dir,
        "crates/internal/Cargo.toml",
        '[package]\nname = "internal"\nversion = "0.1.0"\n',
      );

      try {
        const ctx = inspectRustProject(dir);
        expect(ctx.isWorkspace).toBe(true);
        expect(ctx.workspaceRootDir).toBe(path.resolve(dir));
        const resolvedMembers = ctx.workspaceMembers.map((m) => path.resolve(m)).sort();
        expect(resolvedMembers).toEqual(
          [path.resolve(dir), path.resolve(dir, "crates", "internal")].sort(),
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("resolves the workspace when inspecting from inside the path-dependency member", () => {
      const dir = makeTempDir("rust-root-pkg-nested-");
      writeFile(dir, ".git", "");
      writeFile(
        dir,
        "Cargo.toml",
        '[package]\nname = "root-app"\nversion = "0.1.0"\n\n[workspace]\n\n[dependencies]\ninternal = { path = "crates/internal" }\n',
      );
      writeFile(
        dir,
        "crates/internal/Cargo.toml",
        '[package]\nname = "internal"\nversion = "0.1.0"\n',
      );
      writeFile(dir, "crates/internal/src/lib.rs", "pub fn f() {}\n");

      const nested = path.join(dir, "crates", "internal");
      try {
        const ctx = inspectRustProject(nested);
        expect(ctx.isWorkspace).toBe(true);
        expect(ctx.workspaceRootDir).toBe(path.resolve(dir));
        expect(ctx.workspaceMembers.length).toBe(2);
        expect(ctx.hasSource).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("external member lockfile at workspace root", () => {
    it("finds Cargo.lock at the workspace root for an external member", () => {
      const wsDir = makeTempDir("rust-ext-lock-ws-");
      writeFile(wsDir, ".git", "");
      writeFile(wsDir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
      writeFile(wsDir, "Cargo.lock", "version = 3\n");
      writeFile(wsDir, "crates/alpha/Cargo.toml", '[package]\nname = "alpha"\nversion = "0.1.0"\n');

      const memberDir = makeTempDir("rust-ext-lock-member-");
      writeFile(
        memberDir,
        "Cargo.toml",
        `[package]\nname = "external-member"\nversion = "0.1.0"\nworkspace = ${JSON.stringify(
          wsDir.replace(/\\/g, "/"),
        )}\n`,
      );
      // No Cargo.lock in the member directory or its ancestors.
      try {
        const ctx = inspectRustProject(memberDir);
        expect(ctx.isWorkspace).toBe(true);
        expect(ctx.workspaceRootDir).toBe(path.resolve(wsDir));
        expect(ctx.hasCargoLock).toBe(true);
        expect(ctx.cargoLockDir).toBe(path.resolve(wsDir));
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true });
        fs.rmSync(memberDir, { recursive: true, force: true });
      }
    });
  });

  describe("no-Cargo source scan is bounded (low cost on non-Rust repos)", () => {
    it("does not scan more than maxScanDirsNoCargo when no Cargo manifest exists", () => {
      const dir = makeTempDir("rust-nocargo-bounded-");
      // 50 sibling directories, none containing .rs and no Cargo.toml anywhere.
      for (let i = 0; i < 50; i++) {
        writeFile(dir, `d${i}/file.txt`, "no rust here\n");
      }
      const readSpy = vi.spyOn(fs, "readdirSync");

      try {
        readSpy.mockClear();
        const ctx = inspectRustProject(dir, { maxScanDirsNoCargo: 10 });
        expect(ctx.hasSource).toBe(false);
        expect(ctx.cargoTomlDir).toBeUndefined();
        // Two bounded passes run when no Cargo manifest exists: Cargo-project discovery in the
        // tree, then the source scan. Each is capped at maxScanDirsNoCargo readdir calls.
        expect(readSpy.mock.calls.length).toBeLessThanOrEqual(2 * 10);
      } finally {
        readSpy.mockRestore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("still detects source-only Rust within the no-Cargo bound", () => {
      const dir = makeTempDir("rust-nocargo-found-");
      writeFile(dir, "src/lib.rs", "pub fn f() {}\n");

      try {
        const ctx = inspectRustProject(dir, { maxScanDirsNoCargo: 100 });
        expect(ctx.hasSource).toBe(true);
        expect(ctx.cargoTomlDir).toBeUndefined();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("uses the generous bound (not the no-Cargo bound) for a Cargo project", () => {
      const dir = makeTempDir("rust-cargo-bound-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      // Source nested deeper than the no-Cargo bound would allow.
      writeFile(dir, "a/b/c/d/e/f/lib.rs", "pub fn f() {}\n");
      const readSpy = vi.spyOn(fs, "readdirSync");

      try {
        readSpy.mockClear();
        // A tiny no-Cargo bound must NOT limit a Cargo project's scoped scan.
        const ctx = inspectRustProject(dir, { maxScanDirsNoCargo: 1 });
        expect(ctx.hasSource).toBe(true);
        expect(readSpy.mock.calls.length).toBeGreaterThan(1);
      } finally {
        readSpy.mockRestore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("workspace.dependencies inherited path dependency", () => {
    it("resolves a member's `{ workspace = true }` path dependency from the workspace root", () => {
      const dir = makeTempDir("rust-ws-deps-");
      writeFile(dir, ".git", "");
      writeFile(
        dir,
        "Cargo.toml",
        '[workspace]\nmembers = ["crates/app"]\n\n[workspace.dependencies]\ncore = { path = "crates/core" }\n',
      );
      writeFile(
        dir,
        "crates/app/Cargo.toml",
        '[package]\nname = "app"\nversion = "0.1.0"\n\n[dependencies]\ncore = { workspace = true }\n',
      );
      // core is not listed in members; it is pulled in via the inherited path dependency.
      writeFile(dir, "crates/core/Cargo.toml", '[package]\nname = "core"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        const resolvedMembers = ctx.workspaceMembers.map((m) => path.resolve(m)).sort();
        expect(resolvedMembers).toEqual(
          [path.resolve(dir, "crates", "app"), path.resolve(dir, "crates", "core")].sort(),
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("resolves an inherited path dependency declared in a target-specific table", () => {
      const dir = makeTempDir("rust-ws-deps-target-");
      writeFile(dir, ".git", "");
      writeFile(
        dir,
        "Cargo.toml",
        '[workspace]\nmembers = ["crates/app"]\n\n[workspace.dependencies]\ncore = { path = "crates/core" }\n',
      );
      writeFile(
        dir,
        "crates/app/Cargo.toml",
        '[package]\nname = "app"\nversion = "0.1.0"\n\n[target.\'cfg(unix)\'.dependencies]\ncore = { workspace = true }\n',
      );
      writeFile(dir, "crates/core/Cargo.toml", '[package]\nname = "core"\nversion = "0.1.0"\n');

      try {
        const ctx = inspectRustProject(dir);
        const resolvedMembers = ctx.workspaceMembers.map((m) => path.resolve(m)).sort();
        expect(resolvedMembers).toEqual(
          [path.resolve(dir, "crates", "app"), path.resolve(dir, "crates", "core")].sort(),
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("isWithin() — segment-aware containment", () => {
    it("treats a child directory whose name starts with '..' as inside the root", () => {
      const root = path.resolve(path.sep === "\\" ? "C:\\repo" : "/repo");
      const child = path.join(root, "crates", "..shared");
      expect(isWithin(root, child)).toBe(true);
      expect(isWithin(root, root)).toBe(true);
    });

    it("rejects a real parent directory and unrelated siblings", () => {
      const root = path.resolve(path.sep === "\\" ? "C:\\repo" : "/repo");
      expect(isWithin(root, path.join(root, ".."))).toBe(false);
      expect(isWithin(root, path.join(root, "..", "other"))).toBe(false);
    });

    it("detects the workspace for a member directory named '..shared'", () => {
      const dir = makeTempDir("rust-dotdot-member-");
      writeFile(dir, ".git", "");
      writeFile(dir, "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n');
      writeFile(
        dir,
        "crates/..shared/Cargo.toml",
        '[package]\nname = "shared"\nversion = "0.1.0"\n',
      );

      const nested = path.join(dir, "crates", "..shared");
      try {
        const ctx = inspectRustProject(nested);
        expect(ctx.isWorkspace).toBe(true);
        expect(ctx.workspaceRootDir).toBe(path.resolve(dir));
        const resolvedMembers = ctx.workspaceMembers.map((m) => path.resolve(m));
        expect(resolvedMembers).toContain(path.resolve(nested));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});


