import { z } from "zod";
import { loadTemplateDirectory } from "../../core/templates.js";
import type { ComponentDefinition, DesiredFile } from "../../core/types.js";
import {
  adoptionTask,
  boundSkills,
  detectExistingSkills,
  isFormalVerificationSkill,
} from "../brownfield-hybrid.js";

const optionsSchema = z.object({
  areaName: z.string().min(1),
  tool: z.enum(["tla+", "lean4"]),
});

type FormalVerificationOptions = z.infer<typeof optionsSchema>;

/** Formal verification skill structure an audited skill must reach before its task completes. */
const FORMAL_SECTIONS = ["Covered", "Bounds", "Rerun"] as const;
const MAINTAIN_SKILL = "maintain-formal-verification-skill";

export const formalVerificationComponent: ComponentDefinition<FormalVerificationOptions> = {
  id: "formal-verification",
  layer: 3,
  mode: "hybrid",
  summary: "Formal verification scaffold (TLA+ or Lean 4) paired with statechart Mermaid visualizer",
  stacks: ["*"],
  defaultSelected: false,
  templateVersion: 1,
  optionsSchema,
  detectBrownfield(ctx) {
    return detectExistingSkills(ctx.facts, "formal-verify-skill", isFormalVerificationSkill, MAINTAIN_SKILL);
  },
  defaultOptions() {
    return {
      areaName: "core",
      tool: "tla+",
    };
  },
  planArtifacts(ctx) {
    const verifySkillName = `verify-formal-${ctx.options.areaName}`;
    const verifySkillPath = `${ctx.skills.canonicalDir}/${verifySkillName}/SKILL.md`;
    const statechartFiles: DesiredFile[] = loadTemplateDirectory(ctx.templatesDir, "skills/statechart", {
      skillsDir: ctx.skills.canonicalDir,
    }).map((entry) => ({
      path: `${ctx.skills.canonicalDir}/statechart/${entry.relativePath}`,
      ownership: "managed",
      content: entry.content,
      ...(entry.executable ? { executable: true } : {}),
    }));

    const bound = boundSkills(ctx.brownfield);
    if (bound !== undefined && ctx.brownfield !== undefined) {
      // Existing formal skills keep their names, models, and toolchain; only the managed statechart helper is added.
      const names = bound.map((skill) => skill.name);
      return {
        files: statechartFiles,
        skillNames: ["statechart", ...names],
        agentTask: adoptionTask({
          resolution: ctx.brownfield.resolution === "audit" ? "audit" : "adopt",
          names,
          paths: bound.map((skill) => `${skill.path}/SKILL.md`),
          requiredSections: FORMAL_SECTIONS,
          maintainSkill: MAINTAIN_SKILL,
          label: "formal verification skill(s)",
          templateVersion: 1,
          defaultCoveredPaths: ["src/**"],
          proofStandard: `Each of ${names.join(", ")} reruns its checker on current code, fails on a scratch broken variant (reverted), and states covered files and bounds.`,
        }),
      };
    }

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
        ...statechartFiles,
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
        maintainSkill: MAINTAIN_SKILL,
        templateVersion: 1,
        expectedPaths: [verifySkillPath, "verification/formal/README.md"],
        defaultCoveredPaths: ["src/**"],
        summary: `Model the highest-risk state machine or concurrency invariant (${ctx.options.tool}), prove it catches an injected bug, and complete ${verifySkillPath}.`,
        proofStandard: `Checker passes on current code, fails on a scratch broken variant (reverted), and produces a plain-English Mermaid statechart.`,
      },
    };
  },
};
