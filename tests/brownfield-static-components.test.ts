import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveBrownfield } from "../src/core/brownfield.js";
import { inspectRepo } from "../src/core/inspector.js";
import { computePlan } from "../src/core/planner.js";
import { scriptInvokesCheckGate, validateStaticConfigMerge } from "../src/core/static-config-merge.js";
import { resolveTemplatesDir } from "../src/core/templates.js";
import type {
  BrownfieldChoice,
  ComponentDefinition,
  ComponentId,
  DetectedToolConfig,
  PlannedOp,
  RepoFacts,
  SkillsConfig,
  StaticConfigMergeSpec,
} from "../src/core/types.js";
import { COMPONENT_REGISTRY, findComponent } from "../src/registry/index.js";

const templatesDir = resolveTemplatesDir();
const skills: SkillsConfig = { mode: "team-vendored", canonicalDir: ".agents/skills", mirrors: [], mirrorStrategy: "symlink" };

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function component(id: ComponentId): ComponentDefinition {
  const def = findComponent(id);
  if (def === undefined) throw new Error(`${id} missing from registry`);
  return def;
}

function cfg(path: string, kind: DetectedToolConfig["kind"]): DetectedToolConfig {
  return path.startsWith("package.json#")
    ? { path, kind, location: "package-json-key" }
    : { path, kind, location: "file" };
}

function makeFacts(toolConfigs: readonly DetectedToolConfig[], overrides: Partial<RepoFacts> = {}): RepoFacts {
  return {
    rootDir: "/virtual/static-brownfield",
    isGitRepo: true,
    gitHead: "1111111111111111111111111111111111111111",
    gitDirty: false,
    packageName: "static-brownfield",
    packageManager: "npm",
    packageJson: { name: "static-brownfield", dependencies: {}, devDependencies: {}, scripts: {} },
    stacks: ["typescript"],
    frameworks: ["node"],
    existingFiles: new Set(["package.json"]),
    existingSkillDirs: [],
    existingSkills: [],
    hybridDocs: {},
    toolConfigs,
    toolMajors: {},
    ...overrides,
  };
}

const PACKAGE_JSON = '{\n  "name": "static-brownfield"\n}\n';

function plan(
  id: ComponentId,
  facts: RepoFacts,
  disk: Readonly<Record<string, string>>,
  choice?: BrownfieldChoice,
) {
  const choices = new Map<ComponentId, BrownfieldChoice>();
  if (choice !== undefined) choices.set(id, choice);
  return computePlan({
    facts,
    manifest: undefined,
    selectedComponents: [id],
    optionsByComponent: new Map(),
    brownfieldChoices: choices,
    skills,
    registry: COMPONENT_REGISTRY,
    templatesDir,
    readDiskFile: (p) => (p === "package.json" ? PACKAGE_JSON : disk[p]),
    countDriftCommits: () => 0,
  });
}

function opsOf<K extends PlannedOp["kind"]>(ops: readonly PlannedOp[], kind: K): Extract<PlannedOp, { kind: K }>[] {
  return ops.filter((op): op is Extract<PlannedOp, { kind: K }> => op.kind === kind);
}

interface Case {
  readonly id: ComponentId;
  readonly config: DetectedToolConfig;
  readonly mergeTarget: string;
  readonly references: readonly string[];
  readonly syntax?: StaticConfigMergeSpec["syntax"];
  /** Files kanon writes on Merge/wire (managed presets). */
  readonly presets: readonly string[];
  /** Files kanon scaffolds on a fresh install / Backup & replace (never on merge). */
  readonly scaffold: string;
}

