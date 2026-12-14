import { z } from "zod";
import type {
  ComponentDefinition,
  DesiredFile,
  JsonKeyEdit,
  PackageSpec,
} from "../../core/types.js";
import { presetPackage } from "../versions.js";

const optionsSchema = z.object({
  react: z.boolean(),
  propertyBased: z.boolean(),
  mutationTesting: z.boolean(),
});

type TestHarnessOptions = z.infer<typeof optionsSchema>;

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
  planArtifacts(ctx) {
    const files: DesiredFile[] = [
      {
        path: "vitest.config.ts",
        ownership: "scaffold-once",
        content: buildVitestConfig(ctx.options.react),
      },
      {
        path: "tests/helpers/temp-dir.ts",
        ownership: "scaffold-once",
        content: TEMP_DIR_HELPER,
      },
    ];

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
      jsonPatches: [
        {
          path: "package.json",
          edits: scriptEdits,
        },
      ],
      packages,
    };
  },
};
