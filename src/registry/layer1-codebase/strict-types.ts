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
  planArtifacts(ctx) {
    const basePreset = loadTemplateFile(ctx.templatesDir, "presets/ts/tsconfig.base.json", {
      domProfile: ctx.options.react ? "dom" : "no-dom",
    });
    const rootTsconfig = `${JSON.stringify(
      {
        extends: "./.kanon/tsconfig.base.json",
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
      packages: [
        { name: "typescript", version: "^5.8.0", dev: true },
        { name: "@total-typescript/tsconfig", version: "^1.0.4", dev: true },
        { name: "@tsconfig/strictest", version: "^2.0.9", dev: true },
      ],
    };
  },
};
