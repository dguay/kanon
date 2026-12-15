import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatPlan } from "../src/cli/render.js";
import { resolveBrownfield } from "../src/core/brownfield.js";
import { inspectRepo, parseSemverMajor } from "../src/core/inspector.js";
import { loadManifest, saveManifest } from "../src/core/manifest.js";
import { computePlan } from "../src/core/planner.js";
import { resolveTemplatesDir } from "../src/core/templates.js";
import {
  KANON_VERSION,
  type BrownfieldChoice,
  type ComponentDefinition,
  type ComponentId,
  type DetectedToolConfig,
  type KanonManifest,
  type PlannedOp,
  type RepoFacts,
  type SkillsConfig,
} from "../src/core/types.js";
import { COMPONENT_REGISTRY, findComponent } from "../src/registry/index.js";

const templatesDir = resolveTemplatesDir();
const skills: SkillsConfig = {
  mode: "team-vendored",
  canonicalDir: ".agents/skills",
  mirrors: [],
  mirrorStrategy: "symlink",
};

function lintRules(): ComponentDefinition {
  const def = findComponent("lint-rules");
  if (def === undefined) throw new Error("lint-rules missing from registry");
  return def;
}

function file(path: string, kind: DetectedToolConfig["kind"]): DetectedToolConfig {
  return { path, kind, location: "file" };
}

function makeFacts(overrides: Partial<RepoFacts> = {}): RepoFacts {
  return {
    rootDir: "/virtual/brownfield",
    isGitRepo: true,
    gitHead: "1111111111111111111111111111111111111111",
    gitDirty: false,
    packageName: "brownfield",
    packageManager: "pnpm",
    packageJson: { name: "brownfield", dependencies: {}, devDependencies: {}, scripts: {} },
    stacks: ["typescript"],
    frameworks: ["node"],
    existingFiles: new Set(["package.json"]),
    existingSkillDirs: [],
    existingSkills: [],
    hybridDocs: {},
    toolConfigs: [],
    toolMajors: {},
    ...overrides,
  };
}

function planLint(opts: {
  readonly facts: RepoFacts;
  readonly disk: Readonly<Record<string, string>>;
  readonly manifest?: KanonManifest;
  readonly choice?: BrownfieldChoice;
}) {
  const choices = new Map<ComponentId, BrownfieldChoice>();
  if (opts.choice !== undefined) choices.set("lint-rules", opts.choice);
  return computePlan({
    facts: opts.facts,
    manifest: opts.manifest,
    selectedComponents: ["lint-rules"],
    optionsByComponent: new Map(),
    brownfieldChoices: choices,
    skills,
    registry: COMPONENT_REGISTRY,
    templatesDir,
    readDiskFile: (p) => opts.disk[p],
    countDriftCommits: () => 0,
  });
}

function opsOf<K extends PlannedOp["kind"]>(ops: readonly PlannedOp[], kind: K): Extract<PlannedOp, { kind: K }>[] {
  return ops.filter((op): op is Extract<PlannedOp, { kind: K }> => op.kind === kind);
}

function createdPaths(ops: readonly PlannedOp[]): string[] {
  return opsOf(ops, "create").map((op) => op.path);
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseSemverMajor", () => {
  it("extracts majors from versions and simple ranges, ignoring tags and protocols", () => {
    expect(parseSemverMajor("10.17.0")).toBe(10);
    expect(parseSemverMajor("^9.25.0")).toBe(9);
    expect(parseSemverMajor("~8.57.1")).toBe(8);
    expect(parseSemverMajor(">=9 <10")).toBe(9);
    expect(parseSemverMajor("v9")).toBe(9);
    expect(parseSemverMajor("npm:eslint@^8.0.0")).toBe(8);
    expect(parseSemverMajor("latest")).toBeUndefined();
    expect(parseSemverMajor("*")).toBeUndefined();
    expect(parseSemverMajor("workspace:*")).toBeUndefined();
  });
});

