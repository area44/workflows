import { defineConfig } from "vite-plus";

const ignorePatterns = [
  "*.min.*",
  "*.map",
  "**/public",
  "**/build",
  "**/dist",
  "**/out",
  "**/.agents",
  "**/.github",
  "**/.next",
  "**/.astro",
  "**/.netlify",
  "**/*.gen.*",
  "skill-lock.json",
  "lockfile-templates.json",
];

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    ignorePatterns,
    sortImports: {
      groups: [
        "type-import",
        ["value-builtin", "value-external"],
        "type-internal",
        "value-internal",
        ["type-parent", "type-sibling", "type-index"],
        ["value-parent", "value-sibling", "value-index"],
        "unknown",
      ],
    },
  },
  resolve: {
    tsconfigPaths: true,
  },
  lint: {
    ignorePatterns,
    plugins: [
      "typescript",
      "unicorn",
      "react",
      "react-perf",
      "import",
      "jsx-a11y",
      "node",
      "promise",
      "vitest",
      "vue",
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  test: {
    globals: true,
    include: ["tests/**/*.test.ts"],
    // Integration and E2E suites plan real projects and spawn toolchains. The default
    // 5s timeout is too tight when many workers run in parallel; 20s preserves failure
    // detection for genuinely hung commands without masking slow-but-valid runs.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
  pack: [
    {
      entry: { "environment-resolver": "src/environment-resolver.ts" },
      outDir: "dist",
      format: "esm",
      minify: true,
      platform: "node",
    },
    {
      entry: { autofix: "src/autofix/index.ts" },
      outDir: "dist",
      format: "esm",
      minify: true,
      platform: "node",
    },
    {
      entry: { "site-variables": "src/pages/site-variables.ts" },
      outDir: "dist/pages",
      format: "esm",
      minify: true,
      platform: "node",
    },
    {
      entry: { "build-command": "src/pages/build-command.ts" },
      outDir: "dist/pages",
      format: "esm",
      minify: true,
      platform: "node",
    },
  ],
});
