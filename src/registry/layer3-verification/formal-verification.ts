import { z } from "zod";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition } from "../../core/types.js";

const optionsSchema = z.object({
  areaName: z.string().min(1),
  tool: z.enum(["tla+", "lean4"]),
});

type FormalVerificationOptions = z.infer<typeof optionsSchema>;

export const formalVerificationComponent: ComponentDefinition<FormalVerificationOptions> = {
  id: "formal-verification",
  layer: 3,
  mode: "hybrid",
  summary: "Formal verification scaffold (TLA+ or Lean 4) paired with statechart Mermaid visualizer",
  stacks: ["*"],
  defaultSelected: false,
  templateVersion: 1,
  optionsSchema,
  defaultOptions() {
    return {
      areaName: "core",
      tool: "tla+",
    };
  },
  planArtifacts(ctx) {
    const verifySkillName = `verify-formal-${ctx.options.areaName}`;
    const verifySkillPath = `${ctx.skills.canonicalDir}/${verifySkillName}/SKILL.md`;
    const statechartSkill = loadTemplateFile(ctx.templatesDir, "skills/statechart/SKILL.md", {
      skillsDir: ctx.skills.canonicalDir,
    });

    const formalReadme = `# Formal Verification

Models and proofs live here. Tool selected: **${ctx.options.tool}**.

Run \`/kanon-bootstrap\` (or \`/create-formal-verification-skill\`) to pick the highest-risk invariant in this repository, author the spec, prove it catches an injected bug, and document rerun steps in \`${verifySkillPath}\`.
`;

    const draftVerifySkill = `---
name: ${verifySkillName}
description: Pending /kanon-bootstrap generation. Formal verification check (${ctx.options.tool}) for ${ctx.options.areaName}.
---

# ${verifySkillName} (Pending Bootstrap)

Run \`/kanon-bootstrap\` (or \`/create-formal-verification-skill\`) to populate covered files, bounds, invariants, rerun command, and statechart Mermaid view.
`;

    const miseTools =
      ctx.options.tool === "tla+"
        ? `[tools]\njava = "temurin-21"`
        : `[tools]\n# Pin Lean 4 toolchain via elan or mise lean-toolchain`;

    return {
      files: [
        {
          path: "verification/formal/README.md",
          ownership: "scaffold-once",
          content: formalReadme,
        },
        {
          path: verifySkillPath,
          ownership: "scaffold-once",
          content: draftVerifySkill,
        },
        {
          path: `${ctx.skills.canonicalDir}/statechart/SKILL.md`,
          ownership: "managed",
          content: statechartSkill,
        },
      ],
      markerPatches: [
        {
          path: "mise.toml",
          markerId: "kanon-formal-toolchain",
          style: "hash",
          position: "bottom",
          content: miseTools,
        },
      ],
      skillNames: ["statechart", verifySkillName],
      agentTask: {
        generatorSkill: "create-formal-verification-skill",
        maintainSkill: "maintain-formal-verification-skill",
        templateVersion: 1,
        expectedPaths: [verifySkillPath, "verification/formal/README.md"],
        defaultCoveredPaths: ["src/**"],
        summary: `Model the highest-risk state machine or concurrency invariant (${ctx.options.tool}), prove it catches an injected bug, and complete ${verifySkillPath}.`,
        proofStandard: `Checker passes on current code, fails on a scratch broken variant (reverted), and produces a plain-English Mermaid statechart.`,
      },
    };
  },
};
