import { z } from "zod";
import type { ComponentDefinition } from "../../core/types.js";
import { adoptionTask, boundSkills, detectExistingSkills, isDebugSkill } from "../brownfield-hybrid.js";

const optionsSchema = z.object({
  appName: z.string().min(1),
});

type DebugSkillOptions = z.infer<typeof optionsSchema>;

/** Debug skill structure (see create-debug-skill) an audited skill must reach before its task completes. */
const DEBUG_SECTIONS = ["Triage", "Logs", "State", "Reproduce"] as const;
const MAINTAIN_SKILL = "maintain-debug-skill";

export const debugSkillComponent: ComponentDefinition<DebugSkillOptions> = {
  id: "debug-skill",
  layer: 3,
  mode: "hybrid",
  summary: "Repo-local debug-<app> skill with executable diagnostic helpers for logs, state, and repros",
  stacks: ["*"],
  defaultSelected: true,
  templateVersion: 1,
  optionsSchema,
  detectBrownfield(ctx) {
    return detectExistingSkills(ctx.facts, "debug-skill", isDebugSkill, MAINTAIN_SKILL);
  },
  defaultOptions(facts) {
    return {
      appName: facts.packageName,
    };
  },
  planArtifacts(ctx) {
    const bound = boundSkills(ctx.brownfield);
    if (bound !== undefined && ctx.brownfield !== undefined) {
      const names = bound.map((skill) => skill.name);
      return {
        files: [],
        skillNames: names,
        agentTask: adoptionTask({
          resolution: ctx.brownfield.resolution === "audit" ? "audit" : "adopt",
          names,
          paths: bound.map((skill) => `${skill.path}/SKILL.md`),
          requiredSections: DEBUG_SECTIONS,
          maintainSkill: MAINTAIN_SKILL,
          label: "debug skill(s)",
          templateVersion: 1,
          defaultCoveredPaths: ["src/**"],
          proofStandard: `Execute at least one diagnostic command or helper script from each of ${names.join(", ")} and verify useful output.`,
        }),
      };
    }

    const skillName = `debug-${ctx.options.appName}`;
    const skillRoot = `${ctx.skills.canonicalDir}/${skillName}`;
    const skillPath = `${skillRoot}/SKILL.md`;

    const draftSkill = `---
name: ${skillName}
description: Pending /kanon-bootstrap generation. Repo-specific diagnostic and debugging skill for ${ctx.options.appName}.
---

# ${skillName} (Pending Bootstrap)

Run \`/kanon-bootstrap\` (or \`/create-debug-skill\`) to replace this stub with executable diagnostic helpers for logs, traces, local storage inspection, and isolated bug reproduction.
`;

    return {
      files: [
        {
          path: skillPath,
          ownership: "scaffold-once",
          content: draftSkill,
        },
        {
          path: `${skillRoot}/scripts/.gitkeep`,
          ownership: "scaffold-once",
          content: "",
        },
      ],
      skillNames: [skillName],
      agentTask: {
        generatorSkill: "create-debug-skill",
        maintainSkill: MAINTAIN_SKILL,
        templateVersion: 1,
        expectedPaths: [skillPath],
        defaultCoveredPaths: ["src/**"],
        summary: `Generate ${skillName} with real log inspection, local state queries, env toggles, and executable diagnostic scripts.`,
        proofStandard: `Execute at least one generated diagnostic command or helper script and verify useful output.`,
      },
    };
  },
};
