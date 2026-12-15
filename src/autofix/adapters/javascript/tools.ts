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

  return {
    detected: false,
    reason: "no Vite+ dependency, configuration, or executable available",
    hasConfig: false,
    hasDependency: false,
    isExecutableAvailable: false,
    isEligible: false,
  };
}

function vitePlusPlan(
  state: VitePlusState,
  context: ProjectContext,
): ExecutionTask[] {
  const { hasDep, hasConfig, hasVpScript, hasExec } = state;

  if (!hasDep && hasConfig && hasVpScript && !hasExec) {
    return [];
  }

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

  public async detect(context: ProjectContext): Promise<AdapterDetectionResult> {
    const state = context.javascript?.vitePlusState;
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
    const state = context.javascript?.vitePlusState;
    if (!state) {
      return [];
    }
    return vitePlusPlan(state, context);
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
