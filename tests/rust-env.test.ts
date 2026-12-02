import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@actions/core");

import {
  DEFAULT_EXCLUDED_DIRS,
  findRustProjectContext,
  hasRustProject,
  hasRustSource,
  inspectRustProject,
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

    it("skips vendor/ directories", () => {
      const dir = makeTempDir("rust-skip-vendor-");
      writeFile(dir, "vendor/dep/src/lib.rs", "pub fn vendored() {}\n");

      try {
        expect(hasRustSource(dir)).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("skips generated/ directories", () => {
      const dir = makeTempDir("rust-skip-generated-");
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

    it("exposes a default excluded-directories list including target and vendor", () => {
      expect(DEFAULT_EXCLUDED_DIRS).toContain("target");
      expect(DEFAULT_EXCLUDED_DIRS).toContain("vendor");
      expect(DEFAULT_EXCLUDED_DIRS).toContain(".git");
      expect(DEFAULT_EXCLUDED_DIRS).toContain("generated");
    });
  });

  describe("findRustProjectContext()", () => {
    it("is an alias for inspectRustProject()", () => {
      const dir = makeTempDir("rust-find-ctx-");
      writeFile(dir, "Cargo.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');

      try {
        const ctx = findRustProjectContext(dir);
        expect(ctx.cargoToml?.success).toBe(true);
        expect(ctx.projectDir).toBe(path.resolve(dir));
      } finally {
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
});
