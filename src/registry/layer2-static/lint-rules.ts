import { z } from "zod";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition, DesiredFile, PackageSpec } from "../../core/types.js";
import { presetPackage } from "../versions.js";

const optionsSchema = z.object({
  react: z.boolean(),
  allowUseEffectPaths: z.array(z.string()),
});

type LintRulesOptions = z.infer<typeof optionsSchema>;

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
  planArtifacts(ctx) {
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

    files.push({
      path: "eslint.config.mjs",
      ownership: "scaffold-once",
      content: wrapper,
    });

    return {
      files,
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
      packages,
    };
  },
};
