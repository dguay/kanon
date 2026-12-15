import { z } from "zod";
import type { ComponentDefinition, MarkerPatchSpec } from "../../core/types.js";
import { adoptionTask, boundDocs, detectExistingDocs } from "../brownfield-hybrid.js";
import { presetPackage } from "../versions.js";

const optionsSchema = z.object({
  targetUrl: z.string().min(1),
  timeLimit: z.string().min(1),
  includeCiJob: z.boolean(),
});

type BombadilOptions = z.infer<typeof optionsSchema>;

const STARTER_SPEC = `import { always, extract } from "@antithesishq/bombadil/browser";

// Re-export Antithesis default browser properties (uncaught exceptions, HTTP errors, broken links).
export * from "@antithesishq/bombadil/browser/defaults";

const bodyText = extract((state) => state.document.body?.innerText ?? "");

export const pageRendersNonEmptyContent = always(() => {
  return bodyText.current.trim().length > 0;
});
`;

export const uiFuzzingBombadilComponent: ComponentDefinition<BombadilOptions> = {
  id: "ui-fuzzing-bombadil",
  layer: 3,
  mode: "hybrid",
  summary: "Antithesis Bombadil UI property-based testing and autonomous fuzzing",
  stacks: ["typescript"],
  defaultSelected: false,
  templateVersion: 1,
  optionsSchema,
  detectBrownfield(ctx) {
    return detectExistingDocs(
      ctx.facts,
      "bombadil-spec",
      [{ path: "verification/bombadil/spec.ts", stub: STARTER_SPEC }],
      "maintain-verification-skill",
    );
  },
  defaultOptions() {
    return {
      targetUrl: "http://localhost:3000",
      timeLimit: "1m",
      includeCiJob: false,
    };
  },
  planArtifacts(ctx) {
    const specPath = "verification/bombadil/spec.ts";
    const markerPatches: MarkerPatchSpec[] = [
      {
        path: ".gitignore",
        markerId: "kanon-bombadil",
        style: "hash",
        position: "bottom",
        content: "verification/bombadil/traces/",
      },
    ];

    if (ctx.options.includeCiJob) {
      markerPatches.push({
        path: ".github/workflows/kanon-fuzz.yml",
        markerId: "bombadil-workflow",
        style: "hash",
        position: "top",
        content: `name: Kanon UI Fuzzing

on:
  workflow_dispatch:
  schedule:
    - cron: "0 6 * * 1"

jobs:
  bombadil:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: antithesishq/bombadil-action@v2
        with:
          url: ${ctx.options.targetUrl}
          spec: ${specPath}
          time-limit: ${ctx.options.timeLimit}
`,
      });
    }

    const adopted = boundDocs(ctx.brownfield);
    const proofStandard = `Run fuzz:ui against a local build and verify Bombadil executes cleanly and writes inspectable trace output.`;
    return {
      files:
        adopted !== undefined
          ? []
          : [
              {
                path: specPath,
                ownership: "scaffold-once",
                content: STARTER_SPEC,
              },
            ],
      markerPatches,
      jsonPatches: [
        {
          path: "package.json",
          edits: [
            {
              path: ["scripts", "fuzz:ui"],
              value: `bombadil browser test --time-limit=${ctx.options.timeLimit} --spec ${specPath} --output-path verification/bombadil/traces ${ctx.options.targetUrl}`,
              strategy: "set-if-absent",
            },
          ],
        },
      ],
      packages: [presetPackage(ctx.templatesDir, "@antithesishq/bombadil")],
      agentTask:
        adopted !== undefined && ctx.brownfield !== undefined
          ? adoptionTask({
              resolution: ctx.brownfield.resolution === "audit" ? "audit" : "adopt",
              names: adopted,
              paths: adopted,
              maintainSkill: "maintain-verification-skill",
              label: "Bombadil spec",
              templateVersion: 1,
              defaultCoveredPaths: ["src/**", ...adopted],
              proofStandard,
            })
          : {
              generatorSkill: "create-verification-skill",
              maintainSkill: "maintain-verification-skill",
              templateVersion: 1,
              expectedPaths: [specPath],
              defaultCoveredPaths: ["src/**", specPath],
              summary: `Tailor ${specPath} with domain DOM extractors, temporal invariants (always/eventually), and safe action constraints for ${ctx.options.targetUrl}.`,
              proofStandard,
            },
    };
  },
};
