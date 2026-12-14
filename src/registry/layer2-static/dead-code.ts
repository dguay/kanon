import { z } from "zod";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition } from "../../core/types.js";
import { presetPackage } from "../versions.js";

const optionsSchema = z.object({
  entry: z.array(z.string()),
});

type DeadCodeOptions = z.infer<typeof optionsSchema>;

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
  planArtifacts(ctx) {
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

    return {
      files: [
        {
          path: ".kanon/knip.base.json",
          ownership: "managed",
          content: basePreset,
        },
        {
          path: "knip.json",
          ownership: "scaffold-once",
          content: repoConfig,
        },
      ],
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
      packages: [presetPackage(ctx.templatesDir, "knip")],
    };
  },
};