const MERGE_CASES: readonly Case[] = [
  {
    id: "strict-types",
    config: cfg("tsconfig.json", "tsconfig"),
    mergeTarget: "tsconfig.json",
    references: ["./.kanon/tsconfig.base.json"],
    presets: [".kanon/tsconfig.base.json"],
    scaffold: "tsconfig.json",
  },
  {
    id: "import-boundaries",
    config: cfg(".dependency-cruiser.js", "dependency-cruiser"),
    mergeTarget: ".dependency-cruiser.js",
    references: ["./.kanon/boundaries.base.cjs"],
    presets: [".kanon/boundaries.base.cjs"],
    scaffold: "dependency-cruiser.cjs",
  },
  {
    id: "dead-code",
    config: cfg("knip.config.ts", "knip"),
    mergeTarget: "knip.config.ts",
    references: ["./.kanon/knip.base.json"],
    presets: [".kanon/knip.base.json"],
    scaffold: "knip.json",
  },
  {
    id: "check-gate",
    config: cfg("check.sh", "check-script"),
    mergeTarget: "check.sh",
    references: ["./.kanon/run-gate.sh"],
    syntax: "shell",
    presets: [".kanon/run-gate.sh"],
    scaffold: "check.sh",
  },
  {
    id: "test-harness",
    config: cfg("vitest.config.mts", "vitest"),
    mergeTarget: "vitest.config.mts",
    references: ["./.kanon/vitest.base.mjs"],
    presets: [".kanon/vitest.base.mjs", ".kanon/vitest.base.d.mts"],
    scaffold: "vitest.config.ts",
  },
  {
    id: "codemods",
    config: cfg("sgconfig.yaml", "ast-grep"),
    mergeTarget: "sgconfig.yaml",
    references: [".kanon/codemods"],
    syntax: "yaml",
    presets: [
      ".kanon/codemods/no-shipped-console-log.yml",
      ".kanon/codemods/no-await-in-loop.yml",
      ".kanon/codemods/no-non-null-assertion.yml",
    ],
    scaffold: "sgconfig.yml",
  },
];

describe("inspectRepo shared detection table", () => {
  it("detects every static Component config, package.json-embedded configs, and the relevant tool majors", () => {
    const dir = mkdtempSync(join(tmpdir(), "kanon-inspect-static-"));
    tempDirs.push(dir);
    const files: Record<string, DetectedToolConfig["kind"]> = {
      "tsconfig.json": "tsconfig",
      "dependency-cruiser.cjs": "dependency-cruiser",
      ".dependency-cruiser.js": "dependency-cruiser",
      ".dependency-cruiser.cjs": "dependency-cruiser",
      ".dependency-cruiser.mjs": "dependency-cruiser",
      ".dependency-cruiser.json": "dependency-cruiser-json",
      "knip.json": "knip-json",
      "knip.jsonc": "knip-json",
      "knip.config.ts": "knip",
      "knip.config.js": "knip",
      "knip.config.mjs": "knip",
      "knip.config.cjs": "knip",
      "check.sh": "check-script",
      "vitest.config.ts": "vitest",
      "vitest.config.mts": "vitest",
      "vitest.config.js": "vitest",
      "vitest.config.mjs": "vitest",
      "jest.config.ts": "jest",
      "jest.config.js": "jest",
      "jest.config.cjs": "jest",
      "jest.config.mjs": "jest",
      "jest.config.json": "jest",
      "sgconfig.yml": "ast-grep",
      "sgconfig.yaml": "ast-grep",
    };
    for (const name of Object.keys(files)) writeFileSync(join(dir, name), "{}\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "inspect-static",
        knip: { entry: ["src/main.ts"] },
        jest: { testEnvironment: "node" },
        devDependencies: {
          typescript: "~4.9.5",
          "dependency-cruiser": "^15.0.0",
          knip: "^4.6.0",
          vitest: "^2.1.0",
          jest: "^29.7.0",
          "@ast-grep/cli": "0.36.1",
        },
      }),
    );

    const facts = inspectRepo(dir);
    expect(facts.toolConfigs).toEqual([
      ...Object.entries(files).map(([path, kind]) => cfg(path, kind)),
      cfg("package.json#knip", "knip-json"),
      cfg("package.json#jest", "jest"),
    ]);
    expect(facts.toolMajors).toEqual({
      typescript: 4,
      "dependency-cruiser": 15,
      knip: 4,
      vitest: 2,
      jest: 29,
      "@ast-grep/cli": 0,
    });
  });

  it("flags package.json#scripts.check only when scripts.check does not already invoke ./check.sh", () => {
    const inspectPkg = (scripts: Record<string, string>) => {
      const dir = mkdtempSync(join(tmpdir(), "kanon-inspect-pkg-check-"));
      tempDirs.push(dir);
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pkg-check", scripts }));
      return inspectRepo(dir).toolConfigs;
    };

    expect(inspectPkg({ check: "bun run test && bun run typecheck && bun run build" })).toEqual([
      cfg("package.json#scripts.check", "check-script"),
    ]);
    expect(inspectPkg({ check: "scripts/check.sh" })).toEqual([
      cfg("package.json#scripts.check", "check-script"),
    ]);
    expect(inspectPkg({ check: "./check.sh" })).toEqual([]);
    expect(inspectPkg({ check: "sh ./check.sh" })).toEqual([]);
    expect(inspectPkg({ check: "./check.sh && bun run build" })).toEqual([]);
    expect(inspectPkg({ test: "vitest run" })).toEqual([]);
  });
});

