import { z } from "zod";
import { loadTemplateDirectory } from "../../core/templates.js";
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

    const addSkill = (name: string, templateRelDir: string): void => {
      const entries = loadTemplateDirectory(ctx.templatesDir, templateRelDir, vars);
      for (const entry of entries) {
        files.push({
          path: `${ctx.skills.canonicalDir}/${name}/${entry.relativePath}`,
          ownership: "managed",
          content: entry.content,
          ...(entry.executable ? { executable: true } : {}),
        });
      }
      skillNames.push(name);
    };

    // Always install core bridge and Poteto Pyramid upkeep skills.
    addSkill("kanon-bootstrap", "skills/kanon-bootstrap");
    addSkill("correct", "skills/correct");
    addSkill("no-prose", "skills/no-prose");
    addSkill("no-comments", "skills/no-comments");

    // Install generator & maintenance skills matching selected Hybrid components.
    if (
      ctx.selectedComponents.has("runtime-verification") ||
      ctx.selectedComponents.has("ui-fuzzing-bombadil")
    ) {
      addSkill("create-verification-skill", "skills/create-verification-skill");
      addSkill("maintain-verification-skill", "skills/maintain-verification-skill");
    }

    if (ctx.selectedComponents.has("debug-skill")) {
      addSkill("create-debug-skill", "skills/create-debug-skill");
      addSkill("maintain-debug-skill", "skills/maintain-debug-skill");
    }

    if (ctx.selectedComponents.has("formal-verification")) {
      addSkill("create-formal-verification-skill", "skills/create-formal-verification-skill");
      addSkill("maintain-formal-verification-skill", "skills/maintain-formal-verification-skill");
    }

    // In team-vendored mode, bundle shared methodology skills so teammates and CI get identical workflows.
    if (ctx.skills.mode === "team-vendored") {
      addSkill("domain-modeling", "skills/vendor/domain-modeling");
      addSkill("codebase-design", "skills/vendor/codebase-design");
    }

    return {
      files,
      skillNames,
    };
  },
};
