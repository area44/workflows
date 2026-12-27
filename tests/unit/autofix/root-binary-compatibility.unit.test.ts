import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { JsPackageManifest } from "@/javascript-env";

import { rootBinaryIsCompatibleWithMember } from "@/autofix/tool-provisioning";

let tempRoot: string | undefined;

function makeProject(): string {
  tempRoot ??= fs.mkdtempSync(path.join(os.tmpdir(), "root-binary-compat-"));
  return tempRoot;
}

function writePackageJson(dir: string, manifest: JsPackageManifest): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest, null, 2));
}

function writeInstalledVersion(rootScope: string, pkgName: string, version: string): void {
  const pkgDir = path.join(rootScope, "node_modules", ...pkgName.split("/"));
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: pkgName, version }));
}

afterEach(() => {
  if (tempRoot && fs.existsSync(tempRoot)) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
  tempRoot = undefined;
});

describe("rootBinaryIsCompatibleWithMember", () => {
  it("accepts semver ranges that intersect and whose installed root version satisfies the member", () => {
    const root = makeProject();
    const memberDir = path.join(root, "packages", "a");
    writePackageJson(root, {
      name: "root",
      private: true,
      dependencies: { tool: ">=7.0.0 <10.0.0" },
    });
    writePackageJson(memberDir, { name: "a", private: true, dependencies: { tool: "^8.0.0" } });
    writeInstalledVersion(root, "tool", "8.5.0");

    expect(
      rootBinaryIsCompatibleWithMember(
        { name: "a", dependencies: { tool: "^8.0.0" } },
        { name: "root", dependencies: { tool: ">=7.0.0 <10.0.0" } },
        "tool",
        root,
        memberDir,
      ),
    ).toBe(true);
  });

  it("rejects a root whose installed version does not satisfy the member range even when ranges intersect", () => {
    const root = makeProject();
    const memberDir = path.join(root, "packages", "a");
    writePackageJson(root, {
      name: "root",
      private: true,
      dependencies: { tool: ">=7.0.0 <10.0.0" },
    });
    writePackageJson(memberDir, { name: "a", private: true, dependencies: { tool: "^8.0.0" } });
    writeInstalledVersion(root, "tool", "9.5.0");

    expect(
      rootBinaryIsCompatibleWithMember(
        { name: "a", dependencies: { tool: "^8.0.0" } },
        { name: "root", dependencies: { tool: ">=7.0.0 <10.0.0" } },
        "tool",
        root,
        memberDir,
      ),
    ).toBe(false);
  });

  it("rejects disjoint semver ranges", () => {
    const root = makeProject();
    const memberDir = path.join(root, "packages", "a");
    writeInstalledVersion(root, "tool", "8.5.0");

    expect(
      rootBinaryIsCompatibleWithMember(
        { name: "a", dependencies: { tool: "^9.0.0" } },
        { name: "root", dependencies: { tool: "^8.0.0" } },
        "tool",
        root,
        memberDir,
      ),
    ).toBe(false);
  });

  it("fails closed for file: specifiers even when paths match", () => {
    const root = makeProject();
    const memberDir = path.join(root, "packages", "a");

    // file: copies may be stale, so fail closed regardless of path equality.
    expect(
      rootBinaryIsCompatibleWithMember(
        { name: "a", dependencies: { tool: "file:../../shared" } },
        { name: "root", dependencies: { tool: "file:./shared" } },
        "tool",
        root,
        memberDir,
      ),
    ).toBe(false);
  });

  it("allows link: specifiers that resolve to the same path", () => {
    const root = makeProject();
    const memberDir = path.join(root, "packages", "a");

    expect(
      rootBinaryIsCompatibleWithMember(
        { name: "a", dependencies: { tool: "link:../../shared" } },
        { name: "root", dependencies: { tool: "link:./shared" } },
        "tool",
        root,
        memberDir,
      ),
    ).toBe(true);

    // Identical relative specifiers resolve differently from the two directories.
    expect(
      rootBinaryIsCompatibleWithMember(
        { name: "a", dependencies: { tool: "link:../shared" } },
        { name: "root", dependencies: { tool: "link:./shared" } },
        "tool",
        root,
        memberDir,
      ),
    ).toBe(false);
  });

  it("fails closed when file: and link: protocols differ", () => {
    const root = makeProject();
    const memberDir = path.join(root, "packages", "a");

    expect(
      rootBinaryIsCompatibleWithMember(
        { name: "a", dependencies: { tool: "file:../../shared" } },
        { name: "root", dependencies: { tool: "link:./shared" } },
        "tool",
        root,
        memberDir,
      ),
    ).toBe(false);
  });

  it("fails closed for workspace protocol specifiers", () => {
    const root = makeProject();
    const memberDir = path.join(root, "packages", "a");

    expect(
      rootBinaryIsCompatibleWithMember(
        { name: "a", dependencies: { tool: "workspace:*" } },
        { name: "root", dependencies: { tool: "workspace:*" } },
        "tool",
        root,
        memberDir,
      ),
    ).toBe(false);
  });

  it("fails closed for remote git and tarball specifiers", () => {
    const root = makeProject();
    const memberDir = path.join(root, "packages", "a");

    expect(
      rootBinaryIsCompatibleWithMember(
        { name: "a", dependencies: { tool: "git+https://example.com/tool.git" } },
        { name: "root", dependencies: { tool: "git+https://example.com/tool.git" } },
        "tool",
        root,
        memberDir,
      ),
    ).toBe(false);
  });
});
