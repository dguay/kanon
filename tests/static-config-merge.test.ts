import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatMergeSnippets, formatPlan, formatStatus } from "../src/cli/render.js";
import { buildAgentPlan } from "../src/core/agent-bridge.js";
import { buildTaskPrompt, validateTaskArtifacts } from "../src/core/agent-runner.js";
import { loadManifest, saveManifest } from "../src/core/manifest.js";
import { computePlan } from "../src/core/planner.js";
import {
  missingMergeReferences,
  staticConfigMergeTask,
  validateStaticConfigMerge,
} from "../src/core/static-config-merge.js";
import { resolveTemplatesDir } from "../src/core/templates.js";
import type {
  BrownfieldChoice,
  ComponentId,
  KanonManifest,
  PlannedOp,
  RepoFacts,
  SkillsConfig,
  StaticConfigMergeSpec,
} from "../src/core/types.js";
import { COMPONENT_REGISTRY } from "../src/registry/index.js";

const templatesDir = resolveTemplatesDir();
const skills: SkillsConfig = { mode: "team-vendored", canonicalDir: ".agents/skills", mirrors: [], mirrorStrategy: "symlink" };
const BASE = "./.kanon/eslint.base.mjs";
const REACT = "./.kanon/eslint.react.mjs";

function makeFacts(configPaths: readonly string[], overrides: Partial<RepoFacts> = {}): RepoFacts {
  return {
    rootDir: "/virtual/merge",
    isGitRepo: true,
    gitHead: "1111111111111111111111111111111111111111",
    gitDirty: false,
    packageName: "merge-app",
    packageManager: "pnpm",
    packageJson: { name: "merge-app", dependencies: {}, devDependencies: {}, scripts: {} },
    stacks: ["typescript"],
    frameworks: ["node"],
    existingFiles: new Set(["package.json", ...configPaths]),
    existingSkillDirs: [],
    existingSkills: [],
    hybridDocs: {},
    toolConfigs: configPaths.map((path) => ({ path, kind: "eslint-flat", location: "file" })),
    toolMajors: {},
    ...overrides,
  };
}

function planLint(opts: {
  readonly facts: RepoFacts;
  readonly disk: Readonly<Record<string, string>>;
  readonly manifest?: KanonManifest;
  readonly choice?: BrownfieldChoice;
  readonly options?: Record<string, unknown>;
}) {
  const choices = new Map<ComponentId, BrownfieldChoice>();
  if (opts.choice !== undefined) choices.set("lint-rules", opts.choice);
  const optionsByComponent = new Map<ComponentId, Record<string, unknown>>();
  if (opts.options !== undefined) optionsByComponent.set("lint-rules", opts.options);
  return computePlan({
    facts: opts.facts,
    manifest: opts.manifest,
    selectedComponents: ["lint-rules"],
    optionsByComponent,
    brownfieldChoices: choices,
    skills,
    registry: COMPONENT_REGISTRY,
    templatesDir,
    readDiskFile: (p) => opts.disk[p],
    countDriftCommits: () => 0,
  });
}

function queueOps(ops: readonly PlannedOp[]): Extract<PlannedOp, { kind: "queue-agent" }>[] {
  return ops.filter((op): op is Extract<PlannedOp, { kind: "queue-agent" }> => op.kind === "queue-agent");
}

const spec: StaticConfigMergeSpec = { target: "eslint.config.mjs", references: [BASE], snippet: "snippet" };

