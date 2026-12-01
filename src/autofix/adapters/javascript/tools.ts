import fs from "node:fs";
import path from "node:path";

import type {
  AdapterDetectionResult,
  ExecutionMode,
  ExecutionTask,
  ProjectContext,
} from "@/autofix/types";

import { resolveProjectBinary } from "@/autofix/executable-resolver";
import { hasVitePlusDependency } from "@/javascript-env";

import {
  BaseToolAdapter,
  AdapterConfig,
  detectToolAvailability,
  type DetectToolOptions,
} from "./base-adapter";
import { hasVitePlusScript } from "./vite-plus-detector";

export { detectToolAvailability, type DetectToolOptions };

interface VitePlusState {
  hasDep: boolean;
  hasConfig: boolean;
  hasVpScript: boolean;
  hasExec: boolean;
}

async function resolveVitePlusState(context: ProjectContext): Promise<VitePlusState> {
  const pkg = context.javascript?.env.packageJson;
  const hasDep = hasVitePlusDependency(pkg);
  const hasConfig = vitePlusConfig.configFiles.some((f) =>
    fs.existsSync(path.join(context.cwd, f)),
  );
  const hasVpScript = hasVitePlusScript(pkg?.scripts);
  const resolvedBin = await resolveProjectBinary(context.cwd, "vp");
  const hasExec = Boolean(resolvedBin);
  return { hasDep, hasConfig, hasVpScript, hasExec };
}

function vitePlusDetect(state: VitePlusState): AdapterDetectionResult {
  const { hasDep, hasConfig, hasVpScript, hasExec } = state;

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

  if (hasConfig && hasVpScript) {
    if (hasExec) {
      return {
        detected: true,
        reason: "Vite+ configuration detected and executable available",
        hasConfig: true,
        hasDependency: false,
        isExecutableAvailable: true,
        isEligible: true,
      };
    }
    return {
      detected: false,
      reason: "Vite+ script detected but executable is unavailable and dependency is not declared",
      hasConfig: true,
      hasDependency: false,
      isExecutableAvailable: false,
      isEligible: false,
    };
  }

  return {
    detected: false,
    reason: "no Vite+ dependency or configuration",
    hasConfig,
    hasDependency: false,
    isExecutableAvailable: false,
    isEligible: false,
  };
}

function vitePlusPlan(
  state: VitePlusState,
  context: ProjectContext,
  mode: ExecutionMode,
): ExecutionTask[] {
  const { hasDep, hasConfig, hasVpScript, hasExec } = state;

  if (!hasDep && hasConfig && hasVpScript && !hasExec) {
    return [];
  }

  if (mode === "fix") {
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
        mode: "fix",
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
        mode: "fix",
        description: "Vite+: vp lint --fix",
      },
    ];
  }

  return [
    {
      id: "vite-plus-fmt-check",
      toolId: "vite-plus",
      toolName: "Vite+",
      requiredPackage: "vite-plus",
      capability: "format",
      executable: "vp",
      args: ["fmt", "--check"],
      cwd: context.cwd,
      mode: "check",
      description: "Vite+: vp fmt --check",
    },
    {
      id: "vite-plus-lint",
      toolId: "vite-plus",
      toolName: "Vite+",
      requiredPackage: "vite-plus",
      capability: "lint",
      executable: "vp",
      args: ["lint"],
      cwd: context.cwd,
      mode: "check",
      description: "Vite+: vp lint",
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
  checkTasks: [
    {
      id: "vite-plus-fmt-check",
      capability: "format",
      executable: "vp",
      args: ["fmt", "--check"],
      description: "Vite+: vp fmt --check",
    },
    {
      id: "vite-plus-lint",
      capability: "lint",
      executable: "vp",
      args: ["lint"],
      description: "Vite+: vp lint",
    },
  ],
};

export class VitePlusAdapter extends BaseToolAdapter {
  private cachedState: VitePlusState | null = null;

  constructor() {
    super(vitePlusConfig);
  }

  public async detect(context: ProjectContext): Promise<AdapterDetectionResult> {
    // Resolve Vite+ state once per run and cache it so plan() can reuse it
    // without re-inspecting the filesystem or re-resolving the `vp` binary.
    this.cachedState = await resolveVitePlusState(context);
    return vitePlusDetect(this.cachedState);
  }

  public async plan(context: ProjectContext, mode: ExecutionMode): Promise<ExecutionTask[]> {
    const state = this.cachedState ?? (await resolveVitePlusState(context));
    return vitePlusPlan(state, context, mode);
  }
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
  checkTasks: [
    {
      id: "biome-format-check",
      capability: "format",
      executable: "biome",
      args: ["format", "."],
      description: "Biome: format .",
    },
    {
      id: "biome-lint-check",
      capability: "lint",
      executable: "biome",
      args: ["lint", "."],
      description: "Biome: lint .",
    },
    {
      id: "biome-assist-check",
      capability: "assist",
      executable: "biome",
      args: ["check", "--formatter-enabled=false", "--linter-enabled=false", "."],
      description: "Biome: check assist actions",
    },
  ],
};

export class BiomeAdapter extends BaseToolAdapter {
  constructor() {
    super(biomeConfig);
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
  checkTasks: [
    {
      id: "prettier-check",
      capability: "format",
      executable: "prettier",
      args: ["--check", "."],
      description: "Prettier: format check",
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
  checkTasks: [
    {
      id: "eslint-lint-check",
      capability: "lint",
      executable: "eslint",
      args: ["."],
      description: "ESLint: lint check",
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
  checkTasks: [
    {
      id: "oxlint-lint-check",
      capability: "lint",
      executable: "oxlint",
      args: ["."],
      description: "Oxlint: lint check",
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
  checkTasks: [
    {
      id: "oxfmt-check",
      capability: "format",
      executable: "oxfmt",
      args: ["--check", "."],
      description: "Oxfmt: format check",
    },
  ],
};

export class OxfmtAdapter extends BaseToolAdapter {
  constructor() {
    super(oxfmtConfig);
  }
}
