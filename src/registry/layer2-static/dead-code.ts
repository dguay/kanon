import { z } from "zod";
import { staticConfigMergeTask } from "../../core/static-config-merge.js";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition, DesiredFile, ToolConfigKind } from "../../core/types.js";
import { detectExistingConfig, pickMergeTarget, presetPackages } from "../brownfield-config.js";
import { presetPackage } from "../versions.js";

const optionsSchema = z.object({
  entry: z.array(z.string()),
});

type DeadCodeOptions = z.infer<typeof optionsSchema>;

const KNIP_KINDS: ReadonlySet<ToolConfigKind> = new Set(["knip", "knip-json"]);
/** Only code configs (`knip.config.*`) can import the kanon preset; JSON(C) and package.json#knip cannot. */
const MERGEABLE_KINDS: ReadonlySet<ToolConfigKind> = new Set(["knip"]);
const BASE_PRESET_SPECIFIER = "./.kanon/knip.base.json";
const MERGE_TASK_VERSION = 1;
const CONFIG_PRECEDENCE = ["knip.config.ts", "knip.config.js", "knip.config.mjs", "knip.config.cjs"];

function knipMergeSnippet(target: string): string {
  const commonJs = target.endsWith(".cjs");
  return [
    `// 1. Add at the top of ${target}:`,
    commonJs
      ? `const kanonKnipBase = require("${BASE_PRESET_SPECIFIER}");`
      : `import kanonKnipBase from "${BASE_PRESET_SPECIFIER}" with { type: "json" };`,
    "",
    "// 2. Spread the kanon preset first, keeping your existing options after it (concatenate arrays you also set):",
    commonJs ? "module.exports = {" : "export default {",
    "  ...kanonKnipBase,",
    "  // ...your existing entry, project, and ignore options stay here, e.g.",
    "  // ignore: [...kanonKnipBase.ignore, ...yourIgnores],",
    "};",
    "",
  ].join("\n");
}

export const deadCodeComponent: ComponentDefinition<DeadCodeOptions> = {
  id: "dead-code",
  layer: 2,
  mode: "cli",
  summary: "Unused file, export, and dependency detection via knip",
  stacks: ["typescript"],
  defaultSelected: true,
  templateVersion: 1,
  optionsSchema,
  defaultOptions() {
    return {
      entry: ["src/index.ts"],
    };
  },
  detectBrownfield(ctx) {
    return detectExistingConfig({
      facts: ctx.facts,
      templatesDir: ctx.templatesDir,
      kinds: KNIP_KINDS,
      mergeableKinds: MERGEABLE_KINDS,
      majorGuardPackage: "knip",
    });
  },
  planArtifacts(ctx) {
    if (ctx.brownfield?.resolution === "adopt") {
      // Adopt as-is: no orphaned .kanon/knip.base.json, no knip install, no dead-code script.
      return { files: [] };
    }

    const basePreset = loadTemplateFile(ctx.templatesDir, "presets/ts/knip.base.json");
    const isReact = ctx.facts.frameworks.includes("react");
    const projectGlobs = [
      "src/**/*.ts",
      ...(isReact ? ["src/**/*.tsx", "tests/**/*.tsx"] : []),
      "tests/**/*.ts",
      ".kanon/*.mjs",
      ".kanon/*.cjs",
    ];
    const repoConfig = `${JSON.stringify(
      {
        $schema: "https://unpkg.com/knip@5/schema.json",
        entry: ctx.options.entry,
        project: projectGlobs,
        ignore: ["tests/helpers/**"],
      },
      null,
      2,
    )}\n`;

    const files: DesiredFile[] = [
      {
        path: ".kanon/knip.base.json",
        ownership: "managed",
        content: basePreset,
      },
    ];
    const mergeTarget = pickMergeTarget(ctx.brownfield, CONFIG_PRECEDENCE);
    if (mergeTarget === undefined) {
      files.push({
        path: "knip.json",
        ownership: "scaffold-once",
        content: repoConfig,
      });
    }

    return {
      files,
      ...(mergeTarget !== undefined
        ? {
            agentTask: staticConfigMergeTask({
              target: mergeTarget,
              references: [BASE_PRESET_SPECIFIER],
              snippet: knipMergeSnippet(mergeTarget),
              toolLabel: "knip config",
              templateVersion: MERGE_TASK_VERSION,
            }),
          }
        : {}),
      jsonPatches: [
        {
          path: "package.json",
          edits: [
            {
              path: ["scripts", "dead-code"],
              value: "knip",
              strategy: "set-if-absent",
            },
          ],
        },
      ],
      packages: presetPackages([presetPackage(ctx.templatesDir, "knip")], ctx.facts, ctx.brownfield),
    };
  },
};