describe("static-config merge validator", () => {
  it("passes only when the target references the preset as a real (uncommented) string literal", () => {
    expect(validateStaticConfigMerge(`import { createKanonEslintConfig } from "${BASE}";\nexport default [];\n`, spec).ok).toBe(true);
    expect(validateStaticConfigMerge(`import { createKanonEslintConfig } from '${BASE}';\n`, spec).ok).toBe(true);
    expect(validateStaticConfigMerge(`const { x } = require(\`${BASE}\`);\n`, spec).ok).toBe(true);

    const untouched = validateStaticConfigMerge("export default [{ rules: { eqeqeq: 'error' } }];\n", spec);
    expect(untouched.ok).toBe(false);
    expect(untouched.errors).toEqual([`eslint.config.mjs does not import or extend the kanon preset "${BASE}"`]);

    // Comments, near-misses, and URLs containing `//` never count as wiring.
    expect(validateStaticConfigMerge(`// import x from "${BASE}";\nexport default [];\n`, spec).ok).toBe(false);
    expect(validateStaticConfigMerge(`/* "${BASE}" */ export default [];\n`, spec).ok).toBe(false);
    expect(validateStaticConfigMerge('import x from "./.kanon/eslint.base.js";\n', spec).ok).toBe(false);
    expect(
      validateStaticConfigMerge(`const u = "https://example.com"; // note\nimport x from "${BASE}";\n`, spec).ok,
    ).toBe(true);

    const missing = validateStaticConfigMerge(undefined, spec);
    expect(missing.ok).toBe(false);
    expect(missing.errors[0]).toContain("Existing config is missing: eslint.config.mjs");
  });

  it("requires every expected reference", () => {
    const both: StaticConfigMergeSpec = { ...spec, references: [BASE, REACT] };
    expect(missingMergeReferences(`import a from "${BASE}";\n`, both)).toEqual([REACT]);
    expect(missingMergeReferences(`import a from "${BASE}";\nimport b from "${REACT}";\n`, both)).toEqual([]);
    expect(missingMergeReferences(undefined, both)).toEqual([BASE, REACT]);
  });

  it("builds a reusable Agent Task spec parameterized by target, references, and snippet", () => {
    const task = staticConfigMergeTask({
      target: "tsconfig.json",
      references: ["./.kanon/tsconfig.base.json"],
      snippet: '{ "extends": "./.kanon/tsconfig.base.json" }',
      toolLabel: "TypeScript config",
      templateVersion: 1,
    });
    expect(task.generatorSkill).toBe("kanon-bootstrap");
    expect(task.maintainSkill).toBeUndefined();
    expect(task.expectedPaths).toEqual(["tsconfig.json"]);
    expect(task.merge).toEqual({
      target: "tsconfig.json",
      references: ["./.kanon/tsconfig.base.json"],
      snippet: '{ "extends": "./.kanon/tsconfig.base.json" }',
    });
    expect(validateStaticConfigMerge('{ "extends": "./.kanon/tsconfig.base.json" }\n', task.merge!).ok).toBe(true);
  });
});

