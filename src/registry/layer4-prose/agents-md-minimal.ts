import { z } from "zod";
import type { ComponentDefinition, DesiredFile } from "../../core/types.js";
import { boundDocs, indexedSkillFiles } from "../brownfield-hybrid.js";

const optionsSchema = z.object({
  createClaudePointer: z.boolean(),
});

type AgentsMdOptions = z.infer<typeof optionsSchema>;

function codeList(paths: readonly string[]): string {
  return paths.map((path) => `\`${path}\``).join(", ");
}

function readStringOption(
  allOptions: ReadonlyMap<string, Record<string, unknown>>,
  componentId: string,
  key: string,
  fallback: string,
): string {
  const opts = allOptions.get(componentId);
  const val = opts?.[key];
  return typeof val === "string" && val.length > 0 ? val : fallback;
}

export const agentsMdMinimalComponent: ComponentDefinition<AgentsMdOptions> = {
  id: "agents-md-minimal",
  layer: 4,
  mode: "cli",
  summary: "Thin AGENTS.md with managed component index and repo-owned Rule-to-Enforcer table for /correct",
  stacks: ["*"],
  defaultSelected: true,
  templateVersion: 1,
  optionsSchema,
  defaultOptions(facts) {
    return {
      createClaudePointer: !facts.existingFiles.has("CLAUDE.md"),
    };
  },
  planArtifacts(ctx) {
    const lines: string[] = ["## Verification Index", ""];
    if (ctx.selectedComponents.has("check-gate")) {
      lines.push("- **Canonical gate:** `./check.sh` (run locally and in CI)");
    }
    if (ctx.selectedComponents.has("domain-model")) {
      const adoptedDocs = boundDocs(ctx.allBrownfield?.get("domain-model"));
      if (adoptedDocs !== undefined) {
        lines.push(`- **Domain glossary:** ${codeList(adoptedDocs)}`);
      } else {
        const glossary = ctx.facts.existingFiles.has("GLOSSARY-MAP.md") ? "GLOSSARY-MAP.md" : "GLOSSARY.md";
        lines.push(`- **Domain glossary & ADRs:** \`${glossary}\`, \`docs/adr/\``);
      }
    }
    if (ctx.selectedComponents.has("runtime-verification")) {
      const app = readStringOption(ctx.allOptions, "runtime-verification", "appName", ctx.facts.packageName);
      const files = indexedSkillFiles(
        ctx.allBrownfield?.get("runtime-verification"),
        `${ctx.skills.canonicalDir}/verify-${app}/SKILL.md`,
      );
      lines.push(`- **Runtime verification:** ${codeList(files)}`);
    }
    if (ctx.selectedComponents.has("debug-skill")) {
      const app = readStringOption(ctx.allOptions, "debug-skill", "appName", ctx.facts.packageName);
      const files = indexedSkillFiles(
        ctx.allBrownfield?.get("debug-skill"),
        `${ctx.skills.canonicalDir}/debug-${app}/SKILL.md`,
      );
      lines.push(`- **Debugging helpers:** ${codeList(files)}`);
    }
    if (ctx.selectedComponents.has("ui-fuzzing-bombadil")) {
      lines.push("- **UI property fuzzing:** `verification/bombadil/spec.ts` (`fuzz:ui`)");
    }
    if (ctx.selectedComponents.has("formal-verification")) {
      const area = readStringOption(ctx.allOptions, "formal-verification", "areaName", "core");
      const files = indexedSkillFiles(
        ctx.allBrownfield?.get("formal-verification"),
        `${ctx.skills.canonicalDir}/verify-formal-${area}/SKILL.md`,
      );
      lines.push(`- **Formal verification:** ${codeList(files)}`);
    }
    if (ctx.selectedComponents.has("maintenance-skills")) {
      lines.push(
        `- **Upkeep skills:** \`/kanon-bootstrap\`, \`/correct\`, \`/no-prose\`, \`/no-comments\` (in \`${ctx.skills.canonicalDir}/\`)`,
      );
    }
    lines.push("- **Manifest & drift status:** `kanon status` / `kanon agent-plan`");

    const initialTemplate = `# ${ctx.facts.packageName}

{{kanonBlock}}

## Rule to Enforcer

Maintain this table with \`/correct\`. When a rule recurs without an enforcer, promote it to architecture, types, lint, or a test in the same change and drop the prose once impossible.

| Rule | Enforcer |
| --- | --- |
| Strict typing (no \`any\`, no bare \`as\` casts) | \`.kanon/tsconfig.base.json\`, \`.kanon/eslint.base.mjs\` |

## Irreducible Judgment Rules

Add only operational, security, or product rules that cannot yet be mechanically checked.
`;

    const files: DesiredFile[] = [];
    if (ctx.options.createClaudePointer) {
      files.push({
        path: "CLAUDE.md",
        ownership: "scaffold-once",
        content: "@AGENTS.md\n",
      });
    }

    return {
      files,
      markerPatches: [
        {
          path: "AGENTS.md",
          markerId: "agents-index",
          style: "html",
          position: "top",
          content: lines.join("\n"),
          initialFileTemplate: initialTemplate,
        },
      ],
    };
  },
};
