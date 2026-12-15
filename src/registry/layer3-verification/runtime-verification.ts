import { z } from "zod";
import type { ComponentDefinition, MarkerPatchSpec } from "../../core/types.js";
import {
  adoptionTask,
  boundSkills,
  detectExistingSkills,
  isRuntimeVerificationSkill,
} from "../brownfield-hybrid.js";

const optionsSchema = z.object({
  appName: z.string().min(1),
  surface: z.enum(["web", "cli", "api", "desktop", "mobile"]),
});

type RuntimeVerificationOptions = z.infer<typeof optionsSchema>;

/** Poteto runtime verification structure an audited skill must reach before its Audit & upgrade task completes. */
const POTETO_SECTIONS = ["Launch", "Doctor", "Drive", "Evidence", "Cleanup"] as const;
const MAINTAIN_SKILL = "maintain-verification-skill";

const SCRATCH_GITIGNORE: MarkerPatchSpec = {
  path: ".gitignore",
  markerId: "kanon-scratch",
  style: "hash",
  position: "bottom",
  content: ".kanon-scratch/",
};

export const runtimeVerificationComponent: ComponentDefinition<RuntimeVerificationOptions> = {
  id: "runtime-verification",
  layer: 3,
  mode: "hybrid",
  summary: "Poteto-style verify-<app> skill and user-POV feature map generated and proven by /kanon-bootstrap",
  stacks: ["*"],
  defaultSelected: true,
  templateVersion: 1,
  optionsSchema,
  detectBrownfield(ctx) {
    return detectExistingSkills(ctx.facts, "verify-skill", isRuntimeVerificationSkill, MAINTAIN_SKILL);
  },
  defaultOptions(facts) {
    return {
      appName: facts.packageName,
      surface: facts.frameworks.includes("react") || facts.frameworks.includes("next") ? "web" : "cli",
    };
  },
  planArtifacts(ctx) {
    const bound = boundSkills(ctx.brownfield);
    if (bound !== undefined && ctx.brownfield !== undefined) {
      // Adopt as-is / Audit & upgrade: bind the existing skill(s) under their own names and scaffold nothing.
      const resolution = ctx.brownfield.resolution === "audit" ? "audit" : "adopt";
      return {
        files: [],
        markerPatches: [SCRATCH_GITIGNORE],
        skillNames: bound.map((skill) => skill.name),
        agentTask: adoptionTask({
          resolution,
          names: bound.map((skill) => skill.name),
          paths: bound.map((skill) => `${skill.path}/SKILL.md`),
          auditAdds: bound.map((skill) => `${skill.path}/features/README.md`),
          requiredSections: POTETO_SECTIONS,
          maintainSkill: MAINTAIN_SKILL,
          label: "runtime verification skill(s)",
          templateVersion: 1,
          defaultCoveredPaths: ["src/**"],
          proofStandard: `Run each of ${bound.map((skill) => skill.name).join(", ")} end-to-end once (Launch, Doctor, drive one mapped feature, capture Evidence, Cleanup) and confirm proof survives cleanup.`,
        }),
      };
    }

    const skillName = `verify-${ctx.options.appName}`;
    const skillRoot = `${ctx.skills.canonicalDir}/${skillName}`;
    const skillPath = `${skillRoot}/SKILL.md`;
    const featureIndexPath = `${skillRoot}/features/README.md`;

    const draftSkill = `---
name: ${skillName}
description: Pending /kanon-bootstrap generation. Runtime verification skill for ${ctx.options.appName} (${ctx.options.surface}).
---

# ${skillName} (Pending Bootstrap)

Run \`/kanon-bootstrap\` (or \`/create-verification-skill\`) to replace this stub with real Launch, Doctor, Drive, Evidence, Cleanup, and Helper instructions proven end-to-end against this repository.
`;

    const draftFeatures = `# Feature Map (${ctx.options.appName})

Pending \`/kanon-bootstrap\`. List the top 3 to 5 user-facing features with one Markdown file per feature.
`;

    return {
      files: [
        {
          path: skillPath,
          ownership: "scaffold-once",
          content: draftSkill,
        },
        {
          path: featureIndexPath,
          ownership: "scaffold-once",
          content: draftFeatures,
        },
        {
          path: `${skillRoot}/scripts/.gitkeep`,
          ownership: "scaffold-once",
          content: "",
        },
      ],
      markerPatches: [SCRATCH_GITIGNORE],
      skillNames: [skillName],
      agentTask: {
        generatorSkill: "create-verification-skill",
        maintainSkill: MAINTAIN_SKILL,
        templateVersion: 1,
        expectedPaths: [skillPath, featureIndexPath],
        defaultCoveredPaths: ["src/**"],
        summary: `Generate ${skillName} (${ctx.options.surface}) with Launch, Doctor, Drive, Evidence, Cleanup, and top 3 to 5 user-POV feature files.`,
        proofStandard: `Run ${skillName} end-to-end once (Launch, Doctor, drive one mapped feature, capture proof, Cleanup) and confirm proof survives cleanup.`,
      },
    };
  },
};
