import fs from "node:fs";
import path from "node:path";

import type {
  AdapterDetectionResult,
  ExecutionTask,
  ProjectContext,
  VitePlusState,
} from "@/autofix/types";

import { resolveProjectBinary } from "@/autofix/executable-resolver";
import { hasVitePlusDependency, type JsProjectEnvironment } from "@/javascript-env";

import {
  BaseToolAdapter,
  AdapterConfig,
  detectToolAvailability,
  type DetectToolOptions,
} from "./base-adapter";
import { hasVitePlusScript } from "./vite-plus-detector";

export { detectToolAvailability, type DetectToolOptions };

export async function resolveVitePlusState(context: {
  cwd: string;
  javascript?: { env: JsProjectEnvironment; vitePlusState?: VitePlusState };
}): Promise<VitePlusState> {
  const pkg = context.javascript?.env?.packageJson;
  const hasDep = hasVitePlusDependency(pkg);
  const hasConfig = vitePlusConfig.configFiles.some((f) =>
    fs.existsSync(path.join(context.cwd, f)),
  );
  const hasVpScript = hasVitePlusScript(pkg?.scripts);
  const resolvedBin = await resolveProjectBinary(context.cwd, "vp");
  const hasExec = Boolean(resolvedBin);
  return { hasDep, hasConfig, hasVpScript, hasExec };
}

function vitePlusDetect(state: VitePlusState, context: ProjectContext): AdapterDetectionResult {
  const { hasDep, hasConfig, hasVpScript, hasExec } = state;
  const hasSource = Boolean(context.javascript?.hasSource);
  const hasManifest = Boolean(context.javascript?.env?.hasPackageJson);

  if (hasDep) {
    return {
      detected: true,
      reason: "Vite+ dependency and/or configuration detected",
      hasConfig,
      hasDependency: true,
      isExecutableAvailable: hasExec,
      isEligible: true,
    };
  }

  if (hasConfig && hasVpScript && hasExec) {
    return {
      detected: true,
      reason: "Vite+ configuration detected and executable available",
      hasConfig: true,
      hasDependency: false,
      isExecutableAvailable: true,
      isEligible: true,
    };
  }

  if (hasSource && hasExec) {
    return {
      detected: true,
      reason: "JavaScript/TypeScript source detected and Vite+ executable available in environment",
      hasConfig: false,
      hasDependency: false,
      isExecutableAvailable: true,
      isEligible: true,
    };
  }

  // Default fallback: JavaScript/TypeScript source inside a package workspace gets
  // Vite+ lint/format even when no explicit tool covers the capability and no `vp`
  // binary exists yet. Execution provisions the pinned vite-plus package via npx
  // in that case (see tool-provisioning.ts). A package.json workspace is required
  // for the npx-provisioned binary: `vp` launched through npx fails workspace
  // resolution ("Package not found in workspace") without one.
  if (hasSource && hasManifest) {
    return {
      detected: true,
      reason: "JavaScript/TypeScript source detected; Vite+ is the default lint/format fallback",
      hasConfig,
      hasDependency: false,
      isExecutableAvailable: false,
      isEligible: true,
    };
  }

  if (hasSource) {
    return {
      detected: false,
      reason:
        "JavaScript source detected but no package.json workspace is available for the Vite+ default fallback",
      hasConfig,
      hasDependency: false,
      isExecutableAvailable: false,
      isEligible: false,
    };
  }

  return {
    detected: false,
    reason: "no Vite+ dependency, configuration, or executable available",
    hasConfig,
    hasDependency: false,
    isExecutableAvailable: false,
    isEligible: false,
  };
}

function vitePlusPlan(_state: VitePlusState, context: ProjectContext): ExecutionTask[] {
  return [
    {
      id: "vite-plus-fmt",
      toolId: "vite-plus",
      toolName: "Vite+",
      requiredPackage: "vite-plus",
      capability: "format",
      executable: "vp",
      args: ["fmt"],
      cwd: context.cwd,
      description: "Vite+: vp fmt",
    },
    {
      id: "vite-plus-lint-fix",
      toolId: "vite-plus",
      toolName: "Vite+",
      requiredPackage: "vite-plus",
      capability: "lint",
      executable: "vp",
      args: ["lint", "--fix"],
      cwd: context.cwd,
      description: "Vite+: vp lint --fix",
    },
  ];
}

