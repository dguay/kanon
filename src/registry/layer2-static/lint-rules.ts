import { z } from "zod";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition, DesiredFile, PackageSpec } from "../../core/types.js";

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
      { name: "eslint", version: "^10.17.0", dev: true },
      { name: "@eslint/js", version: "^10.0.1", dev: true },
      { name: "typescript-eslint", version: "^8.75.0", dev: true },
      { name: "eslint-plugin-unicorn", version: "^81.0.2", dev: true },
      { name: "globals", version: "^16.0.0", dev: true },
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
        { name: "@eslint-react/eslint-plugin", version: "^5.30.9", dev: true },
        { name: "eslint-plugin-react-you-might-not-need-an-effect", version: "^1.4.0", dev: true },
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
