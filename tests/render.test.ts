import { describe, expect, it } from "vitest";
import { formatPlan } from "../src/cli/render.js";
import { formatPromptOption } from "../src/cli/wizard.js";
import { computePlan } from "../src/core/planner.js";
import { resolveTemplatesDir } from "../src/core/templates.js";
import type { RepoFacts } from "../src/core/types.js";
import { COMPONENT_REGISTRY } from "../src/registry/index.js";

const facts: RepoFacts = {
  rootDir: "/tmp/example-repo",
  isGitRepo: true,
  gitHead: "1111111111111111111111111111111111111111",
  gitDirty: false,
  packageName: "example-repo",
  packageManager: "pnpm",
  packageJson: { name: "example-repo", dependencies: {}, devDependencies: {}, scripts: {} },
  stacks: ["typescript"],
  frameworks: ["node"],
  existingFiles: new Set(["package.json"]),
  existingSkillDirs: [],
  existingSkills: [],
  hybridDocs: {},
  toolConfigs: [],
  toolMajors: {},
};

describe("formatPlan pre-install manifest preview", () => {
  it("lists every file path, linked skill folder path, package, and repo-specific skill path", () => {
    const plan = computePlan({
      facts,
      manifest: undefined,
      selectedComponents: ["lint-rules", "runtime-verification", "maintenance-skills"],
      optionsByComponent: new Map(),
      skills: {
        mode: "team-vendored",
        canonicalDir: ".agents/skills",
        mirrors: [".github/skills"],
        mirrorStrategy: "symlink",
      },
      registry: COMPONENT_REGISTRY,
      templatesDir: resolveTemplatesDir(),
      readDiskFile: (p) => (p === "package.json" ? '{"name":"example-repo"}\n' : undefined),
    });

    const rendered = formatPlan(plan, { agentRunner: "claude" });
    expect(rendered).toContain("Target repo:");
    expect(rendered).toContain("/tmp/example-repo");
    expect(rendered).toContain(".kanon/eslint.base.mjs");
    expect(rendered).toContain("eslint.config.mjs");
    expect(rendered).toContain(".kanon.json");
    expect(rendered).toContain(".github/skills/correct -> .agents/skills/correct");
    expect(rendered).toContain("eslint@^10.17.0");
    expect(rendered).toContain(".agents/skills/verify-example-repo/SKILL.md");
    expect(rendered).toContain("will run via claude");
  });
});

describe("formatPromptOption", () => {
  it("folds hints into labels so inactive options keep their explanations visible", () => {
    const withHint = formatPromptOption({
      value: "codemods",
      label: "L1 (Codebase Shape): codemods",
      hint: "CLI only | ast-grep AST codemod runner",
    });
    expect(withHint.value).toBe("codemods");
    expect(withHint.label).toContain("L1 (Codebase Shape): codemods");
    expect(withHint.label).toContain("(CLI only | ast-grep AST codemod runner)");

    const withoutHint = formatPromptOption({
      value: ".gemini/skills",
      label: ".gemini/skills (Gemini CLI)",
    });
    expect(withoutHint).toEqual({
      value: ".gemini/skills",
      label: ".gemini/skills (Gemini CLI)",
    });
  });
});
