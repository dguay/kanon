import { z } from "zod";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition } from "../../core/types.js";
import { presetPackage } from "../versions.js";

const optionsSchema = z.object({
  sourceDir: z.string().min(1),
  domainDir: z.string().min(1),
  uiDir: z.string().min(1),
});

type ImportBoundariesOptions = z.infer<typeof optionsSchema>;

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
  planArtifacts(ctx) {
    const basePreset = loadTemplateFile(ctx.templatesDir, "presets/ts/boundaries.base.cjs");
    const wrapper = `const { kanonBaseBoundaryRules } = require("./.kanon/boundaries.base.cjs");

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

    return {
      files: [
        {
          path: ".kanon/boundaries.base.cjs",
          ownership: "managed",
          content: basePreset,
        },
        {
          path: "dependency-cruiser.cjs",
          ownership: "scaffold-once",
          content: wrapper,
        },
      ],
      jsonPatches: [
        {
          path: "package.json",
          edits: [
            {
              path: ["scripts", "boundaries"],
              value: `depcruise ${ctx.options.sourceDir} --config dependency-cruiser.cjs`,
              strategy: "set-if-absent",
            },
          ],
        },
      ],
      packages: [presetPackage(ctx.templatesDir, "dependency-cruiser")],
    };
  },
};
