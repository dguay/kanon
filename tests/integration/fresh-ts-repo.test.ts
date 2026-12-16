import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli/index.js";
import { applyPlan } from "../../src/core/applier.js";
import { inspectRepo } from "../../src/core/inspector.js";
import { loadManifest } from "../../src/core/manifest.js";
import { computePlan } from "../../src/core/planner.js";
import { resolveTemplatesDir } from "../../src/core/templates.js";
import { COMPONENT_IDS } from "../../src/core/types.js";
import { COMPONENT_REGISTRY } from "../../src/registry/index.js";
import { createScriptedPrompts } from "../helpers/scripted-prompts.js";

const tempDirs: string[] = [];

function createTempTsRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "kanon-fresh-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@kanon.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Kanon Test"], { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify(
      {
        name: "acme-app",
        version: "0.0.1",
        dependencies: { react: "^19.0.0" },
        scripts: { dev: "vite" },
      },
      null,
      2,
    ),
  );
  writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(dir, "src/index.ts"), "export const hello = (): string => 'hi';\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "ignore" });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("fresh TypeScript/React repository end-to-end", () => {
  it("supports --dry-run with zero writes, installs all 15 components, mirrors skills via symlinks, and is 100% idempotent", async () => {
    const repo = createTempTsRepo();

    // Dry run walks the wizard without writing any files and exposes Gemini & Codex mirror targets
    const dryNotes: string[] = [];
    const baseDryPrompts = createScriptedPrompts({
      multiselect: (message, initialValues) =>
        message.includes(".agents/skills/")
          ? [".gemini/skills", ".codex/skills"]
          : (initialValues ?? []),
    });
    const dryCode = await runCli(["--cwd", repo, "--dry-run", "--skip-install", "--no-agent"], {
      prompts: {
        ...baseDryPrompts,
        note: (message) => {
          dryNotes.push(message);
        },
      },
    });
    expect(dryCode).toBe(0);
    expect(dryNotes.join("\n")).toContain(".gemini/skills/correct -> .agents/skills/correct");
    expect(dryNotes.join("\n")).toContain(".codex/skills/correct -> .agents/skills/correct");
    expect(existsSync(join(repo, ".kanon.json"))).toBe(false);
    expect(existsSync(join(repo, "eslint.config.mjs"))).toBe(false);

    const facts = inspectRepo(repo);
    expect(facts.frameworks).toContain("react");
    expect(facts.packageManager).toBe("pnpm");

    const skills = {
      mode: "team-vendored" as const,
      canonicalDir: ".agents/skills",
      mirrors: [".github/skills", ".gemini/skills", ".codex/skills"] as const,
      mirrorStrategy: "symlink" as const,
    };

    const plan1 = computePlan({
      facts,
      manifest: undefined,
      selectedComponents: [...COMPONENT_IDS],
      optionsByComponent: new Map(),
      skills,
      registry: COMPONENT_REGISTRY,
      templatesDir: resolveTemplatesDir(),
    });

    const apply1 = await applyPlan(plan1, { skipInstall: true });
    expect(apply1.writtenFiles.length).toBeGreaterThan(20);
    expect(apply1.manifestChanged).toBe(true);
    expect(apply1.hadUnresolvedConflicts).toBe(false);

    expect(existsSync(join(repo, ".kanon/tsconfig.base.json"))).toBe(true);
    expect(existsSync(join(repo, "GLOSSARY.md"))).toBe(true);
    expect(existsSync(join(repo, ".kanon/eslint.base.mjs"))).toBe(true);
    expect(existsSync(join(repo, "eslint.config.mjs"))).toBe(true);
    expect(existsSync(join(repo, ".kanon/boundaries.base.cjs"))).toBe(true);
    expect(existsSync(join(repo, ".kanon/knip.base.json"))).toBe(true);
    expect(existsSync(join(repo, "check.sh"))).toBe(true);
    expect(existsSync(join(repo, ".agents/skills/verify-acme-app/SKILL.md"))).toBe(true);
    expect(existsSync(join(repo, ".agents/skills/debug-acme-app/SKILL.md"))).toBe(true);
    expect(existsSync(join(repo, "verification/bombadil/spec.ts"))).toBe(true);
    expect(existsSync(join(repo, ".agents/skills/statechart/SKILL.md"))).toBe(true);
    expect(statSync(join(repo, ".agents/skills/statechart/scripts/statechart")).mode & 0o111).not.toBe(0);
    expect(existsSync(join(repo, ".agents/skills/create-verification-skill/references/feature-map-example/README.md"))).toBe(true);
    expect(existsSync(join(repo, ".agents/skills/correct/SKILL.md"))).toBe(true);
    expect(readFileSync(join(repo, ".agents/skills/correct/SKILL.md"), "utf8")).toContain(
      "disable-model-invocation: true",
    );
    expect(existsSync(join(repo, ".agents/skills/kanon-bootstrap/SKILL.md"))).toBe(true);
    expect(existsSync(join(repo, ".agents/skills/domain-modeling/SKILL.md"))).toBe(true);
    expect(existsSync(join(repo, ".agents/skills/domain-modeling/GLOSSARY-FORMAT.md"))).toBe(true);
    expect(existsSync(join(repo, "AGENTS.md"))).toBe(true);
    expect(existsSync(join(repo, ".github/pull_request_template.md"))).toBe(true);

    const eslintWrapper = readFileSync(join(repo, "eslint.config.mjs"), "utf8");
    expect(eslintWrapper).toContain("createKanonReactEslintConfig");
    expect(existsSync(join(repo, ".kanon/eslint.react.mjs"))).toBe(true);

    const mirroredCorrect = join(repo, ".github/skills/correct");
    expect(lstatSync(mirroredCorrect).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(repo, ".gemini/skills/correct")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(repo, ".codex/skills/correct")).isSymbolicLink()).toBe(true);

    // Second run must perform ZERO mutations
    const manifestAfter1 = loadManifest(repo);
    expect(manifestAfter1).toBeDefined();
    expect(manifestAfter1?.skills.mirrors).toEqual([
      ".github/skills",
      ".gemini/skills",
      ".codex/skills",
    ]);

    const factsAfter1 = inspectRepo(repo);
    expect(factsAfter1.existingSkillDirs).toContain(".gemini/skills");
    expect(factsAfter1.existingSkillDirs).toContain(".codex/skills");

    const plan2 = computePlan({
      facts: factsAfter1,
      manifest: manifestAfter1,
      selectedComponents: [...COMPONENT_IDS],
      optionsByComponent: new Map(),
      skills,
      registry: COMPONENT_REGISTRY,
      templatesDir: resolveTemplatesDir(),
    });
    expect(plan2.counts.create).toBe(0);
    expect(plan2.counts.upgrade).toBe(0);
    expect(plan2.counts.patch).toBe(0);
    expect(plan2.counts.conflict).toBe(0);

    const apply2 = await applyPlan(plan2, { skipInstall: true });
    expect(apply2.writtenFiles).toEqual([]);
    expect(apply2.manifestChanged).toBe(false);
  });
});
