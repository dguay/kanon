import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { formatPlan } from "../src/cli/render.js";
import { loadManifest, saveManifest, serializeManifest } from "../src/core/manifest.js";
import { hashTree, inspectMirrorPath, syncSkillMirrors } from "../src/core/patchers/mirror.js";
import { computePlan, type PlanInput } from "../src/core/planner.js";
import {
  KANON_VERSION,
  hashContent,
  type ComponentDefinition,
  type FileHash,
  type KanonManifest,
  type MirrorConflictResolution,
  type MirrorPathState,
  type PlannedOp,
  type RepoFacts,
  type SkillsConfig,
} from "../src/core/types.js";

const KANON_SKILL = "---\nname: alpha\n---\nkanon alpha\n";
const HASH_A: FileHash = hashContent("tree-a");
const HASH_B: FileHash = hashContent("tree-b");

const facts: RepoFacts = {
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

function skills(strategy: "symlink" | "copy" = "symlink"): SkillsConfig {
  return { mode: "team-vendored", canonicalDir: ".agents/skills", mirrors: [".claude/skills"], mirrorStrategy: strategy };
}

const skillComponent: ComponentDefinition = {
  id: "maintenance-skills",
  layer: 4,
  mode: "cli",
  summary: "test skills",
  stacks: ["*"],
  templateVersion: 1,
  optionsSchema: z.object({}),
  defaultOptions: () => ({}),
  planArtifacts: () => ({
    files: [{ path: ".agents/skills/alpha/SKILL.md", ownership: "managed", content: KANON_SKILL }],
    skillNames: ["alpha"],
  }),
};

interface Scenario {
  readonly paths?: Readonly<Record<string, MirrorPathState>>;
  readonly files?: Readonly<Record<string, string>>;
  readonly choices?: Readonly<Record<string, MirrorConflictResolution>>;
  readonly manifest?: KanonManifest;
  readonly strategy?: "symlink" | "copy";
}

function plan(scenario: Scenario): { readonly result: ReturnType<typeof computePlan>; readonly inspected: string[] } {
  const inspected: string[] = [];
  const input: PlanInput = {
    facts,
    manifest: scenario.manifest,
    selectedComponents: ["maintenance-skills"],
    optionsByComponent: new Map(),
    mirrorChoices: new Map(Object.entries(scenario.choices ?? {})),
    skills: skills(scenario.strategy),
    registry: [skillComponent],
    templatesDir: "/virtual/templates",
    readDiskFile: (p) => scenario.files?.[p],
    readMirrorPath: (p) => {
      inspected.push(p);
      return scenario.paths?.[p] ?? { kind: "missing" };
    },
  };
  return { result: computePlan(input), inspected };
}

function opsOf<K extends PlannedOp["kind"]>(ops: readonly PlannedOp[], kind: K): Extract<PlannedOp, { kind: K }>[] {
  return ops.filter((op): op is Extract<PlannedOp, { kind: K }> => op.kind === kind);
}

describe("skill mirror collision detection (pure planning)", () => {
  it("reports a real directory at a mirror target as an unresolved conflict, excluded from linking", () => {
    const { result, inspected } = plan({
      paths: {
        ".claude/skills/alpha": { kind: "directory", treeHash: HASH_A },
        ".claude/skills/unrelated": { kind: "directory", treeHash: HASH_B },
      },
    });

    const [conflict] = opsOf(result.operations, "mirror-conflict");
    expect(conflict).toMatchObject({
      path: ".claude/skills/alpha",
      canonicalPath: ".agents/skills/alpha",
      found: "directory",
      resolutions: ["promote", "adopt", "replace"],
      defaultResolution: "promote",
      componentId: "maintenance-skills",
    });
    expect(result.counts.mirrorConflict).toBe(1);
    expect(opsOf(result.operations, "mirror-skills")[0]?.excluded).toEqual([".claude/skills/alpha"]);
    expect(result.nextManifest.mirrorConflicts).toBeUndefined();
    // Only kanon-managed targets (plus the mirror root and canonical path) are ever inspected.
    expect(inspected.some((p) => p.includes("unrelated"))).toBe(false);

    const rendered = formatPlan(result);
    expect(rendered).toContain("1 mirror conflict");
    expect(rendered).toMatch(/CONFLICT.*\.claude\/skills\/alpha/);
    expect(rendered).not.toContain(".claude/skills/alpha -> .agents/skills/alpha");
  });

  it("treats foreign symlinks and files as conflicts, but not links to the canonical skill or kanon copies", () => {
    const foreign = plan({
      paths: { ".claude/skills/alpha": { kind: "symlink", target: "../../elsewhere/alpha", resolvedPath: "elsewhere/alpha" } },
    }).result;
    expect(opsOf(foreign.operations, "mirror-conflict")[0]).toMatchObject({
      found: "symlink",
      linkTarget: "../../elsewhere/alpha",
      resolutions: ["adopt", "replace"],
      defaultResolution: "replace",
    });

    const file = plan({ paths: { ".claude/skills/alpha": { kind: "file" } } }).result;
    expect(opsOf(file.operations, "mirror-conflict")[0]?.resolutions).toEqual(["adopt", "replace"]);

    const linked = plan({
      paths: {
        ".claude/skills/alpha": { kind: "symlink", target: "../../.agents/skills/alpha", resolvedPath: ".agents/skills/alpha" },
      },
    }).result;
    expect(linked.counts.mirrorConflict).toBe(0);

    const copied = plan({
      strategy: "copy",
      paths: {
        ".claude/skills/alpha": { kind: "directory", treeHash: HASH_A },
        ".agents/skills/alpha": { kind: "directory", treeHash: HASH_A },
      },
    }).result;
    expect(copied.counts.mirrorConflict).toBe(0);
    expect(opsOf(copied.operations, "mirror-skills")[0]?.ownedCopies).toEqual([
      { path: ".claude/skills/alpha", treeHash: HASH_A },
    ]);

    const editedCopy = plan({
      strategy: "copy",
      paths: {
        ".claude/skills/alpha": { kind: "directory", treeHash: HASH_B },
        ".agents/skills/alpha": { kind: "directory", treeHash: HASH_A },
      },
    }).result;
    // The canonical skill already exists, so promotion is not offered and Backup & replace is the default.
    expect(opsOf(editedCopy.operations, "mirror-conflict")[0]).toMatchObject({
      resolutions: ["adopt", "replace"],
      defaultResolution: "replace",
    });
  });

  it("skips a mirror folder that is itself a symlink to the canonical skills folder", () => {
    const { result } = plan({
      paths: {
        ".claude/skills": { kind: "symlink", target: "../.agents/skills", resolvedPath: ".agents/skills" },
        ".claude/skills/alpha": { kind: "directory", treeHash: HASH_A },
      },
    });
    expect(result.counts.mirrorConflict).toBe(0);
  });
});

describe("skill mirror conflict resolutions (pure planning)", () => {
  const userDir: Scenario["paths"] = { ".claude/skills/alpha": { kind: "directory", treeHash: HASH_A } };

  it("Promote to canonical runs before canonical writes and surfaces kanon's differing SKILL.md as a file conflict", () => {
    const { result } = plan({
      paths: userDir,
      files: { ".claude/skills/alpha/SKILL.md": "user alpha\n" },
      choices: { ".claude/skills/alpha": "promote" },
    });
    const kinds = result.operations.map((op) => op.kind);
    expect(kinds.indexOf("promote-skill")).toBeLessThan(kinds.indexOf("conflict"));
    expect(opsOf(result.operations, "promote-skill")[0]).toMatchObject({
      path: ".claude/skills/alpha",
      canonicalPath: ".agents/skills/alpha",
    });
    expect(opsOf(result.operations, "conflict")[0]?.path).toBe(".agents/skills/alpha/SKILL.md");
    expect(opsOf(result.operations, "create")).toHaveLength(0);
    expect(result.counts.promote).toBe(1);
    expect(result.counts.mirrorConflict).toBe(0);
    expect(result.nextManifest.mirrorConflicts).toEqual({ ".claude/skills/alpha": { resolution: "promote" } });
    expect(formatPlan(result)).toMatch(/PROMOTE.*\.claude\/skills\/alpha -> \.agents\/skills\/alpha/);

    const identical = plan({
      paths: userDir,
      files: { ".claude/skills/alpha/SKILL.md": KANON_SKILL },
      choices: { ".claude/skills/alpha": "promote" },
    }).result;
    expect(identical.counts.conflict).toBe(0);
    expect(identical.counts.create).toBe(0);
  });

  it("an unavailable resolution (promote onto an existing canonical skill) stays unresolved", () => {
    const { result } = plan({
      paths: { ...userDir, ".agents/skills/alpha": { kind: "directory", treeHash: HASH_B } },
      choices: { ".claude/skills/alpha": "promote" },
    });
    expect(result.counts.promote).toBe(0);
    expect(result.counts.mirrorConflict).toBe(1);
  });

  it("Keep mirror local is recorded and not re-reported on the next plan", () => {
    const first = plan({ paths: userDir, choices: { ".claude/skills/alpha": "adopt" } }).result;
    expect(opsOf(first.operations, "adopt")[0]).toMatchObject({
      path: ".claude/skills/alpha",
      tool: "skill-mirror",
      reason: "mirror-kept-local",
    });
    expect(opsOf(first.operations, "mirror-skills")[0]?.excluded).toEqual([".claude/skills/alpha"]);
    expect(first.nextManifest.mirrorConflicts).toEqual({ ".claude/skills/alpha": { resolution: "adopt" } });
    expect(formatPlan(first)).toMatch(/KEEP.*\.claude\/skills\/alpha/);

    const second = plan({ paths: userDir, manifest: first.nextManifest }).result;
    expect(second.counts.mirrorConflict).toBe(0);
    expect(second.counts.adopt).toBe(0);
    expect(second.operations).toContainEqual({
      kind: "noop",
      componentId: "maintenance-skills",
      path: ".claude/skills/alpha",
      reason: "adopted",
    });
    expect(second.nextManifest.mirrorConflicts).toEqual(first.nextManifest.mirrorConflicts);

    // Once the local directory is gone, kanon links the skill again and forgets the adoption.
    const removed = plan({ manifest: first.nextManifest }).result;
    expect(opsOf(removed.operations, "mirror-skills")[0]?.excluded).toEqual([]);
    expect(removed.nextManifest.mirrorConflicts).toBeUndefined();
  });

  it("Backup & replace picks a free <name>.kanon.bak and keeps the record once linked", () => {
    const { result } = plan({
      paths: { ...userDir, ".claude/skills/alpha.kanon.bak": { kind: "directory", treeHash: HASH_B } },
      choices: { ".claude/skills/alpha": "replace" },
    });
    expect(opsOf(result.operations, "replace")[0]).toMatchObject({
      path: ".claude/skills/alpha",
      backupPath: ".claude/skills/alpha.1.kanon.bak",
      tool: "skill-mirror",
    });
    expect(result.nextManifest.mirrorConflicts).toEqual({
      ".claude/skills/alpha": { resolution: "replace", backup: ".claude/skills/alpha.1.kanon.bak" },
    });
    expect(formatPlan(result)).toMatch(/REPLACE.*\.claude\/skills\/alpha -> \.claude\/skills\/alpha\.1\.kanon\.bak/);

    const linked = plan({
      manifest: result.nextManifest,
      paths: {
        ".claude/skills/alpha": { kind: "symlink", target: "../../.agents/skills/alpha", resolvedPath: ".agents/skills/alpha" },
      },
    }).result;
    expect(linked.nextManifest.mirrorConflicts).toEqual(result.nextManifest.mirrorConflicts);
  });
});

describe("manifest mirrorConflicts field", () => {
  it("round-trips and stays optional for older manifests", () => {
    const dir = mkdtempSync(join(tmpdir(), "kanon-mirror-manifest-"));
    try {
      const base: KanonManifest = {
        schemaVersion: 1,
        kanonVersion: KANON_VERSION,
        stack: { languages: ["typescript"], frameworks: ["node"], packageManager: "pnpm" },
        skills: skills(),
        components: {},
      };
      saveManifest(dir, base);
      expect(loadManifest(dir)).toEqual(base);
      expect(serializeManifest(base)).not.toContain("mirrorConflicts");

      const withRecords: KanonManifest = {
        ...base,
        mirrorConflicts: {
          ".claude/skills/b": { resolution: "replace", backup: ".claude/skills/b.kanon.bak" },
          ".claude/skills/a": { resolution: "adopt" },
        },
      };
      saveManifest(dir, withRecords);
      expect(loadManifest(dir)).toEqual(withRecords);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("syncSkillMirrors never deletes entries it does not own", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    }
  });

  function repo(): string {
    const dir = mkdtempSync(join(tmpdir(), "kanon-mirror-sync-"));
    dirs.push(dir);
    for (const name of ["alpha", "beta", "gamma"]) {
      mkdirSync(join(dir, ".agents/skills", name), { recursive: true });
      writeFileSync(join(dir, ".agents/skills", name, "SKILL.md"), `canonical ${name}\n`);
    }
    return dir;
  }

  it("blocks foreign directories and symlinks, links missing targets, and leaves unrelated skills alone", () => {
    const dir = repo();
    mkdirSync(join(dir, ".claude/skills/alpha"), { recursive: true });
    writeFileSync(join(dir, ".claude/skills/alpha/SKILL.md"), "user alpha\n");
    symlinkSync("../../somewhere-else", join(dir, ".claude/skills/beta"));
    mkdirSync(join(dir, ".claude/skills/unrelated"), { recursive: true });
    writeFileSync(join(dir, ".claude/skills/unrelated/SKILL.md"), "mine\n");

    const result = syncSkillMirrors(dir, {
      canonicalDir: ".agents/skills",
      mirrors: [".claude/skills"],
      skillNames: ["alpha", "beta", "gamma"],
      strategy: "symlink",
    });

    expect(result.blocked).toEqual([".claude/skills/alpha", ".claude/skills/beta"]);
    expect(result.synced).toEqual([".claude/skills/gamma"]);
    expect(readFileSync(join(dir, ".claude/skills/alpha/SKILL.md"), "utf8")).toBe("user alpha\n");
    expect(readlinkSync(join(dir, ".claude/skills/beta"))).toBe("../../somewhere-else");
    expect(readlinkSync(join(dir, ".claude/skills/gamma"))).toBe("../../.agents/skills/gamma");
    expect(readFileSync(join(dir, ".claude/skills/unrelated/SKILL.md"), "utf8")).toBe("mine\n");
  });

  it("refreshes only copies proven identical at plan time and skips copies already in sync", () => {
    const dir = repo();
    mkdirSync(join(dir, ".cursor/skills"), { recursive: true });
    for (const name of ["alpha", "beta"]) {
      mkdirSync(join(dir, ".cursor/skills", name));
      writeFileSync(join(dir, ".cursor/skills", name, "SKILL.md"), `old ${name}\n`);
    }
    const ownedHash = hashTree(join(dir, ".cursor/skills/alpha"));
    expect(inspectMirrorPath(dir, ".cursor/skills/alpha")).toEqual({ kind: "directory", treeHash: ownedHash });

    const result = syncSkillMirrors(dir, {
      canonicalDir: ".agents/skills",
      mirrors: [".cursor/skills"],
      skillNames: ["alpha", "beta"],
      strategy: "copy",
      ownedCopies: [
        { path: ".cursor/skills/alpha", treeHash: ownedHash },
        { path: ".cursor/skills/beta", treeHash: HASH_A },
      ],
    });
    expect(result.synced).toEqual([".cursor/skills/alpha"]);
    expect(result.blocked).toEqual([".cursor/skills/beta"]);
    expect(readFileSync(join(dir, ".cursor/skills/alpha/SKILL.md"), "utf8")).toBe("canonical alpha\n");
    expect(readFileSync(join(dir, ".cursor/skills/beta/SKILL.md"), "utf8")).toBe("old beta\n");

    const mtime = lstatSync(join(dir, ".cursor/skills/alpha/SKILL.md")).mtimeMs;
    const again = syncSkillMirrors(dir, {
      canonicalDir: ".agents/skills",
      mirrors: [".cursor/skills"],
      skillNames: ["alpha"],
      strategy: "copy",
      ownedCopies: [{ path: ".cursor/skills/alpha", treeHash: hashTree(join(dir, ".cursor/skills/alpha")) }],
    });
    expect(again.skipped).toEqual([".cursor/skills/alpha"]);
    expect(lstatSync(join(dir, ".cursor/skills/alpha/SKILL.md")).mtimeMs).toBe(mtime);
  });

  it("does nothing when the mirror folder aliases the canonical folder", () => {
    const dir = repo();
    mkdirSync(join(dir, ".claude"));
    symlinkSync("../.agents/skills", join(dir, ".claude/skills"));
    const result = syncSkillMirrors(dir, {
      canonicalDir: ".agents/skills",
      mirrors: [".claude/skills"],
      skillNames: ["alpha"],
      strategy: "symlink",
    });
    expect(result).toEqual({ synced: [], skipped: [], blocked: [] });
    expect(readFileSync(join(dir, ".agents/skills/alpha/SKILL.md"), "utf8")).toBe("canonical alpha\n");
    expect(inspectMirrorPath(dir, ".claude/skills")).toMatchObject({ kind: "symlink", resolvedPath: ".agents/skills" });
  });
});