describe("static Component brownfield detection defaults", () => {
  function detect(id: ComponentId, configs: readonly DetectedToolConfig[]) {
    return component(id).detectBrownfield?.({ facts: makeFacts(configs), templatesDir });
  }

  it.each(MERGE_CASES)("$id: a compatible $config.path defaults to Merge/wire preset with all three resolutions", (c) => {
    expect(detect(c.id, [c.config])).toMatchObject({
      paths: [c.config.path],
      compatible: true,
      resolutions: ["merge", "adopt", "replace"],
      defaultResolution: "merge",
    });
    expect(detect(c.id, [])).toBeUndefined();
  });

  it("defaults incompatible tools and formats to Adopt as-is (no Merge/wire offered)", () => {
    expect(detect("test-harness", [cfg("jest.config.js", "jest")])).toMatchObject({
      tool: "jest",
      compatible: false,
      resolutions: ["adopt", "replace"],
      defaultResolution: "adopt",
    });
    // A repo carrying both runners is still incompatible as a whole.
    expect(detect("test-harness", [cfg("vitest.config.ts", "vitest"), cfg("jest.config.ts", "jest")])).toMatchObject({
      tool: "vitest+jest",
      defaultResolution: "adopt",
      resolutions: ["adopt", "replace"],
    });
    expect(detect("import-boundaries", [cfg(".dependency-cruiser.json", "dependency-cruiser-json")])).toMatchObject({
      defaultResolution: "adopt",
      resolutions: ["adopt", "replace"],
    });
    expect(detect("dead-code", [cfg("knip.jsonc", "knip-json")])).toMatchObject({
      defaultResolution: "adopt",
      resolutions: ["adopt", "replace"],
    });
    // package.json#knip cannot be moved aside, so Backup & replace is not offered.
    expect(detect("dead-code", [cfg("package.json#knip", "knip-json")])).toMatchObject({
      defaultResolution: "adopt",
      resolutions: ["adopt"],
      replaceablePaths: [],
    });
  });

  it("each Component claims only its own kinds", () => {
    const all = MERGE_CASES.map((c) => c.config);
    for (const c of MERGE_CASES) {
      expect(detect(c.id, all)?.paths).toEqual([c.config.path]);
    }
    expect(detect("lint-rules", all)).toBeUndefined();
  });
});

describe("static Component major-version guards", () => {
  const guarded: readonly { readonly id: ComponentId; readonly config: DetectedToolConfig; readonly pkg: string; readonly old: number }[] = [
    { id: "strict-types", config: cfg("tsconfig.json", "tsconfig"), pkg: "typescript", old: 4 },
    { id: "import-boundaries", config: cfg(".dependency-cruiser.cjs", "dependency-cruiser"), pkg: "dependency-cruiser", old: 15 },
    { id: "dead-code", config: cfg("knip.config.ts", "knip"), pkg: "knip", old: 4 },
    { id: "test-harness", config: cfg("vitest.config.ts", "vitest"), pkg: "vitest", old: 2 },
  ];

  it.each(guarded)("$id falls back to adopt on an older $pkg major unless the upgrade is explicit", (g) => {
    const facts = makeFacts([g.config], {
      toolMajors: { [g.pkg]: g.old },
      packageJson: { name: "static-brownfield", dependencies: {}, devDependencies: { [g.pkg]: `^${g.old}.0.0` }, scripts: {} },
    });
    const def = component(g.id);
    const detection = def.detectBrownfield?.({ facts, templatesDir });
    expect(detection?.majorMismatch).toMatchObject({ packageName: g.pkg, installedMajor: g.old });

    const fellBack = resolveBrownfield({ def, facts, templatesDir, prevRecord: undefined, choice: { resolution: "merge" } });
    expect(fellBack).toMatchObject({ record: { resolution: "adopt" }, fellBackFromMajorMismatch: true });

    const upgraded = plan(g.id, facts, { [g.config.path]: "x\n" }, { resolution: "merge", upgradeMajor: true });
    const install = opsOf(upgraded.operations, "install-packages")[0];
    expect(install?.devPackages.find((p) => p.name === g.pkg)).toMatchObject({ forceInstall: true });
    expect(upgraded.nextManifest.components[g.id]?.brownfield).toMatchObject({ resolution: "merge", upgradeMajor: true });
  });

  it("does not flag a current or newer major", () => {
    const facts = makeFacts([cfg("tsconfig.json", "tsconfig")], { toolMajors: { typescript: 5 } });
    expect(component("strict-types").detectBrownfield?.({ facts, templatesDir })?.majorMismatch).toBeUndefined();
  });
});

