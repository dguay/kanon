import { z } from "zod";
import { staticConfigMergeTask } from "../../core/static-config-merge.js";
import type {
  ComponentDefinition,
  DesiredFile,
  JsonKeyEdit,
  PackageSpec,
  ToolConfigKind,
} from "../../core/types.js";
import { detectExistingConfig, pickMergeTarget, presetPackages } from "../brownfield-config.js";
import { presetPackage } from "../versions.js";

const optionsSchema = z.object({
  react: z.boolean(),
  propertyBased: z.boolean(),
  mutationTesting: z.boolean(),
});

type TestHarnessOptions = z.infer<typeof optionsSchema>;

/** Any existing test runner config. Jest is a different tool, so only Vitest configs offer Merge/wire preset. */
const TEST_RUNNER_KINDS: ReadonlySet<ToolConfigKind> = new Set(["vitest", "jest"]);
const MERGEABLE_KINDS: ReadonlySet<ToolConfigKind> = new Set(["vitest"]);
const BASE_PRESET_SPECIFIER = "./.kanon/vitest.base.mjs";
const MERGE_TASK_VERSION = 1;
/** Vitest's own config lookup order. */
const CONFIG_PRECEDENCE = ["vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs"];

/** Managed Vitest preset wired into an existing vitest.config.* via `mergeConfig` (repo settings win). */
function buildVitestPreset(react: boolean): string {
  return `// Managed by kanon (test-harness). Wire it into your vitest.config.* with mergeConfig; your own settings win.
/** @type {import("vitest/config").UserConfig} */
export const kanonVitestConfig = {
  test: {
    environment: "${react ? "jsdom" : "node"}",
  },
};
`;
}

const VITEST_PRESET_TYPES = `// Managed by kanon (test-harness). Types for ./vitest.base.mjs so TypeScript vitest configs can import it.
import type { UserConfig } from "vitest/config";

export declare const kanonVitestConfig: UserConfig;
`;

function vitestMergeSnippet(target: string): string {
  return [
    `// 1. Add at the top of ${target}:`,
    `import { defineConfig, mergeConfig } from "vitest/config";`,
    `import { kanonVitestConfig } from "${BASE_PRESET_SPECIFIER}";`,
    "",
    "// 2. Wrap your existing config so the kanon preset comes first and every existing setting still wins:",
    "export default mergeConfig(",
    "  kanonVitestConfig,",
    "  defineConfig({",
    "    // ...your existing test options stay here unchanged",
    "  }),",
    ");",
    "",
  ].join("\n");
}

function buildVitestConfig(react: boolean): string {
  const include = react ? `["tests/**/*.test.ts", "tests/**/*.test.tsx"]` : `["tests/**/*.test.ts"]`;
  return `import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "${react ? "jsdom" : "node"}",
    include: ${include},
  },
});
`;
}

const TEMP_DIR_HELPER = `import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export function withTempDir<T>(prefix: string, run: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
`;

const STRYKER_CONFIG = `/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: "vitest",
  mutate: ["src/**/*.ts", "!src/**/*.test.ts"],
  reporters: ["clear-text", "progress"],
  coverageAnalysis: "perTest",
};
`;

export const testHarnessComponent: ComponentDefinition<TestHarnessOptions> = {
  id: "test-harness",
  layer: 3,
  mode: "cli",
  summary:
    "Official Vitest setup (with @testing-library/react + jsdom for React) plus optional fast-check and Stryker mutation testing",
  stacks: ["typescript"],
  defaultSelected: true,
  templateVersion: 2,
  optionsSchema,
  defaultOptions(facts) {
    return {
      react: facts.frameworks.includes("react"),
      propertyBased: false,
      mutationTesting: false,
    };
  },
  detectBrownfield(ctx) {
    return detectExistingConfig({
      facts: ctx.facts,
      templatesDir: ctx.templatesDir,
      kinds: TEST_RUNNER_KINDS,
      mergeableKinds: MERGEABLE_KINDS,
      majorGuardPackage: "vitest",
    });
  },
  planArtifacts(ctx) {
    if (ctx.brownfield?.resolution === "adopt") {
      // Adopt as-is (the default for Jest): no Vitest config or packages, and never a mismatched "test": "vitest run".
      return { files: [] };
    }

    const files: DesiredFile[] = [];
    // Merge/wire keeps the existing vitest.config.*; importing the managed preset is queued as a merge task.
    const mergeTarget = pickMergeTarget(ctx.brownfield, CONFIG_PRECEDENCE);
    if (mergeTarget === undefined) {
      files.push({
        path: "vitest.config.ts",
        ownership: "scaffold-once",
        content: buildVitestConfig(ctx.options.react),
      });
    } else {
      files.push(
        { path: ".kanon/vitest.base.mjs", ownership: "managed", content: buildVitestPreset(ctx.options.react) },
        { path: ".kanon/vitest.base.d.mts", ownership: "managed", content: VITEST_PRESET_TYPES },
      );
    }
    files.push({
      path: "tests/helpers/temp-dir.ts",
      ownership: "scaffold-once",
      content: TEMP_DIR_HELPER,
    });

    if (ctx.facts.packageManager === "pnpm") {
      files.push({
        path: "pnpm-workspace.yaml",
        ownership: "scaffold-once",
        content: "allowBuilds:\n  esbuild: true\n",
      });
    }

    const packages: PackageSpec[] = [
      presetPackage(ctx.templatesDir, "vitest"),
      presetPackage(ctx.templatesDir, "@types/node"),
    ];
    if (ctx.options.react) {
      packages.push(
        presetPackage(ctx.templatesDir, "@testing-library/react"),
        presetPackage(ctx.templatesDir, "jsdom"),
      );
    }
    if (ctx.options.propertyBased) {
      packages.push(presetPackage(ctx.templatesDir, "fast-check"));
    }
    if (ctx.options.mutationTesting) {
      files.push({
        path: "stryker.config.mjs",
        ownership: "scaffold-once",
        content: STRYKER_CONFIG,
      });
      packages.push(
        presetPackage(ctx.templatesDir, "@stryker-mutator/core"),
        presetPackage(ctx.templatesDir, "@stryker-mutator/vitest-runner"),
      );
    }

    const scriptEdits: JsonKeyEdit[] = [
      {
        path: ["scripts", "test"],
        value: "vitest run",
        strategy: "set-if-absent",
      },
    ];
    if (ctx.options.mutationTesting) {
      scriptEdits.push({
        path: ["scripts", "test:mutate"],
        value: "stryker run",
        strategy: "set-if-absent",
      });
    }

    return {
      files,
      ...(mergeTarget !== undefined
        ? {
            agentTask: staticConfigMergeTask({
              target: mergeTarget,
              references: [BASE_PRESET_SPECIFIER],
              snippet: vitestMergeSnippet(mergeTarget),
              toolLabel: "Vitest config",
              templateVersion: MERGE_TASK_VERSION,
            }),
          }
        : {}),
      jsonPatches: [
        {
          path: "package.json",
          edits: scriptEdits,
        },
      ],
      packages: presetPackages(packages, ctx.facts, ctx.brownfield),
    };
  },
};
