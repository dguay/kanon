import { describe, expect, it } from "vitest";
import { loadTemplateDirectory, resolveTemplatesDir } from "../src/core/templates.js";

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
});