describe("static Component brownfield planning", () => {
  it.each(MERGE_CASES)("$id Adopt as-is writes nothing, installs nothing, patches no scripts, and records adoption", (c) => {
    const result = plan(c.id, makeFacts([c.config]), { [c.config.path]: "existing\n" }, { resolution: "adopt" });
    expect(opsOf(result.operations, "create")).toEqual([]);
    expect(opsOf(result.operations, "patch-json")).toEqual([]);
    expect(opsOf(result.operations, "install-packages")).toEqual([]);
    expect(opsOf(result.operations, "queue-agent")).toEqual([]);
    expect(opsOf(result.operations, "adopt").map((op) => op.path)).toEqual([c.config.path]);
    expect(result.nextManifest.components[c.id]?.brownfield).toEqual({
      resolution: "adopt",
      tool: c.config.kind,
      paths: [c.config.path],
    });
  });

  it.each(MERGE_CASES)("$id Merge/wire preset writes managed presets only and queues a merge task on the existing config", (c) => {
    const result = plan(c.id, makeFacts([c.config]), { [c.config.path]: "existing\n" });
    const created = opsOf(result.operations, "create");
    for (const preset of c.presets) {
      expect(created.find((op) => op.path === preset)?.ownership).toBe("managed");
    }
    // The existing config is never written, moved, or replaced, and no second config is scaffolded beside it.
    expect(created.some((op) => op.path === c.mergeTarget || op.path === c.scaffold)).toBe(false);
    expect(opsOf(result.operations, "replace")).toEqual([]);
    const queued = opsOf(result.operations, "queue-agent");
    expect(queued).toHaveLength(1);
    expect(queued[0]?.task.status).toBe("pending");
    expect(queued[0]?.task.merge).toMatchObject({
      target: c.mergeTarget,
      references: c.references,
      ...(c.syntax !== undefined ? { syntax: c.syntax } : {}),
    });
    expect(queued[0]?.task.merge?.syntax).toBe(c.syntax);
    // The snippet itself passes the deterministic validator once pasted.
    const merge = queued[0]?.task.merge;
    if (merge === undefined) throw new Error("missing merge spec");
    expect(validateStaticConfigMerge(merge.snippet, merge).ok).toBe(true);
    expect(validateStaticConfigMerge("existing\n", merge).ok).toBe(false);
  });

  it.each(MERGE_CASES)("$id Backup & replace moves the existing config to *.kanon.bak before scaffolding", (c) => {
    const result = plan(c.id, makeFacts([c.config]), { [c.config.path]: "existing\n" }, { resolution: "replace" });
    expect(opsOf(result.operations, "replace")).toEqual([
      expect.objectContaining({ path: c.config.path, backupPath: `${c.config.path}.kanon.bak` }),
    ]);
    expect(opsOf(result.operations, "create").some((op) => op.path === c.scaffold)).toBe(true);
    expect(opsOf(result.operations, "queue-agent")).toEqual([]);
    expect(result.nextManifest.components[c.id]?.brownfield?.backups).toEqual([`${c.config.path}.kanon.bak`]);
  });

  it("points the boundaries script at the merged dependency-cruiser config instead of a missing one", () => {
    const result = plan("import-boundaries", makeFacts([cfg(".dependency-cruiser.js", "dependency-cruiser")]), {
      ".dependency-cruiser.js": "module.exports = {};\n",
    });
    const patch = opsOf(result.operations, "patch-json")[0];
    expect(patch?.nextContent).toContain('"boundaries": "depcruise src --config .dependency-cruiser.js"');
  });

  it("adopting Jest never injects a vitest test script or Vitest packages", () => {
    const facts = makeFacts([cfg("jest.config.js", "jest")], {
      packageJson: { name: "jest-app", dependencies: {}, devDependencies: { jest: "^29.7.0" }, scripts: { test: "jest" } },
    });
    const result = plan("test-harness", facts, { "jest.config.js": "module.exports = {};\n" });
    expect(result.nextManifest.components["test-harness"]?.brownfield?.resolution).toBe("adopt");
    expect(opsOf(result.operations, "create")).toEqual([]);
    expect(opsOf(result.operations, "patch-json")).toEqual([]);
    expect(opsOf(result.operations, "install-packages")).toEqual([]);
  });

  it("Backup & replace from Jest moves jest.config.* aside and scaffolds Vitest", () => {
    const result = plan(
      "test-harness",
      makeFacts([cfg("jest.config.ts", "jest")]),
      { "jest.config.ts": "export default {};\n" },
      { resolution: "replace" },
    );
    expect(opsOf(result.operations, "replace").map((op) => op.backupPath)).toEqual(["jest.config.ts.kanon.bak"]);
    expect(opsOf(result.operations, "create").map((op) => op.path)).toContain("vitest.config.ts");
  });

  it("check-gate detects package.json#scripts.check: offers merge/adopt only, leaves package.json untouched on merge, and scaffolds check.sh", () => {
    const pkgCheck = cfg("package.json#scripts.check", "check-script");
    const pkgContent = '{\n  "name": "app",\n  "scripts": {\n    "check": "bun run test && bun run build"\n  }\n}\n';
    const facts = makeFacts([pkgCheck], {
      packageJson: { name: "app", dependencies: {}, devDependencies: {}, scripts: { check: "bun run test && bun run build" } },
    });

    const detection = component("check-gate").detectBrownfield?.({ facts, templatesDir });
    expect(detection).toMatchObject({
      tool: "check-script",
      paths: ["package.json#scripts.check"],
      replaceablePaths: [],
      compatible: true,
      resolutions: ["merge", "adopt"],
      defaultResolution: "merge",
    });

    const merged = plan("check-gate", facts, { "package.json": pkgContent });
    expect(opsOf(merged.operations, "create").map((op) => op.path)).toEqual([".kanon/run-gate.sh", "check.sh"]);
    expect(opsOf(merged.operations, "patch-json")).toEqual([]);
    const queued = opsOf(merged.operations, "queue-agent");
    expect(queued).toHaveLength(1);
    const merge = queued[0]?.task.merge;
    expect(merge).toMatchObject({
      target: "package.json",
      references: ["./check.sh"],
      syntax: "package-script",
      extraTargets: [{ target: "check.sh", references: ["./.kanon/run-gate.sh"], syntax: "shell" }],
    });
    expect(queued[0]?.task.expectedPaths).toEqual(["package.json", "check.sh"]);
    if (merge === undefined) throw new Error("missing merge spec");
    expect(validateStaticConfigMerge(merge.snippet, merge).ok).toBe(true);
    expect(validateStaticConfigMerge(pkgContent, merge).ok).toBe(false);

    const adopted = plan("check-gate", facts, { "package.json": pkgContent }, { resolution: "adopt" });
    expect(opsOf(adopted.operations, "create")).toEqual([]);
    expect(opsOf(adopted.operations, "patch-json")).toEqual([]);
    expect(opsOf(adopted.operations, "queue-agent")).toEqual([]);
  });

  it("check-gate queues a combined merge task when both check.sh and non-check.sh scripts.check exist", () => {
    const facts = makeFacts([cfg("check.sh", "check-script"), cfg("package.json#scripts.check", "check-script")], {
      packageJson: { name: "app", dependencies: {}, devDependencies: {}, scripts: { check: "pnpm build" } },
    });
    const merged = plan("check-gate", facts, { "check.sh": "#!/bin/sh\npnpm test\n" });
    expect(opsOf(merged.operations, "create").map((op) => op.path)).toEqual([".kanon/run-gate.sh"]);
    expect(opsOf(merged.operations, "patch-json")).toEqual([]);
    const merge = opsOf(merged.operations, "queue-agent")[0]?.task.merge;
    expect(merge).toMatchObject({
      target: "check.sh",
      references: ["./.kanon/run-gate.sh"],
      syntax: "shell",
      extraTargets: [{ target: "package.json", references: ["./check.sh"], syntax: "package-script" }],
    });
    if (merge === undefined) throw new Error("missing merge spec");
    expect(validateStaticConfigMerge(merge.snippet, merge).ok).toBe(true);
  });
});

