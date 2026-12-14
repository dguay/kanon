import { z } from "zod";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition } from "../../core/types.js";

const optionsSchema = z.object({
  react: z.boolean(),
  allowUseEffectPaths: z.array(z.string()),
});

type LintRulesOptions = z.infer<typeof optionsSchema>;

export const lintRulesComponent: ComponentDefinition<LintRulesOptions> = {
  id: "lint-rules",
  layer: 2,
  mode: "cli",
  summary: "Managed ESLint base preset with prescriptive agent error messages and thin repo wrapper",
  stacks: ["typescript"],
  defaultSelected: true,
  templateVersion: 1,
  optionsSchema,
  defaultOptions(facts) {
    return {
      react: facts.frameworks.includes("react"),
      allowUseEffectPaths: ["src/framework/**", "src/hooks/**"],
    };
  },
  planArtifacts(ctx) {
    const basePreset = loadTemplateFile(ctx.templatesDir, "presets/ts/eslint.base.mjs");
    const allowListLiteral = JSON.stringify(ctx.options.allowUseEffectPaths);
    const wrapper = `import { createKanonEslintConfig } from "./.kanon/eslint.base.mjs";

export default [
  ...createKanonEslintConfig({
    react: ${String(ctx.options.react)},
    allowUseEffectPaths: ${allowListLiteral},
  }),
  // Add repo-specific overrides below. Upgrading kanon updates .kanon/eslint.base.mjs without touching these rules.
];
`;

    return {
      files: [
        {
          path: ".kanon/eslint.base.mjs",
          ownership: "managed",
          content: basePreset,
        },
        {
          path: "eslint.config.mjs",
          ownership: "scaffold-once",
          content: wrapper,
        },
      ],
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
      packages: [
        { name: "eslint", version: "^9.25.0", dev: true },
        { name: "@eslint/js", version: "^9.25.0", dev: true },
        { name: "typescript-eslint", version: "^8.31.0", dev: true },
        { name: "globals", version: "^16.0.0", dev: true },
      ],
    };
  },
};