describe("lint-rules Merge/wire preset planning", () => {
  const disk = { "package.json": '{\n  "name": "merge-app"\n}\n', "eslint.config.mjs": "export default [];\n" };

  it("queues a static-config merge Agent Task, keeps the existing config untouched, and renders MERGE", () => {
    const plan = planLint({ facts: makeFacts(["eslint.config.mjs"]), disk });
    // The existing config is never written, moved, or adopted: it only appears as the merge task target.
    expect(plan.operations.some((op) => "path" in op && op.path === "eslint.config.mjs")).toBe(false);
    const queued = queueOps(plan.operations);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.componentId).toBe("lint-rules");
    expect(queued[0]?.task.status).toBe("pending");
    expect(queued[0]?.task.merge?.target).toBe("eslint.config.mjs");
    expect(queued[0]?.task.merge?.references).toEqual([BASE]);
    expect(queued[0]?.task.merge?.snippet).toContain(`import { createKanonEslintConfig } from "${BASE}";`);
    expect(queued[0]?.task.merge?.snippet).toContain("...createKanonEslintConfig({ browser: false }),");
    expect(plan.nextManifest.components["lint-rules"]?.agentTask?.merge?.target).toBe("eslint.config.mjs");

    const rendered = formatPlan(plan);
    expect(rendered).toMatch(/MERGE\s+eslint\.config\.mjs <- \.\/\.kanon\/eslint\.base\.mjs/);
    expect(rendered).toContain("Existing config wiring");
    expect(rendered).toContain("queued for /kanon-bootstrap");
    expect(rendered).not.toContain("GENERATE");
    expect(formatPlan(plan, { agentRunner: "codex" })).toContain("will run via codex");
  });

  it("targets the config ESLint actually loads, uses require() for CommonJS, and references the React preset when enabled", () => {
    const multi = planLint({
      facts: makeFacts(["eslint.config.mjs", "eslint.config.js"]),
      disk: { ...disk, "eslint.config.js": "export default [];\n" },
    });
    expect(queueOps(multi.operations)[0]?.task.merge?.target).toBe("eslint.config.js");

    const cjs = planLint({ facts: makeFacts(["eslint.config.cjs"]), disk: { ...disk, "eslint.config.cjs": "module.exports = [];\n" } });
    const cjsSnippet = queueOps(cjs.operations)[0]?.task.merge?.snippet ?? "";
    expect(cjsSnippet).toContain(`const { createKanonEslintConfig } = require("${BASE}");`);
    expect(cjsSnippet).toContain("module.exports = [");

    const react = planLint({
      facts: makeFacts(["eslint.config.mjs"]),
      disk,
      options: { react: true, allowUseEffectPaths: ["src/hooks/**"] },
    });
    const merge = queueOps(react.operations)[0]?.task.merge;
    expect(merge?.references).toEqual([BASE, REACT]);
    expect(merge?.snippet).toContain(`import { createKanonReactEslintConfig } from "${REACT}";`);
    expect(merge?.snippet).toContain('allowUseEffectPaths: ["src/hooks/**"]');
  });

  it("keeps a completed merge task stable on re-run and drops it when the resolution changes away from merge", () => {
    const facts = makeFacts(["eslint.config.mjs"]);
    const first = planLint({ facts, disk });
    const record = first.nextManifest.components["lint-rules"];
    if (record?.agentTask === undefined) throw new Error("expected merge task");
    const completed: KanonManifest = {
      ...first.nextManifest,
      components: {
        "lint-rules": { ...record, agentTask: { ...record.agentTask, status: "completed", syncCommit: "abcdef1234567" } },
      },
    };
    const wiredDisk = { ...disk, ".kanon/eslint.base.mjs": "x", "eslint.config.mjs": `import "${BASE}";\n` };
    const rerun = planLint({ facts, disk: wiredDisk, manifest: completed });
    expect(queueOps(rerun.operations)).toEqual([]);
    expect(rerun.nextManifest.components["lint-rules"]?.agentTask).toEqual(completed.components["lint-rules"]?.agentTask);

    const replaced = planLint({ facts, disk, manifest: completed, choice: { resolution: "replace" } });
    expect(replaced.nextManifest.components["lint-rules"]?.agentTask).toBeUndefined();
    expect(replaced.nextManifest.components["lint-rules"]?.brownfield?.resolution).toBe("replace");
  });
});

describe("merge tasks on the Manifest bridge", () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("round-trips the merge spec, lists it as a typed pending item, and builds a focused prompt with retry errors", () => {
    const dir = mkdtempSync(join(tmpdir(), "kanon-merge-unit-"));
    tempDirs.push(dir);
    const plan = planLint({
      facts: makeFacts(["eslint.config.mjs"], { rootDir: dir }),
      disk: { "package.json": '{\n  "name": "merge-app"\n}\n', "eslint.config.mjs": "export default [];\n" },
    });
    saveManifest(dir, plan.nextManifest);
    const loaded = loadManifest(dir);
    expect(loaded?.components["lint-rules"]?.agentTask).toEqual(plan.nextManifest.components["lint-rules"]?.agentTask);

    const agentPlan = buildAgentPlan(dir, loaded!);
    const item = agentPlan.pending[0];
    expect(item?.type).toBe("static-config-merge");
    expect(item?.merge?.target).toBe("eslint.config.mjs");
    expect(item?.completeCommand).toContain("kanon agent-plan --complete lint-rules");

    const prompt = buildTaskPrompt(dir, makeFacts([], { rootDir: dir }), item!, ['eslint.config.mjs does not import or extend the kanon preset "./.kanon/eslint.base.mjs"']);
    expect(prompt).toContain("static-config merge");
    expect(prompt).toContain("The only file you may edit: eslint.config.mjs");
    expect(prompt).toContain(`"${BASE}"`);
    expect(prompt).toContain(item!.merge!.snippet.trimEnd());
    expect(prompt).toContain("Previous Attempt Failed Deterministic Validation");
    expect(prompt).not.toContain("## Methodology");

    expect(validateTaskArtifacts(dir, item!).ok).toBe(false);

    const status = formatStatus(loaded!, COMPONENT_REGISTRY, agentPlan);
    expect(status).toContain(`pending merge: wire ${BASE} into eslint.config.mjs`);
    const snippets = formatMergeSnippets(agentPlan.pending);
    expect(snippets).toContain(item!.merge!.snippet.trimEnd());
    expect(snippets).toContain("/kanon-bootstrap");
  });
});
