import { z } from "zod";
import { staticConfigMergeTask } from "../../core/static-config-merge.js";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition, DesiredFile, ToolConfigKind } from "../../core/types.js";
import { detectExistingConfig, pickMergeTarget, presetPackages } from "../brownfield-config.js";
import { presetPackage } from "../versions.js";

const optionsSchema = z.object({
  sourceDir: z.string().min(1),
  domainDir: z.string().min(1),
  uiDir: z.string().min(1),
});

type ImportBoundariesOptions = z.infer<typeof optionsSchema>;

const DEPCRUISE_KINDS: ReadonlySet<ToolConfigKind> = new Set(["dependency-cruiser", "dependency-cruiser-json"]);
/** JSON configs cannot `require` the kanon rule preset, so only JS configs offer Merge/wire preset. */
const MERGEABLE_KINDS: ReadonlySet<ToolConfigKind> = new Set(["dependency-cruiser"]);
const BASE_PRESET_SPECIFIER = "./.kanon/boundaries.base.cjs";
const SCAFFOLD_CONFIG = "dependency-cruiser.cjs";
const MERGE_TASK_VERSION = 1;

/** kanon's explicit `--config` file first, then dependency-cruiser's own default lookup order. */
const CONFIG_PRECEDENCE = [
  "dependency-cruiser.cjs",
  ".dependency-cruiser.js",
  ".dependency-cruiser.cjs",
  ".dependency-cruiser.mjs",
];

function boundariesMergeSnippet(target: string): string {
  const esm = target.endsWith(".mjs");
  return [
    `// 1. Add at the top of ${target}:`,
    esm
      ? `import { kanonBaseBoundaryRules } from "${BASE_PRESET_SPECIFIER}";`
      : `const { kanonBaseBoundaryRules } = require("${BASE_PRESET_SPECIFIER}");`,
    "",
    "// 2. Spread the kanon rules first in `forbidden`, keeping your existing rules and options after them:",
    esm ? "export default {" : "module.exports = {",
    "  forbidden: [",
    "    ...kanonBaseBoundaryRules,",
    "    // ...your existing forbidden rules stay here unchanged",
    "  ],",
    "  // ...your existing options stay here unchanged",
    "};",
    "",
  ].join("\n");
}

export const importBoundariesComponent: ComponentDefinition<ImportBoundariesOptions> = {
  id: "import-boundaries",
  layer: 2,
  mode: "cli",
  summary: "dependency-cruiser standard recommended ruleset plus repo layer-boundary matrix",
  stacks: ["typescript"],
  defaultSelected: true,
  templateVersion: 2,
  optionsSchema,
  defaultOptions() {
    return {
      sourceDir: "src",
      domainDir: "src/domain",
      uiDir: "src/ui",
    };
  },
  detectBrownfield(ctx) {
    return detectExistingConfig({
      facts: ctx.facts,
      templatesDir: ctx.templatesDir,
      kinds: DEPCRUISE_KINDS,
      mergeableKinds: MERGEABLE_KINDS,
      majorGuardPackage: "dependency-cruiser",
    });
  },
  planArtifacts(ctx) {
    if (ctx.brownfield?.resolution === "adopt") {
      // Adopt as-is: no orphaned .kanon/boundaries.base.cjs, no dependency-cruiser install, no boundaries script.
      return { files: [] };
    }

    const basePreset = loadTemplateFile(ctx.templatesDir, "presets/ts/boundaries.base.cjs");
    const wrapper = `const { kanonBaseBoundaryRules } = require("${BASE_PRESET_SPECIFIER}");

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    ...kanonBaseBoundaryRules,
    {
      name: "domain-must-not-import-ui",
      severity: "error",
      comment: "Keep domain logic pure and isolated from UI presentation modules.",
      from: { path: "^${ctx.options.domainDir}" },
      to: { path: "^${ctx.options.uiDir}" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
  },
};
`;

    const files: DesiredFile[] = [
      {
        path: ".kanon/boundaries.base.cjs",
        ownership: "managed",
        content: basePreset,
      },
    ];
    // Merge/wire keeps the existing config (and points the boundaries script at it) instead of adding a second one.
    const mergeTarget = pickMergeTarget(ctx.brownfield, CONFIG_PRECEDENCE);
    if (mergeTarget === undefined) {
      files.push({
        path: SCAFFOLD_CONFIG,
        ownership: "scaffold-once",
        content: wrapper,
      });
    }

    return {
      files,
      ...(mergeTarget !== undefined
        ? {
            agentTask: staticConfigMergeTask({
              target: mergeTarget,
              references: [BASE_PRESET_SPECIFIER],
              snippet: boundariesMergeSnippet(mergeTarget),
              toolLabel: "dependency-cruiser config",
              templateVersion: MERGE_TASK_VERSION,
            }),
          }
        : {}),
      jsonPatches: [
        {
          path: "package.json",
          edits: [
            {
              path: ["scripts", "boundaries"],
              value: `depcruise ${ctx.options.sourceDir} --config ${mergeTarget ?? SCAFFOLD_CONFIG}`,
              strategy: "set-if-absent",
            },
          ],
        },
      ],
      packages: presetPackages([presetPackage(ctx.templatesDir, "dependency-cruiser")], ctx.facts, ctx.brownfield),
    };
  },
};
