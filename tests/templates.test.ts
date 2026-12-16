import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { loadTemplateDirectory, resolveTemplatesDir } from "../src/core/templates.js";

const upstreamSchema = z.object({
  sources: z.array(
    z.object({
      name: z.string().min(1),
      repo: z.string().min(1),
      pinnedCommit: z.string().min(12),
      skills: z.array(z.object({ name: z.string().min(1), target: z.string().min(1) })),
    }),
  ),
});

describe("skill templates hygiene", () => {
  it("renders all skill templates cleanly with valid frontmatter and zero hardcoded Cursor paths", () => {
    const templatesDir = resolveTemplatesDir();
    const files = loadTemplateDirectory(templatesDir, "skills", {
      skillsDir: ".agents/skills",
    });

    const skillDocs = files.filter((f) => f.relativePath.endsWith("SKILL.md"));
    expect(skillDocs.length).toBeGreaterThanOrEqual(12);

    for (const file of skillDocs) {
      expect(file.content.startsWith("---\n"), `${file.relativePath} missing frontmatter`).toBe(true);
      expect(file.content, `${file.relativePath} missing name`).toMatch(/\nname:\s+\S+/);
      expect(file.content, `${file.relativePath} missing description`).toMatch(/\ndescription:\s+\S+/);
      expect(file.content, `${file.relativePath} has hardcoded .cursor/skills`).not.toContain(
        ".cursor/skills",
      );
      expect(file.content, `${file.relativePath} has unresolved token`).not.toMatch(/\{\{[^}]+\}\}/);
      expect(file.content, `${file.relativePath} contains em dash`).not.toContain("\u2014");
      expect(file.content, `${file.relativePath} contains middle dot`).not.toContain("\u00b7");
    }
  });

  it("keeps upstream skills synced to UPSTREAM.json with pstack disable-model-invocation and companion assets intact", () => {
    const templatesDir = resolveTemplatesDir();
    const files = loadTemplateDirectory(templatesDir, "skills", {
      skillsDir: ".agents/skills",
    });
    const byPath = new Map(files.map((file) => [file.relativePath, file]));

    const rawUpstream: unknown = JSON.parse(
      readFileSync(resolve(templatesDir, "skills/UPSTREAM.json"), "utf8"),
    );
    const upstream = upstreamSchema.parse(rawUpstream);

    for (const source of upstream.sources) {
      const shortSha = source.pinnedCommit.slice(0, 12);
      for (const skill of source.skills) {
        const doc = byPath.get(skill.target);
        expect(doc, `missing synced skill ${skill.target}`).toBeDefined();
        const content = doc?.content ?? "";
        expect(content, `${skill.target} sync header drift`).toContain(
          `<!-- Synced from ${source.repo}@${shortSha} (`,
        );
        if (source.name === "pstack") {
          const frontmatter = /^---\n([\s\S]*?)\n---/.exec(content)?.[1] ?? "";
          expect(frontmatter, `${skill.target} missing disable-model-invocation: true`).toMatch(
            /^disable-model-invocation:\s+true$/m,
          );
        }
      }
    }

    expect(byPath.has("create-verification-skill/references/feature-map-example/README.md")).toBe(true);
    expect(byPath.has("vendor/domain-modeling/GLOSSARY-FORMAT.md")).toBe(true);
    expect(byPath.has("vendor/codebase-design/DEEPENING.md")).toBe(true);
    expect(byPath.get("statechart/scripts/statechart")?.executable).toBe(true);
  });
});
