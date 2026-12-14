import { z } from "zod";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition } from "../../core/types.js";

const optionsSchema = z.object({
  react: z.boolean(),
});

type StrictTypesOptions = z.infer<typeof optionsSchema>;

export const strictTypesComponent: ComponentDefinition<StrictTypesOptions> = {
  id: "strict-types",
  layer: 1,
  mode: "cli",
  summary: "Managed strict TypeScript compiler preset extended by root tsconfig.json",
  stacks: ["typescript"],
  defaultSelected: true,
  templateVersion: 1,
  optionsSchema,
  defaultOptions(facts) {
    return {
      react: facts.frameworks.includes("react"),
    };
  },
  planArtifacts(ctx) {
    const basePreset = loadTemplateFile(ctx.templatesDir, "presets/ts/tsconfig.base.json");
    const rootTsconfig = `${JSON.stringify(
      {
        extends: "./.kanon/tsconfig.base.json",
        compilerOptions: {
          lib: ctx.options.react ? ["ES2023", "DOM", "DOM.Iterable"] : ["ES2023"],
          ...(ctx.options.react ? { jsx: "react-jsx" } : {}),
        },
        include: ["src/**/*.ts", ...(ctx.options.react ? ["src/**/*.tsx"] : []), "tests/**/*.ts"],
      },
      null,
      2,
    )}\n`;

    return {
      files: [
        {
          path: ".kanon/tsconfig.base.json",
          ownership: "managed",
          content: basePreset,
        },
        {
          path: "tsconfig.json",
          ownership: "scaffold-once",
          content: rootTsconfig,
        },
      ],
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
      packages: [{ name: "typescript", version: "^5.8.0", dev: true }],
    };
  },
};
