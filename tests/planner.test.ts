import { describe, expect, it } from "vitest";
import { z } from "zod";
import { computePlan } from "../src/core/planner.js";
import {
  KANON_VERSION,
  hashContent,
  type ComponentDefinition,
  type KanonManifest,
  type RepoFacts,
  type SkillsConfig,
} from "../src/core/types.js";

const baseFacts: RepoFacts = {
  rootDir: "/virtual/repo",
  isGitRepo: true,
  gitHead: "1111111111111111111111111111111111111111",
  gitDirty: false,
  packageName: "demo",
  packageManager: "pnpm",
  packageJson: { name: "demo", dependencies: {}, devDependencies: {}, scripts: {} },
  stacks: ["typescript"],
  frameworks: ["node"],
  existingFiles: new Set(["package.json"]),
  existingSkillDirs: [],
  existingSkills: [],
  hybridDocs: {},
  toolConfigs: [],
  toolMajors: {},
};

const baseSkills: SkillsConfig = {
  mode: "team-vendored",
  canonicalDir: ".agents/skills",
  mirrors: [],
  mirrorStrategy: "symlink",
};

function makeFakeComponent(managedContent: string, templateVersion = 1): ComponentDefinition {
  return {
    id: "lint-rules",
    layer: 2,
    mode: "hybrid",
    summary: "test component",
    stacks: ["typescript"],
    templateVersion,
    optionsSchema: z.object({}),
    defaultOptions: () => ({}),
    planArtifacts: () => ({
      files: [
        { path: ".kanon/base.mjs", ownership: "managed", content: managedContent },
        { path: "eslint.config.mjs", ownership: "scaffold-once", content: "export default [];\n" },
      ],
      agentTask: {
        generatorSkill: "create-verification-skill",
        maintainSkill: "maintain-verification-skill",
        templateVersion,
        expectedPaths: [".agents/skills/verify-demo/SKILL.md"],
        defaultCoveredPaths: ["src/**"],
        summary: "test",
        proofStandard: "run once",
      },
    }),
  };
}

describe("computePlan 3-way reconciliation", () => {
  it("auto-upgrades unmodified managed files, preserves scaffold-once, and flags conflicts on local edits", () => {
    const v1Base = "// v1 base\n";
    const v2Base = "// v2 base\n";
    const localEdit = "// human edited managed file\n";

    const manifest: KanonManifest = {
      schemaVersion: 1,
      kanonVersion: KANON_VERSION,
      stack: { languages: ["typescript"], frameworks: ["node"], packageManager: "pnpm" },
      skills: baseSkills,
      components: {
        "lint-rules": {
          version: KANON_VERSION,
          options: {},
          files: {
            ".kanon/base.mjs": { ownership: "managed", baseHash: hashContent(v1Base) },
            "eslint.config.mjs": { ownership: "scaffold-once", baseHash: hashContent("export default [];\n") },
          },
          ownedJsonKeys: {},
          agentTask: {
            generatorSkill: "create-verification-skill",
            maintainSkill: "maintain-verification-skill",
            status: "completed",
            templateVersion: 1,
            expectedPaths: [".agents/skills/verify-demo/SKILL.md"],
            coveredPaths: ["src/**"],
            summary: "test",
            proofStandard: "run once",
            syncCommit: "1111111111111111111111111111111111111111",
          },
        },
      },
    };

    // Case 1: Untouched managed file + v2 template + 4 commits drift -> clean UPGRADE + STALE flag, scaffold-once NOOP
    const upgradePlan = computePlan({
      facts: baseFacts,
      manifest,
      selectedComponents: ["lint-rules"],
      optionsByComponent: new Map(),
      skills: baseSkills,
      registry: [makeFakeComponent(v2Base, 1)],
      templatesDir: "/unused",
      readDiskFile: (rel) => {
        if (rel === ".kanon/base.mjs") return v1Base;
        if (rel === "eslint.config.mjs") return "// custom repo overrides\n";
        return undefined;
      },
      countDriftCommits: () => 4,
    });

    expect(upgradePlan.counts.upgrade).toBe(1);
    expect(upgradePlan.counts.conflict).toBe(0);
    expect(upgradePlan.counts.staleAgent).toBe(1);
    expect(
      upgradePlan.operations.find((op) => op.kind === "noop" && op.path === "eslint.config.mjs"),
    ).toBeDefined();

    // Case 2: Locally edited managed file + same v1 template -> local-drift (no conflict, no overwrite)
    const driftPlan = computePlan({
      facts: baseFacts,
      manifest,
      selectedComponents: ["lint-rules"],
      optionsByComponent: new Map(),
      skills: baseSkills,
      registry: [makeFakeComponent(v1Base, 1)],
      templatesDir: "/unused",
      readDiskFile: (rel) => (rel === ".kanon/base.mjs" ? localEdit : "export default [];\n"),
      countDriftCommits: () => 0,
    });

    expect(driftPlan.counts.localDrift).toBe(1);
    expect(driftPlan.counts.conflict).toBe(0);
    expect(driftPlan.counts.upgrade).toBe(0);

    // Case 3: Locally edited managed file + new v2 template -> CONFLICT
    const conflictPlan = computePlan({
      facts: baseFacts,
      manifest,
      selectedComponents: ["lint-rules"],
      optionsByComponent: new Map(),
      skills: baseSkills,
      registry: [makeFakeComponent(v2Base, 1)],
      templatesDir: "/unused",
      readDiskFile: (rel) => (rel === ".kanon/base.mjs" ? localEdit : "export default [];\n"),
      countDriftCommits: () => 0,
    });

    expect(conflictPlan.counts.conflict).toBe(1);
    expect(conflictPlan.counts.upgrade).toBe(0);

    // Case 4: Template schema bumped (1 -> 2) -> queues schema-upgrade agent task
    const schemaBumpPlan = computePlan({
      facts: baseFacts,
      manifest,
      selectedComponents: ["lint-rules"],
      optionsByComponent: new Map(),
      skills: baseSkills,
      registry: [makeFakeComponent(v1Base, 2)],
      templatesDir: "/unused",
      readDiskFile: (rel) => (rel === ".kanon/base.mjs" ? v1Base : "export default [];\n"),
      countDriftCommits: () => 0,
    });

    expect(schemaBumpPlan.counts.queueAgent).toBe(1);
    expect(
      schemaBumpPlan.operations.find(
        (op) => op.kind === "queue-agent" && op.reason === "schema-upgrade",
      ),
    ).toBeDefined();
  });
});
