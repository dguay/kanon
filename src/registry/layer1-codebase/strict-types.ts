import { z } from "zod";
import { staticConfigMergeTask } from "../../core/static-config-merge.js";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition, DesiredFile, ToolConfigKind } from "../../core/types.js";
import { detectExistingConfig, pickMergeTarget, presetPackages } from "../brownfield-config.js";
import { presetPackage } from "../versions.js";

const optionsSchema = z.object({
  react: z.boolean(),
});

type StrictTypesOptions = z.infer<typeof optionsSchema>;

const TSCONFIG_KINDS: ReadonlySet<ToolConfigKind> = new Set(["tsconfig"]);
const BASE_PRESET_PATH = "./.kanon/tsconfig.base.json";
const MERGE_TASK_VERSION = 1;

/** Exact copy-paste snippet that makes an existing tsconfig.json extend kanon's strict preset. */
function tsconfigMergeSnippet(): string {
  return [
    `// In tsconfig.json, list kanon's strict preset first in "extends" (TypeScript 5+ accepts an array).`,
    "// Keep any base you already extend after it, and keep compilerOptions, include, and references unchanged:",
    "{",
    `  "extends": ["${BASE_PRESET_PATH}"],`,
    "  // or, when tsconfig.json already extends a base config:",
    `  // "extends": ["${BASE_PRESET_PATH}", "<your existing base>"],`,
    `  "compilerOptions": { /* your existing options stay here and win over the preset */ }`,
    "}",
    "",
  ].join("\n");
}

export const strictTypesComponent: ComponentDefinition<StrictTypesOptions> = {
  id: "strict-types",
  layer: 1,
  mode: "cli",
  summary: "Strict TypeScript preset extending @total-typescript/tsconfig and @tsconfig/strictest",
  stacks: ["typescript"],
  defaultSelected: true,
  templateVersion: 1,
  optionsSchema,
  defaultOptions(facts) {
    return {
      react: facts.frameworks.includes("react"),
    };
  },
  detectBrownfield(ctx) {
    // TypeScript < 5 cannot extend an array of configs (as the kanon preset does), so the major guard doubles as the
    // TypeScript compatibility check.
    return detectExistingConfig({
      facts: ctx.facts,
      templatesDir: ctx.templatesDir,
      kinds: TSCONFIG_KINDS,
      mergeableKinds: TSCONFIG_KINDS,
      majorGuardPackage: "typescript",
    });
  },
  planArtifacts(ctx) {
    if (ctx.brownfield?.resolution === "adopt") {
      // Adopt as-is: no orphaned .kanon/tsconfig.base.json, no TypeScript packages, no typecheck script.
      return { files: [] };
    }

    const basePreset = loadTemplateFile(ctx.templatesDir, "presets/ts/tsconfig.base.json", {
      domProfile: ctx.options.react ? "dom" : "no-dom",
    });
    const rootTsconfig = `${JSON.stringify(
      {
        extends: BASE_PRESET_PATH,
        compilerOptions: {
          ...(ctx.options.react ? { jsx: "react-jsx" } : {}),
        },
        include: [
          "src/**/*.ts",
          ...(ctx.options.react ? ["src/**/*.tsx", "tests/**/*.tsx"] : []),
          "tests/**/*.ts",
        ],
      },
      null,
      2,
    )}\n`;

    const files: DesiredFile[] = [
      {
        path: ".kanon/tsconfig.base.json",
        ownership: "managed",
        content: basePreset,
      },
    ];
    // Merge/wire keeps the existing tsconfig.json; extending the preset is queued as a static-config merge task.
    const mergeTarget = pickMergeTarget(ctx.brownfield, ["tsconfig.json"]);
    if (mergeTarget === undefined) {
      files.push({
        path: "tsconfig.json",
        ownership: "scaffold-once",
        content: rootTsconfig,
      });
    }

    return {
      files,
      ...(mergeTarget !== undefined
        ? {
            agentTask: staticConfigMergeTask({
              target: mergeTarget,
              references: [BASE_PRESET_PATH],
              snippet: tsconfigMergeSnippet(),
              toolLabel: "TypeScript config",
              templateVersion: MERGE_TASK_VERSION,
            }),
          }
        : {}),
      jsonPatches: [
        {
          path: "package.json",
          edits: [
            {
              path: ["scripts", "typecheck"],
              value: "tsc --noEmit",
              strategy: "set-if-absent",
            },
          ],
        },
      ],
      packages: presetPackages(
        [
          presetPackage(ctx.templatesDir, "typescript"),
          presetPackage(ctx.templatesDir, "@total-typescript/tsconfig"),
          presetPackage(ctx.templatesDir, "@tsconfig/strictest"),
        ],
        ctx.facts,
        ctx.brownfield,
      ),
    };
  },
};