describe("inspectRepo brownfield detection", () => {
  it("reports every supported linter config and installed tool majors", () => {
    const dir = mkdtempSync(join(tmpdir(), "kanon-inspect-"));
    tempDirs.push(dir);
    const configFiles = [
      "eslint.config.mjs",
      "eslint.config.js",
      "eslint.config.ts",
      "eslint.config.cjs",
      ".eslintrc",
      ".eslintrc.js",
      ".eslintrc.cjs",
      ".eslintrc.json",
      ".eslintrc.yml",
      ".eslintrc.yaml",
      "biome.json",
      "biome.jsonc",
      "oxlintrc.json",
      ".oxlintrc.json",
    ];
    for (const name of configFiles) writeFileSync(join(dir, name), "{}\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "inspect-me",
        eslintConfig: { extends: "eslint:recommended" },
        devDependencies: { eslint: "^8.57.0", "@biomejs/biome": "^1.9.4", oxlint: "0.15.0" },
      }),
    );
    // node_modules wins over the declared range
    mkdirSync(join(dir, "node_modules/eslint"), { recursive: true });
    writeFileSync(join(dir, "node_modules/eslint/package.json"), JSON.stringify({ version: "9.3.0" }));

    const facts = inspectRepo(dir);
    expect(facts.toolConfigs.map((c) => c.path)).toEqual([...configFiles, "package.json#eslintConfig"]);
    expect(facts.toolConfigs.find((c) => c.path === "eslint.config.cjs")?.kind).toBe("eslint-flat");
    expect(facts.toolConfigs.find((c) => c.path === ".eslintrc.yaml")?.kind).toBe("eslint-legacy");
    expect(facts.toolConfigs.find((c) => c.path === "biome.jsonc")?.kind).toBe("biome");
    expect(facts.toolConfigs.find((c) => c.path === ".oxlintrc.json")?.kind).toBe("oxlint");
    expect(facts.toolConfigs.find((c) => c.path === "package.json#eslintConfig")).toEqual({
      path: "package.json#eslintConfig",
      kind: "eslint-legacy",
      location: "package-json-key",
    });
    expect(facts.toolMajors).toEqual({ eslint: 9, "@biomejs/biome": 1, oxlint: 0 });
  });

  it("reports nothing on a repo without linters", () => {
    const dir = mkdtempSync(join(tmpdir(), "kanon-inspect-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "clean" }));
    const facts = inspectRepo(dir);
    expect(facts.toolConfigs).toEqual([]);
    expect(facts.toolMajors).toEqual({});
  });
});

describe("lint-rules brownfield detection defaults", () => {
  const detect = (configs: DetectedToolConfig[], toolMajors: Record<string, number> = {}) =>
    lintRules().detectBrownfield?.({ facts: makeFacts({ toolConfigs: configs, toolMajors }), templatesDir });

  it("defaults compatible flat ESLint configs to merge", () => {
    const detection = detect([file("eslint.config.js", "eslint-flat")]);
    expect(detection?.compatible).toBe(true);
    expect(detection?.defaultResolution).toBe("merge");
    expect(detection?.resolutions).toEqual(["merge", "adopt", "replace"]);
    expect(detection?.majorMismatch).toBeUndefined();
  });

  it("defaults Biome, Oxlint, legacy eslintrc and package.json eslintConfig to adopt", () => {
    for (const cfg of [
      file("biome.json", "biome"),
      file(".oxlintrc.json", "oxlint"),
      file(".eslintrc.json", "eslint-legacy"),
    ]) {
      const detection = detect([cfg]);
      expect(detection?.compatible).toBe(false);
      expect(detection?.defaultResolution).toBe("adopt");
      expect(detection?.resolutions).toEqual(["adopt", "replace"]);
    }
    const embedded = detect([
      { path: "package.json#eslintConfig", kind: "eslint-legacy", location: "package-json-key" },
    ]);
    expect(embedded?.defaultResolution).toBe("adopt");
    // An embedded package.json key cannot be moved to a .kanon.bak file.
    expect(embedded?.resolutions).toEqual(["adopt"]);
  });

  it("flags an installed ESLint major older than the preset", () => {
    const detection = detect([file("eslint.config.mjs", "eslint-flat")], { eslint: 9 });
    expect(detection?.majorMismatch).toEqual({ packageName: "eslint", installedMajor: 9, presetMajor: 10 });
    expect(detect([file("eslint.config.mjs", "eslint-flat")], { eslint: 10 })?.majorMismatch).toBeUndefined();
  });

  it("returns nothing without linter configs", () => {
    expect(detect([])).toBeUndefined();
  });
});