describe("static-config merge validator syntaxes", () => {
  const gate: StaticConfigMergeSpec = { target: "check.sh", references: ["./.kanon/run-gate.sh"], snippet: "", syntax: "shell" };
  const sg: StaticConfigMergeSpec = { target: "sgconfig.yml", references: [".kanon/codemods"], snippet: "", syntax: "yaml" };

  it("shell: accepts the runner as a command word and rejects comments or near-misses", () => {
    expect(validateStaticConfigMerge("#!/bin/sh\nset -eu\n./.kanon/run-gate.sh\npnpm test\n", gate).ok).toBe(true);
    expect(validateStaticConfigMerge("sh .kanon/run-gate.sh && echo ok\n", gate).ok).toBe(true);
    expect(validateStaticConfigMerge('"$(dirname "$0")/.kanon/run-gate.sh"\n', gate).ok).toBe(true);
    expect(validateStaticConfigMerge('if true; then "./.kanon/run-gate.sh"; fi\n', gate).ok).toBe(true);
    expect(validateStaticConfigMerge("# ./.kanon/run-gate.sh\npnpm test\n", gate).ok).toBe(false);
    expect(validateStaticConfigMerge("pnpm test # TODO ./.kanon/run-gate.sh\n", gate).ok).toBe(false);
    expect(validateStaticConfigMerge("./.kanon/run-gate.sh.old\n", gate).ok).toBe(false);
    expect(validateStaticConfigMerge("./kanon/run-gate.sh\n", gate).errors).toEqual([
      'check.sh does not run the kanon preset "./.kanon/run-gate.sh"',
    ]);
  });

  it("yaml: accepts the rule dir as a scalar value in block or flow style and rejects comments", () => {
    expect(validateStaticConfigMerge("ruleDirs:\n  - rules\n  - .kanon/codemods\n", sg).ok).toBe(true);
    expect(validateStaticConfigMerge('ruleDirs: ["rules", "./.kanon/codemods/"]\n', sg).ok).toBe(true);
    expect(validateStaticConfigMerge("ruleDirs:\n  - rules\n  # - .kanon/codemods\n", sg).ok).toBe(false);
    expect(validateStaticConfigMerge("ruleDirs:\n  - .kanon/codemods-old\n", sg).errors).toEqual([
      'sgconfig.yml does not list the kanon preset ".kanon/codemods"',
    ]);
  });

  it("package-script: accepts scripts.check invoking ./check.sh and rejects other scripts, comments, or subfolders", () => {
    const pkgGate: StaticConfigMergeSpec = {
      target: "package.json",
      references: ["./check.sh"],
      snippet: "",
      syntax: "package-script",
    };
    expect(scriptInvokesCheckGate("./check.sh")).toBe(true);
    expect(scriptInvokesCheckGate("sh ./check.sh")).toBe(true);
    expect(scriptInvokesCheckGate("bash check.sh && pnpm build")).toBe(true);
    expect(scriptInvokesCheckGate("scripts/check.sh")).toBe(false);
    expect(scriptInvokesCheckGate(undefined)).toBe(false);

    expect(validateStaticConfigMerge('{"scripts":{"check":"./check.sh"}}\n', pkgGate).ok).toBe(true);
    expect(validateStaticConfigMerge('{"scripts":{"check":"sh ./check.sh && bun run build"}}\n', pkgGate).ok).toBe(true);
    expect(validateStaticConfigMerge('{\n  // "scripts": { "check": "./check.sh" }\n  "scripts": { "check": "bun test" }\n}\n', pkgGate).ok).toBe(false);
    expect(validateStaticConfigMerge('{"scripts":{"other":"./check.sh","check":"bun test"}}\n', pkgGate).ok).toBe(false);
    expect(validateStaticConfigMerge('{"scripts":{"check":"scripts/check.sh"}}\n', pkgGate).ok).toBe(false);
    expect(validateStaticConfigMerge("not json", pkgGate).ok).toBe(false);
    expect(validateStaticConfigMerge('{"scripts":{"check":"bun test && bun run build"}}\n', pkgGate).errors).toEqual([
      'package.json scripts.check does not run the kanon preset "./check.sh"',
    ]);
  });
});
