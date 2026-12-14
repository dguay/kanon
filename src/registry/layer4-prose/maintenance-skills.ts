import { z } from "zod";
import { loadTemplateFile } from "../../core/templates.js";
import type { ComponentDefinition, DesiredFile } from "../../core/types.js";

const optionsSchema: z.ZodType<Record<string, never>> = z.record(z.string(), z.never());

export const maintenanceSkillsComponent: ComponentDefinition<Record<string, never>> = {
  id: "maintenance-skills",
  layer: 4,
  mode: "cli",
  summary: "Managed upkeep skills (kanon-bootstrap, correct, maintain-*, no-prose, no-comments) plus optional team-vendored methodology skills",
  stacks: ["*"],
  defaultSelected: true,
  templateVersion: 1,
  optionsSchema,
  defaultOptions() {
    return {};
  },
  planArtifacts(ctx) {
    const vars = { skillsDir: ctx.skills.canonicalDir };
    const files: DesiredFile[] = [];
    const skillNames: string[] = [];

    const addSkill = (name: string, templateRelPath: string): void => {
      const content = loadTemplateFile(ctx.templatesDir, templateRelPath, vars);
      files.push({
        path: `${ctx.skills.canonicalDir}/${name}/SKILL.md`,
        ownership: "managed",
        content,
      });
      skillNames.push(name);
    };

    // Always install core bridge and Poteto Pyramid upkeep skills.
    addSkill("kanon-bootstrap", "skills/kanon-bootstrap/SKILL.md");
    addSkill("correct", "skills/correct/SKILL.md");
    addSkill("no-prose", "skills/no-prose/SKILL.md");
    addSkill("no-comments", "skills/no-comments/SKILL.md");

    // Install generator & maintenance skills matching selected Hybrid components.
    if (
      ctx.selectedComponents.has("runtime-verification") ||
      ctx.selectedComponents.has("ui-fuzzing-bombadil")
    ) {
      addSkill("create-verification-skill", "skills/create-verification-skill/SKILL.md");
      addSkill("maintain-verification-skill", "skills/maintain-verification-skill/SKILL.md");
    }

    if (ctx.selectedComponents.has("debug-skill")) {
      addSkill("create-debug-skill", "skills/create-debug-skill/SKILL.md");
      addSkill("maintain-debug-skill", "skills/maintain-debug-skill/SKILL.md");
    }

    if (ctx.selectedComponents.has("formal-verification")) {
      addSkill("create-formal-verification-skill", "skills/create-formal-verification-skill/SKILL.md");
      addSkill(
        "maintain-formal-verification-skill",
        "skills/maintain-formal-verification-skill/SKILL.md",
      );
    }

    // In team-vendored mode, bundle shared methodology skills so teammates and CI get identical workflows.
    if (ctx.skills.mode === "team-vendored") {
      addSkill("domain-modeling", "skills/vendor/domain-modeling/SKILL.md");
      addSkill("codebase-design", "skills/vendor/codebase-design/SKILL.md");
      addSkill("greenlight", "skills/vendor/greenlight/SKILL.md");
    }

    return {
      files,
      skillNames,
    };
  },
};