describe("pure brownfield planning", () => {
  it("Adopt as-is skips presets, packages and the lint script, surfaces ADOPT, and records adoption", () => {
    const facts = makeFacts({
      toolConfigs: [file("biome.json", "biome")],
      packageJson: { name: "brownfield", dependencies: {}, devDependencies: {}, scripts: {} },
    });
    const disk = { "package.json": '{\n  "name": "brownfield"\n}\n', "biome.json": "{}\n" };
    const plan = planLint({ facts, disk });

    expect(createdPaths(plan.operations)).toEqual([]);
    expect(opsOf(plan.operations, "install-packages")).toEqual([]);
    expect(opsOf(plan.operations, "patch-json")).toEqual([]);
    expect(opsOf(plan.operations, "adopt")).toEqual([
      { kind: "adopt", componentId: "lint-rules", path: "biome.json", tool: "biome", reason: "selected" },
    ]);
    expect(plan.counts.adopt).toBe(1);
    expect(plan.nextManifest.schemaVersion).toBe(1);
    expect(plan.nextManifest.components["lint-rules"]?.brownfield).toEqual({
      resolution: "adopt",
      tool: "biome",
      paths: ["biome.json"],
    });
    expect(plan.nextManifest.components["lint-rules"]?.files).toEqual({});

    const rendered = formatPlan(plan);
    expect(rendered).toContain("ADOPT");
    expect(rendered).toContain("biome.json");
    expect(rendered).toContain("1 adopt");
  });

  it("re-running with a recorded adoption is a noop that never re-adopts or re-surfaces", () => {
    const facts = makeFacts({ toolConfigs: [file("biome.json", "biome")] });
    const disk = { "package.json": '{\n  "name": "brownfield"\n}\n', "biome.json": "{}\n" };
    const first = planLint({ facts, disk });
    const second = planLint({ facts, disk, manifest: first.nextManifest });
    expect(second.counts.adopt).toBe(0);
    expect(second.counts.create + second.counts.patch + second.counts.replace).toBe(0);
    expect(second.operations).toContainEqual({
      kind: "noop",
      componentId: "lint-rules",
      path: "biome.json",
      reason: "adopted",
    });
    expect(second.nextManifest).toEqual(first.nextManifest);
    expect(formatPlan(second)).toContain("Everything is already up to date");
  });

  it("Merge/wire preset writes presets but leaves the existing flat config untouched", () => {
    const facts = makeFacts({ toolConfigs: [file("eslint.config.js", "eslint-flat")] });
    const disk = { "package.json": '{\n  "name": "brownfield"\n}\n', "eslint.config.js": "export default [];\n" };
    const plan = planLint({ facts, disk });
    expect(createdPaths(plan.operations)).toEqual([".kanon/eslint.base.mjs"]);
    expect(opsOf(plan.operations, "replace")).toEqual([]);
    expect(opsOf(plan.operations, "adopt")).toEqual([]);
    expect(plan.nextManifest.components["lint-rules"]?.brownfield?.resolution).toBe("merge");
  });

  it("Backup & replace moves alternate filenames aside and scaffolds the kanon wrapper", () => {
    const facts = makeFacts({
      toolConfigs: [file("eslint.config.js", "eslint-flat"), file(".eslintrc.json", "eslint-legacy")],
    });
    const disk = {
      "package.json": '{\n  "name": "brownfield"\n}\n',
      "eslint.config.js": "export default [];\n",
      ".eslintrc.json": "{}\n",
      // An earlier backup forces a fresh, still *.kanon.bak-suffixed name instead of clobbering it.
      ".eslintrc.json.kanon.bak": "{ \"old\": true }\n",
    };
    const plan = planLint({ facts, disk, choice: { resolution: "replace" } });

    const replaceOps = opsOf(plan.operations, "replace");
    expect(replaceOps.map((op) => [op.path, op.backupPath])).toEqual([
      ["eslint.config.js", "eslint.config.js.kanon.bak"],
      [".eslintrc.json", ".eslintrc.json.1.kanon.bak"],
    ]);
    expect(createdPaths(plan.operations)).toContain("eslint.config.mjs");
    const firstReplace = plan.operations.findIndex((op) => op.kind === "replace");
    const wrapperCreate = plan.operations.findIndex((op) => op.kind === "create" && op.path === "eslint.config.mjs");
    expect(firstReplace).toBeLessThan(wrapperCreate);
    expect(plan.nextManifest.components["lint-rules"]?.brownfield).toEqual({
      resolution: "replace",
      tool: "eslint-flat+eslint-legacy",
      paths: ["eslint.config.js", ".eslintrc.json"],
      backups: ["eslint.config.js.kanon.bak", ".eslintrc.json.1.kanon.bak"],
    });

    const rendered = formatPlan(plan);
    expect(rendered).toContain("REPLACE");
    expect(rendered).toContain("eslint.config.js -> eslint.config.js.kanon.bak");
    expect(rendered).toContain("2 replace");
  });

  it("Backup & replace of eslint.config.mjs itself recreates the wrapper at the same path", () => {
    const facts = makeFacts({ toolConfigs: [file("eslint.config.mjs", "eslint-flat")] });
    const disk = { "package.json": '{\n  "name": "brownfield"\n}\n', "eslint.config.mjs": "export default [1];\n" };
    const plan = planLint({ facts, disk, choice: { resolution: "replace" } });
    expect(opsOf(plan.operations, "replace").map((op) => op.backupPath)).toEqual(["eslint.config.mjs.kanon.bak"]);
    const wrapper = opsOf(plan.operations, "create").find((op) => op.path === "eslint.config.mjs");
    expect(wrapper?.content).toContain("createKanonEslintConfig");
  });

  it("the major guard falls back to adopt unless the upgrade is explicitly chosen", () => {
    const facts = makeFacts({
      toolConfigs: [file("eslint.config.mjs", "eslint-flat")],
      toolMajors: { eslint: 9, "@eslint/js": 9 },
      packageJson: {
        name: "brownfield",
        dependencies: {},
        devDependencies: { eslint: "^9.25.0", "@eslint/js": "^9.25.0" },
        scripts: { lint: "eslint ." },
      },
    });
    const disk = { "package.json": '{\n  "name": "brownfield"\n}\n', "eslint.config.mjs": "export default [];\n" };

    // Non-interactive default (merge) and explicit merge/replace both fall back without the upgrade flag.
    for (const choice of [undefined, { resolution: "merge" as const }, { resolution: "replace" as const }]) {
      const plan = planLint({ facts, disk, ...(choice !== undefined ? { choice } : {}) });
      expect(opsOf(plan.operations, "adopt")).toEqual([
        { kind: "adopt", componentId: "lint-rules", path: "eslint.config.mjs", tool: "eslint-flat", reason: "major-mismatch" },
      ]);
      expect(opsOf(plan.operations, "install-packages")).toEqual([]);
      expect(createdPaths(plan.operations)).toEqual([]);
    }
    expect(formatPlan(planLint({ facts, disk }))).toContain("older major than kanon preset");

    const upgraded = planLint({ facts, disk, choice: { resolution: "merge", upgradeMajor: true } });
    expect(opsOf(upgraded.operations, "adopt")).toEqual([]);
    const install = opsOf(upgraded.operations, "install-packages")[0];
    const eslintPkg = install?.devPackages.find((p) => p.name === "eslint");
    expect(eslintPkg).toEqual({ name: "eslint", version: "^10.17.0", dev: true, forceInstall: true });
    expect(install?.devPackages.find((p) => p.name === "@eslint/js")?.forceInstall).toBe(true);
    expect(install?.devPackages.find((p) => p.name === "typescript-eslint")?.forceInstall).toBeUndefined();
    expect(upgraded.nextManifest.components["lint-rules"]?.brownfield).toEqual({
      resolution: "merge",
      tool: "eslint-flat",
      paths: ["eslint.config.mjs"],
      upgradeMajor: true,
    });
  });

  it("ignores configs kanon already tracks, so fresh installs never turn into brownfield on re-run", () => {
    const facts = makeFacts({ toolConfigs: [file("eslint.config.mjs", "eslint-flat")] });
    const resolved = resolveBrownfield({
      def: lintRules(),
      facts,
      templatesDir,
      prevRecord: {
        version: KANON_VERSION,
        options: {},
        files: { "eslint.config.mjs": { ownership: "scaffold-once", baseHash: `sha256:${"a".repeat(64)}` } },
        ownedJsonKeys: {},
      },
      choice: { resolution: "replace" },
    });
    expect(resolved).toBeUndefined();
  });
});

describe("manifest brownfield persistence", () => {
  it("round-trips the optional brownfield record and still parses older schemaVersion 1 manifests", () => {
    const dir = mkdtempSync(join(tmpdir(), "kanon-manifest-"));
    tempDirs.push(dir);
    const base: KanonManifest = {
      schemaVersion: 1,
      kanonVersion: KANON_VERSION,
      stack: { languages: ["typescript"], frameworks: ["node"], packageManager: "pnpm" },
      skills,
      components: {
        "lint-rules": { version: KANON_VERSION, options: {}, files: {}, ownedJsonKeys: {} },
      },
    };
    saveManifest(dir, base);
    expect(loadManifest(dir)?.components["lint-rules"]?.brownfield).toBeUndefined();

    const adopted: KanonManifest = {
      ...base,
      components: {
        "lint-rules": {
          version: KANON_VERSION,
          options: {},
          files: {},
          ownedJsonKeys: {},
          brownfield: { resolution: "replace", tool: "biome", paths: ["biome.json"], backups: ["biome.json.kanon.bak"] },
        },
      },
    };
    saveManifest(dir, adopted);
    expect(loadManifest(dir)).toEqual(adopted);
  });
});