const vitePlusConfig: AdapterConfig = {
  id: "vite-plus",
  name: "Vite+",
  capabilities: ["autofix", "format", "lint"],
  executable: "vp",
  requiredPackage: "vite-plus",
  configFiles: ["vite.config.ts", "vite.config.js", "vite.config.mjs", "vite.config.cjs"],
  fixTasks: [
    {
      id: "vite-plus-fmt",
      capability: "format",
      executable: "vp",
      args: ["fmt"],
      description: "Vite+: vp fmt",
    },
    {
      id: "vite-plus-lint-fix",
      capability: "lint",
      executable: "vp",
      args: ["lint", "--fix"],
      description: "Vite+: vp lint --fix",
    },
  ],
};

export class VitePlusAdapter extends BaseToolAdapter {
  constructor() {
    super(vitePlusConfig);
  }

  private async getState(context: ProjectContext): Promise<VitePlusState | undefined> {
    const state = context.javascript?.vitePlusState;
    if (state) {
      return state;
    }
    if (!context.javascript?.env) {
      return undefined;
    }
    return resolveVitePlusState(context);
  }

  public async detect(context: ProjectContext): Promise<AdapterDetectionResult> {
    const state = await this.getState(context);
    if (!state) {
      return {
        detected: false,
        reason: "no Vite+ dependency, configuration, or executable available",
        hasConfig: false,
        hasDependency: false,
        isExecutableAvailable: false,
        isEligible: false,
      };
    }
    return vitePlusDetect(state, context);
  }

  public async plan(context: ProjectContext): Promise<ExecutionTask[]> {
    const state = await this.getState(context);
    if (!state) {
      return [];
    }
    return vitePlusPlan(state, context);
  }
}

interface BiomeSectionCapabilities {
  format: boolean;
  lint: boolean;
  assist: boolean;
}

function parseJsonc(content: string): unknown {
  const stripped = content
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
    .replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(stripped);
}

function readBiomeCapabilities(cwd: string): BiomeSectionCapabilities {
  const configFile = ["biome.json", "biome.jsonc"].find((file) =>
    fs.existsSync(path.join(cwd, file)),
  );
  if (!configFile) return { format: true, lint: true, assist: true };

  let parsed: unknown;
  try {
    parsed = parseJsonc(fs.readFileSync(path.join(cwd, configFile), "utf8"));
  } catch {
    // Unreadable/invalid configuration: keep the legacy behavior of allowing
    // Biome to report its own capabilities rather than silently dropping tasks.
    return { format: true, lint: true, assist: true };
  }

  if (!parsed || typeof parsed !== "object") {
    return { format: true, lint: true, assist: true };
  }

  const config = parsed as Record<string, unknown>;
  // Biome enables formatter, linter, and assist by default. A section is only
  // considered disabled when it explicitly sets `enabled: false`; a missing
  // section (or any value other than `enabled: false`) keeps the default.
  const sectionEnabled = (section: unknown): boolean => {
    if (section && typeof section === "object") {
      return (section as { enabled?: unknown }).enabled !== false;
    }
    return true;
  };

  return {
    format: sectionEnabled(config.formatter),
    lint: sectionEnabled(config.linter),
    assist: sectionEnabled(config.assist),
  };
}

const biomeConfig: AdapterConfig = {
  id: "biome",
  name: "Biome",
  capabilities: ["format", "lint", "assist"],
  executable: "biome",
  requiredPackage: "@biomejs/biome",
  extraPackages: ["biome"],
  configFiles: ["biome.json", "biome.jsonc"],
  fixTasks: [
    {
      id: "biome-format-fix",
      capability: "format",
      executable: "biome",
      args: ["format", "--write", "."],
      description: "Biome: format --write .",
    },
    {
      id: "biome-lint-fix",
      capability: "lint",
      executable: "biome",
      args: ["lint", "--write", "."],
      description: "Biome: lint --write .",
    },
    {
      id: "biome-assist-fix",
      capability: "assist",
      executable: "biome",
      args: ["check", "--write", "--formatter-enabled=false", "--linter-enabled=false", "."],
      description: "Biome: safe assist actions (--write)",
    },
  ],
};

