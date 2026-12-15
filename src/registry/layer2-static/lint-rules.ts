import { z } from "zod";
import { staticConfigMergeTask } from "../../core/static-config-merge.js";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition, DesiredFile, PackageSpec, ToolConfigKind } from "../../core/types.js";
import { detectExistingConfig, pickMergeTarget, presetPackages } from "../brownfield-config.js";
import { presetPackage } from "../versions.js";

const optionsSchema = z.object({
  react: z.boolean(),
  allowUseEffectPaths: z.array(z.string()),
});

type LintRulesOptions = z.infer<typeof optionsSchema>;

const LINTER_KINDS: ReadonlySet<ToolConfigKind> = new Set(["eslint-flat", "eslint-legacy", "biome", "oxlint"]);
/** Only flat ESLint configs can import kanon presets; legacy eslintrc, Biome, and Oxlint default to adoption. */
const MERGEABLE_KINDS: ReadonlySet<ToolConfigKind> = new Set(["eslint-flat"]);

const BASE_PRESET_SPECIFIER = "./.kanon/eslint.base.mjs";
const REACT_PRESET_SPECIFIER = "./.kanon/eslint.react.mjs";
const MERGE_TASK_VERSION = 1;

/** ESLint's own flat config lookup order, so the merge task targets the file ESLint actually loads. */
const FLAT_CONFIG_PRECEDENCE = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
];

/** Exact copy-paste snippet that wires the kanon presets into an existing flat config. */
function eslintMergeSnippet(target: string, options: LintRulesOptions): string {
  const commonJs = target.endsWith(".cjs");
  const importLine = (name: string, specifier: string): string =>
    commonJs ? `const { ${name} } = require("${specifier}");` : `import { ${name} } from "${specifier}";`;
  const imports = [importLine("createKanonEslintConfig", BASE_PRESET_SPECIFIER)];
  const entries = [`  ...createKanonEslintConfig({ browser: ${options.react ? "true" : "false"} }),`];
  if (options.react) {
    imports.push(importLine("createKanonReactEslintConfig", REACT_PRESET_SPECIFIER));
    entries.push(
      `  ...createKanonReactEslintConfig({ allowUseEffectPaths: ${JSON.stringify(options.allowUseEffectPaths)} }),`,
    );
  }
  return [
    `// 1. Add at the top of ${target}:`,
    ...imports,
    "",
    "// 2. Spread the kanon presets first in your exported config array, keeping your existing entries after them:",
    commonJs ? "module.exports = [" : "export default [",
    ...entries,
    "  // ...your existing config entries (rules, plugins, ignores, overrides) stay here unchanged",
    "];",
    "",
  ].join("\n");
}

export const lintRulesComponent: ComponentDefinition<LintRulesOptions> = {
  id: "lint-rules",
  layer: 2,
  mode: "cli",
  summary:
    "Curated ESLint 10 flat config (typescript-eslint strict, unicorn, optional eslint-react & no-unnecessary-effect) plus agent rules",
  stacks: ["typescript"],
  defaultSelected: true,
  templateVersion: 2,
  optionsSchema,
  defaultOptions(facts) {
    return {
      react: facts.frameworks.includes("react"),
      allowUseEffectPaths: ["src/framework/**", "src/hooks/**"],
    };
  },
  detectBrownfield(ctx) {
    return detectExistingConfig({
      facts: ctx.facts,
      templatesDir: ctx.templatesDir,
      kinds: LINTER_KINDS,
      mergeableKinds: MERGEABLE_KINDS,
      majorGuardPackage: "eslint",
    });
  },
  planArtifacts(ctx) {
    const resolution = ctx.brownfield?.resolution;
    if (resolution === "adopt") {
      // Adopt as-is: no orphaned .kanon presets, no extra linter packages, no package.json script edits.
      return { files: [] };
    }

    const basePreset = loadTemplateFile(ctx.templatesDir, "presets/ts/eslint.base.mjs");
    const files: DesiredFile[] = [
      {
        path: ".kanon/eslint.base.mjs",
        ownership: "managed",
        content: basePreset,
      },
    ];

    const packages: PackageSpec[] = [
      presetPackage(ctx.templatesDir, "eslint"),
      presetPackage(ctx.templatesDir, "@eslint/js"),
      presetPackage(ctx.templatesDir, "typescript-eslint"),
      presetPackage(ctx.templatesDir, "eslint-plugin-unicorn"),
      presetPackage(ctx.templatesDir, "globals"),
    ];

    let wrapper: string;
    if (ctx.options.react) {
      const reactPreset = loadTemplateFile(ctx.templatesDir, "presets/ts/eslint.react.mjs");
      files.push({
        path: ".kanon/eslint.react.mjs",
        ownership: "managed",
        content: reactPreset,
      });
      packages.push(
        presetPackage(ctx.templatesDir, "@eslint-react/eslint-plugin"),
        presetPackage(ctx.templatesDir, "eslint-plugin-react-you-might-not-need-an-effect"),
      );

      const allowListLiteral = JSON.stringify(ctx.options.allowUseEffectPaths);
      wrapper = `import { createKanonEslintConfig } from "./.kanon/eslint.base.mjs";
import { createKanonReactEslintConfig } from "./.kanon/eslint.react.mjs";

export default [
  ...createKanonEslintConfig({ browser: true }),
  ...createKanonReactEslintConfig({
    allowUseEffectPaths: ${allowListLiteral},
  }),
  // Add repo-specific overrides below. Upgrading kanon updates .kanon/eslint.*.mjs without touching these rules.
];
`;
    } else {
      wrapper = `import { createKanonEslintConfig } from "./.kanon/eslint.base.mjs";

export default [
  ...createKanonEslintConfig({ browser: false }),
  // Add repo-specific overrides below. Upgrading kanon updates .kanon/eslint.base.mjs without touching these rules.
];
`;
    }

    // Merge/wire leaves the existing flat config untouched; a second eslint.config.* would shadow or duplicate it.
    // Wiring the presets into that config is queued as a static-config merge Agent Task instead.
    const mergeTarget = pickMergeTarget(ctx.brownfield, FLAT_CONFIG_PRECEDENCE);
    if (resolution !== "merge") {
      files.push({
        path: "eslint.config.mjs",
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
              references: ctx.options.react ? [BASE_PRESET_SPECIFIER, REACT_PRESET_SPECIFIER] : [BASE_PRESET_SPECIFIER],
              snippet: eslintMergeSnippet(mergeTarget, ctx.options),
              toolLabel: "ESLint flat config",
              templateVersion: MERGE_TASK_VERSION,
            }),
          }
        : {}),
      jsonPatches: [
        {
          path: "package.json",
          edits: [
            {
              path: ["scripts", "lint"],
              value: "eslint .",
              strategy: "set-if-absent",
            },
          ],
        },
      ],
      packages: presetPackages(packages, ctx.facts, ctx.brownfield),
    };
  },
};