export class BiomeAdapter extends BaseToolAdapter {
  constructor() {
    super(biomeConfig);
  }

  protected plannedTasksFor(context: ProjectContext): ExecutionTask[] {
    const capabilities = readBiomeCapabilities(context.cwd);
    const enabled: Record<string, boolean> = {
      format: capabilities.format,
      lint: capabilities.lint,
      assist: capabilities.assist,
    };
    return super.plannedTasksFor(context).filter((task) => enabled[task.capability] !== false);
  }
}

const prettierConfig: AdapterConfig = {
  id: "prettier",
  name: "Prettier",
  capabilities: ["format"],
  executable: "prettier",
  requiredPackage: "prettier",
  configFiles: [
    ".prettierrc",
    ".prettierrc.json",
    ".prettierrc.yml",
    ".prettierrc.yaml",
    ".prettierrc.json5",
    ".prettierrc.js",
    ".prettierrc.cjs",
    ".prettierrc.mjs",
    "prettier.config.js",
    "prettier.config.cjs",
    "prettier.config.mjs",
  ],
  pkgConfigKeys: ["prettier"],
  fixTasks: [
    {
      id: "prettier-format",
      capability: "format",
      executable: "prettier",
      args: ["--write", "."],
      description: "Prettier: format",
    },
  ],
};

export class PrettierAdapter extends BaseToolAdapter {
  constructor() {
    super(prettierConfig);
  }
}

const eslintConfig: AdapterConfig = {
  id: "eslint",
  name: "ESLint",
  capabilities: ["lint"],
  executable: "eslint",
  requiredPackage: "eslint",
  configFiles: [
    "eslint.config.js",
    "eslint.config.mjs",
    "eslint.config.cjs",
    "eslint.config.ts",
    ".eslintrc",
    ".eslintrc.js",
    ".eslintrc.cjs",
    ".eslintrc.json",
    ".eslintrc.yaml",
    ".eslintrc.yml",
  ],
  pkgConfigKeys: ["eslintConfig"],
  fixTasks: [
    {
      id: "eslint-lint-fix",
      capability: "lint",
      executable: "eslint",
      args: ["--fix", "."],
      description: "ESLint: lint autofix",
    },
  ],
};

export class EslintAdapter extends BaseToolAdapter {
  constructor() {
    super(eslintConfig);
  }
}

const oxlintConfig: AdapterConfig = {
  id: "oxlint",
  name: "Oxlint",
  capabilities: ["lint"],
  executable: "oxlint",
  requiredPackage: "oxlint",
  configFiles: [".oxlintrc.json", "oxlint.json", "oxlint.config.ts", "oxlint.config.js"],
  fixTasks: [
    {
      id: "oxlint-lint-fix",
      capability: "lint",
      executable: "oxlint",
      args: ["--fix", "."],
      description: "Oxlint: lint autofix",
    },
  ],
};

export class OxlintAdapter extends BaseToolAdapter {
  constructor() {
    super(oxlintConfig);
  }
}

const oxfmtConfig: AdapterConfig = {
  id: "oxfmt",
  name: "Oxfmt",
  capabilities: ["format"],
  executable: "oxfmt",
  requiredPackage: "oxfmt",
  configFiles: [".oxfmtrc.json", "oxfmt.json", "oxfmt.config.ts", "oxfmt.config.js"],
  fixTasks: [
    {
      id: "oxfmt-format",
      capability: "format",
      executable: "oxfmt",
      args: ["--write", "."],
      description: "Oxfmt: format",
    },
  ],
};

export class OxfmtAdapter extends BaseToolAdapter {
  constructor() {
    super(oxfmtConfig);
  }
}
