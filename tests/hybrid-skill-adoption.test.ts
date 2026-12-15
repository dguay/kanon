import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatStatus } from "../src/cli/render.js";
import { buildAgentPlan, completeAgentTask } from "../src/core/agent-bridge.js";
import { buildTaskPrompt } from "../src/core/agent-runner.js";
import { detectComponentBrownfield } from "../src/core/brownfield.js";
import { missingSections, validateAdoptionAudit } from "../src/core/hybrid-adoption.js";
import { inspectRepo } from "../src/core/inspector.js";
import { saveManifest } from "../src/core/manifest.js";
import { computePlan } from "../src/core/planner.js";
import { resolveTemplatesDir } from "../src/core/templates.js";
import type {
  BrownfieldChoice,
  ComponentId,
  MirrorConflictResolution,
  PlannedOp,
  SkillMirrorTarget,
  SkillsConfig,
} from "../src/core/types.js";
import { COMPONENT_REGISTRY, findComponent } from "../src/registry/index.js";

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

const templatesDir = resolveTemplatesDir();

function skillMd(name: string, body = "Run `pnpm dev` and open http://localhost:5173."): string {
  return `---\nname: ${name}\ndescription: Existing ${name} skill written by the team.\n---\n\n# ${name}\n\n${body}\n`;
}

function createRepo(files: Readonly<Record<string, string>>, links: Readonly<Record<string, string>> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "kanon-hybrid-adopt-"));
  tempDirs.push(dir);
  const all: Record<string, string> = {
    "package.json": `${JSON.stringify({ name: "hybrid-app", version: "1.0.0" }, null, 2)}\n`,
    "src/index.ts": "export const x = 1;\n",
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  for (const [rel, target] of Object.entries(links)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    symlinkSync(target, join(dir, rel), "dir");
  }
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["-c", "user.email=t@k.local", "-c", "user.name=T", "add", "-A"], { cwd: dir });
  execFileSync("git", ["-c", "user.email=t@k.local", "-c", "user.name=T", "commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

function skills(mirrors: readonly SkillMirrorTarget[] = []): SkillsConfig {
  return { mode: "personal-global", canonicalDir: ".agents/skills", mirrors, mirrorStrategy: "symlink" };
}

function detect(dir: string, id: ComponentId) {
  const def = findComponent(id);
  if (def === undefined) throw new Error(`missing ${id}`);
  return detectComponentBrownfield(def, inspectRepo(dir), templatesDir, undefined);
}

function plan(
  dir: string,
  selected: readonly ComponentId[],
  choices: ReadonlyMap<ComponentId, BrownfieldChoice> = new Map(),
  opts: { mirrors?: readonly SkillMirrorTarget[]; mirrorChoices?: ReadonlyMap<string, MirrorConflictResolution> } = {},
) {
  return computePlan({
    facts: inspectRepo(dir),
    manifest: undefined,
    selectedComponents: [...selected],
    optionsByComponent: new Map([["runtime-verification", { appName: "hybrid-app", surface: "web" }]]),
    brownfieldChoices: choices,
    ...(opts.mirrorChoices !== undefined ? { mirrorChoices: opts.mirrorChoices } : {}),
    skills: skills(opts.mirrors),
    registry: COMPONENT_REGISTRY,
    templatesDir,
  });
}

function opsOf<K extends PlannedOp["kind"]>(ops: readonly PlannedOp[], kind: K): Extract<PlannedOp, { kind: K }>[] {
  return ops.filter((op): op is Extract<PlannedOp, { kind: K }> => op.kind === kind);
}

const RUNTIME_SKILLS = {
  ".agents/skills/verify/SKILL.md": skillMd("verify"),
  ".agents/skills/verify-web/SKILL.md": skillMd("verify-web"),
  ".agents/skills/verify-formal-auth/SKILL.md": skillMd("verify-formal-auth"),
  ".agents/skills/formal-verify-sync/SKILL.md": skillMd("formal-verify-sync"),
  ".claude/skills/verify-api/SKILL.md": skillMd("verify-api"),
  ".cursor/skills/debug/SKILL.md": skillMd("debug"),
  ".agents/skills/debug-api/SKILL.md": skillMd("debug-api"),
  ".agents/skills/verify-old.kanon.bak/SKILL.md": skillMd("verify-old"),
  ".agents/skills/verifyish/SKILL.md": skillMd("verifyish"),
  ".agents/skills/notes/README.md": "not a skill\n",
};

describe("Hybrid skill & document discovery", () => {
  it("scans .agents/skills and every mirror folder with per-Component name patterns", () => {
    const dir = createRepo(RUNTIME_SKILLS, { ".codex/skills/verify-web": "../../.agents/skills/verify-web" });

    const runtime = detect(dir, "runtime-verification");
    expect(runtime?.skills).toEqual([
      { name: "verify", path: ".agents/skills/verify", mirrorOnly: false },
      { name: "verify-api", path: ".claude/skills/verify-api", mirrorOnly: true },
      { name: "verify-web", path: ".agents/skills/verify-web", mirrorOnly: false },
    ]);
    expect(runtime?.resolutions).toEqual(["adopt", "audit", "separate", "replace"]);
    expect(runtime?.defaultResolution).toBe("adopt");
    expect(runtime?.maintainSkill).toBe("maintain-verification-skill");

    expect(detect(dir, "formal-verification")?.skills?.map((s) => s.name)).toEqual([
      "formal-verify-sync",
      "verify-formal-auth",
    ]);
    expect(detect(dir, "debug-skill")?.skills).toEqual([
      { name: "debug", path: ".cursor/skills/debug", mirrorOnly: true },
      { name: "debug-api", path: ".agents/skills/debug-api", mirrorOnly: false },
    ]);
  });

  it("matches bare verify-formal and treats kanon-identical glossary and Bombadil stubs as absent", () => {
    const stubDir = createRepo({
      ".gemini/skills/verify-formal/SKILL.md": skillMd("verify-formal"),
      "GLOSSARY.md":
        "# Glossary\r\n\r\nCanonical domain terms for this repository. Keep this file free of implementation details.\r\n\r\n<!-- Add terms as decisions crystallise using the domain-modeling discipline. -->\r\n\r\n",
    });
    expect(detect(stubDir, "formal-verification")?.skills?.[0]).toEqual({
      name: "verify-formal",
      path: ".gemini/skills/verify-formal",
      mirrorOnly: true,
    });
    expect(detect(stubDir, "runtime-verification")).toBeUndefined();
    expect(detect(stubDir, "domain-model")).toBeUndefined();

    // A kanon pending-bootstrap skill stub left behind (e.g. after deleting .kanon.json) is not offered for adoption.
    const scaffolded = plan(stubDir, ["runtime-verification"]);
    const stub = opsOf(scaffolded.operations, "create").find((op) => op.path.endsWith("verify-hybrid-app/SKILL.md"));
    mkdirSync(join(stubDir, ".agents/skills/verify-hybrid-app"), { recursive: true });
    writeFileSync(join(stubDir, ".agents/skills/verify-hybrid-app/SKILL.md"), stub?.content ?? fail());
    expect(inspectRepo(stubDir).existingSkills.find((s) => s.name === "verify-hybrid-app")?.pendingStub).toBe(true);
    expect(detect(stubDir, "runtime-verification")).toBeUndefined();

    const realDir = createRepo({
      "GLOSSARY.md": "# Glossary\n\n## Invoice\n\nA bill sent to a customer.\n",
      "GLOSSARY-MAP.md": "# Glossary Map\n\n| Billing | `billing/GLOSSARY.md` |\n",
      "verification/bombadil/spec.ts": 'export * from "@antithesishq/bombadil/browser/defaults";\nexport const cartNeverNegative = 1;\n',
    });
    const domain = detect(realDir, "domain-model");
    expect(domain?.paths).toEqual(["GLOSSARY.md", "GLOSSARY-MAP.md"]);
    expect(domain?.resolutions).toEqual(["adopt", "audit", "replace"]);
    expect(detect(realDir, "ui-fuzzing-bombadil")?.paths).toEqual(["verification/bombadil/spec.ts"]);
  });
});

describe("Hybrid Adoption planning", () => {
  it("Adopt as-is binds every selected skill verbatim, scaffolds no stubs, and stamps completed at HEAD", () => {
    const dir = createRepo({
      ".agents/skills/verify-web/SKILL.md": skillMd("verify-web"),
      ".agents/skills/verify-api/SKILL.md": skillMd("verify-api"),
      ".agents/skills/verify-cli/SKILL.md": skillMd("verify-cli"),
    });
    const facts = inspectRepo(dir);
    const result = plan(
      dir,
      ["runtime-verification", "agents-md-minimal"],
      new Map([["runtime-verification", { resolution: "adopt", skills: ["verify-web", "verify-api"] }]]),
    );

    expect(opsOf(result.operations, "create").map((op) => op.path)).not.toContainEqual(
      expect.stringContaining(".agents/skills/"),
    );
    expect(opsOf(result.operations, "queue-agent")).toEqual([]);
    expect(opsOf(result.operations, "adopt").map((op) => op.path)).toEqual([
      ".agents/skills/verify-api",
      ".agents/skills/verify-web",
    ]);

    const rec = result.nextManifest.components["runtime-verification"];
    expect(rec?.brownfield?.skills).toEqual([
      { name: "verify-api", path: ".agents/skills/verify-api" },
      { name: "verify-web", path: ".agents/skills/verify-web" },
    ]);
    expect(rec?.skillNames).toEqual(["verify-api", "verify-web"]);
    expect(rec?.agentTask).toMatchObject({
      status: "completed",
      syncCommit: facts.gitHead,
      generatorSkill: "maintain-verification-skill",
      maintainSkill: "maintain-verification-skill",
      expectedPaths: [".agents/skills/verify-api/SKILL.md", ".agents/skills/verify-web/SKILL.md"],
      adoption: { resolution: "adopt", names: ["verify-api", "verify-web"] },
    });
    expect(Object.keys(rec?.files ?? {})).not.toContainEqual(expect.stringContaining("features/README.md"));

    const agents = opsOf(result.operations, "patch-marker").find((op) => op.path === "AGENTS.md");
    expect(agents?.nextContent).toContain(
      "**Runtime verification:** `.agents/skills/verify-api/SKILL.md`, `.agents/skills/verify-web/SKILL.md`",
    );
    expect(agents?.nextContent).not.toContain("verify-hybrid-app");
  });

  it("Audit & upgrade queues maintain-* against the existing paths with a Poteto section validator", () => {
    const dir = createRepo({ ".agents/skills/verify/SKILL.md": skillMd("verify") });
    const result = plan(dir, ["runtime-verification"], new Map([["runtime-verification", { resolution: "audit" }]]));

    const [queued] = opsOf(result.operations, "queue-agent");
    expect(queued?.skill).toBe("maintain-verification-skill");
    expect(queued?.task).toMatchObject({
      status: "pending",
      generatorSkill: "maintain-verification-skill",
      expectedPaths: [".agents/skills/verify/SKILL.md", ".agents/skills/verify/features/README.md"],
      adoption: {
        resolution: "audit",
        names: ["verify"],
        requiredSections: ["Launch", "Doctor", "Drive", "Evidence", "Cleanup"],
      },
    });
    expect(opsOf(result.operations, "create")).toEqual([]);
    expect(opsOf(result.operations, "adopt")[0]?.reason).toBe("audit");

    const adoption = queued?.task.adoption;
    if (adoption === undefined) throw new Error("adoption missing");
    const expected = queued?.task.expectedPaths ?? [];
    expect(validateAdoptionAudit(dir, expected, adoption).errors).toEqual([
      ".agents/skills/verify/SKILL.md is missing required section heading(s): Launch, Doctor, Drive, Evidence, Cleanup",
      "Expected file is missing: .agents/skills/verify/features/README.md",
    ]);
    writeFileSync(
      join(dir, ".agents/skills/verify/SKILL.md"),
      `${skillMd("verify")}\n## Launch\n\n## Doctor\n\n### Drive a feature\n\n## Evidence\n\n## Cleanup\n`,
    );
    mkdirSync(join(dir, ".agents/skills/verify/features"));
    writeFileSync(join(dir, ".agents/skills/verify/features/README.md"), "# Features\n");
    expect(validateAdoptionAudit(dir, expected, adoption)).toEqual({ ok: true, errors: [] });
    expect(missingSections("# Launch\nlaunch body\n## doctor checks\n", ["Launch", "Doctor", "Drive"])).toEqual(["Drive"]);
  });

  it("Create separate keeps existing skills untouched and creates kanon's new named skill alongside", () => {
    const dir = createRepo({ ".agents/skills/verify/SKILL.md": skillMd("verify") });
    const result = plan(
      dir,
      ["runtime-verification", "agents-md-minimal"],
      new Map([["runtime-verification", { resolution: "separate" }]]),
    );
    expect(opsOf(result.operations, "create").map((op) => op.path)).toContain(
      ".agents/skills/verify-hybrid-app/SKILL.md",
    );
    const writes = [...opsOf(result.operations, "create"), ...opsOf(result.operations, "replace")];
    expect(writes.filter((op) => op.path.startsWith(".agents/skills/verify/"))).toEqual([]);
    expect(opsOf(result.operations, "adopt")).toMatchObject([
      { path: ".agents/skills/verify", reason: "kept-alongside" },
    ]);
    expect(opsOf(result.operations, "queue-agent")[0]?.skill).toBe("create-verification-skill");
    const agents = opsOf(result.operations, "patch-marker").find((op) => op.path === "AGENTS.md");
    expect(agents?.nextContent).toContain(
      "`.agents/skills/verify-hybrid-app/SKILL.md`, `.agents/skills/verify/SKILL.md`",
    );
  });

  it("Backup & replace moves the selected skill directories to *.kanon.bak before scaffolding", () => {
    const dir = createRepo({
      ".agents/skills/verify-hybrid-app/SKILL.md": skillMd("verify-hybrid-app"),
      ".agents/skills/verify-hybrid-app.kanon.bak/SKILL.md": skillMd("old"),
    });
    const result = plan(dir, ["runtime-verification"], new Map([["runtime-verification", { resolution: "replace" }]]));
    expect(opsOf(result.operations, "replace")).toMatchObject([
      { path: ".agents/skills/verify-hybrid-app", backupPath: ".agents/skills/verify-hybrid-app.1.kanon.bak" },
    ]);
    expect(opsOf(result.operations, "create").map((op) => op.path)).toContain(
      ".agents/skills/verify-hybrid-app/SKILL.md",
    );
    expect(opsOf(result.operations, "queue-agent")[0]?.skill).toBe("create-verification-skill");
  });

  it("a mirror-only skill defaults to Promote to .agents/skills/ & link back, with Keep in place as fallback", () => {
    const dir = createRepo({ ".claude/skills/verify/SKILL.md": skillMd("verify") });
    const adopt = new Map<ComponentId, BrownfieldChoice>([["runtime-verification", { resolution: "adopt" }]]);

    const undecided = plan(dir, ["runtime-verification"], adopt);
    expect(opsOf(undecided.operations, "mirror-conflict")).toMatchObject([
      {
        path: ".claude/skills/verify",
        canonicalPath: ".agents/skills/verify",
        resolutions: ["promote", "adopt"],
        defaultResolution: "promote",
        adoptedSkill: true,
      },
    ]);

    const promoted = plan(dir, ["runtime-verification"], adopt, {
      mirrorChoices: new Map([[".claude/skills/verify", "promote"]]),
    });
    expect(opsOf(promoted.operations, "promote-skill")).toMatchObject([
      { path: ".claude/skills/verify", canonicalPath: ".agents/skills/verify" },
    ]);
    expect(opsOf(promoted.operations, "mirror-skills")).toMatchObject([
      { mirrors: [".claude/skills"], skillNames: ["verify"] },
    ]);
    expect(promoted.nextManifest.components["runtime-verification"]?.brownfield?.skills).toEqual([
      { name: "verify", path: ".agents/skills/verify", origin: ".claude/skills/verify" },
    ]);
    expect(promoted.nextManifest.mirrorConflicts).toEqual({ ".claude/skills/verify": { resolution: "promote" } });

    const kept = plan(dir, ["runtime-verification"], adopt, {
      mirrorChoices: new Map([[".claude/skills/verify", "adopt"]]),
    });
    expect(opsOf(kept.operations, "promote-skill")).toEqual([]);
    expect(kept.nextManifest.components["runtime-verification"]?.agentTask?.expectedPaths).toEqual([
      ".claude/skills/verify/SKILL.md",
    ]);

    // Configured mirror folders reuse the regular Mirror Conflict plan, restricted the same way.
    const configured = plan(dir, ["runtime-verification"], adopt, { mirrors: [".claude/skills"] });
    expect(opsOf(configured.operations, "mirror-conflict")).toMatchObject([
      { path: ".claude/skills/verify", resolutions: ["promote", "adopt"], adoptedSkill: true },
    ]);
  });

  it("adopts non-stub domain docs and Bombadil specs without stubs or a seeding pass", () => {
    const dir = createRepo({
      "GLOSSARY.md": "# Glossary\n\n## Invoice\n\nA bill sent to a customer.\n",
      "verification/bombadil/spec.ts": "export const cartNeverNegative = 1;\n",
    });
    const result = plan(dir, ["domain-model", "ui-fuzzing-bombadil", "agents-md-minimal"]);
    const created = opsOf(result.operations, "create").map((op) => op.path);
    expect(created).not.toContain("verification/bombadil/spec.ts");
    expect(created).not.toContain("docs/adr/TEMPLATE.md");
    expect(opsOf(result.operations, "adopt").map((op) => op.path)).toEqual([
      "GLOSSARY.md",
      "verification/bombadil/spec.ts",
    ]);
    const agents = opsOf(result.operations, "patch-marker").find((op) => op.path === "AGENTS.md");
    expect(agents?.nextContent).toContain("**Domain glossary:** `GLOSSARY.md`");
    expect(opsOf(result.operations, "queue-agent")).toEqual([]);
    expect(result.nextManifest.components["domain-model"]?.agentTask).toMatchObject({
      status: "completed",
      generatorSkill: "domain-modeling",
      expectedPaths: ["GLOSSARY.md"],
      adoption: { resolution: "adopt", names: ["GLOSSARY.md"] },
    });
    expect(result.nextManifest.components["ui-fuzzing-bombadil"]?.agentTask).toMatchObject({
      status: "completed",
      maintainSkill: "maintain-verification-skill",
      expectedPaths: ["verification/bombadil/spec.ts"],
    });
  });
});

describe("Hybrid Adoption reconfiguration", () => {
  it("keeps own bound skills detectable for an explicit change, hides other Components' skills, and restarts the task", () => {
    const dir = createRepo({
      ".agents/skills/verify-web/SKILL.md": skillMd("verify-web"),
      ".agents/skills/debug/SKILL.md": skillMd("debug"),
    });
    const first = plan(dir, ["runtime-verification", "debug-skill"]);
    const manifest = first.nextManifest;
    expect(manifest.components["runtime-verification"]?.agentTask?.status).toBe("completed");

    const facts = inspectRepo(dir);
    const runtimeDef = findComponent("runtime-verification");
    if (runtimeDef === undefined) throw new Error("missing runtime-verification");
    const runtimeRec = manifest.components["runtime-verification"];
    expect(
      detectComponentBrownfield(runtimeDef, facts, templatesDir, runtimeRec, manifest)?.skills?.map((s) => s.name),
    ).toEqual(["verify-web"]);
    // A skill another installed Component owns or binds is never offered to this one.
    const debugRec = manifest.components["debug-skill"];
    if (debugRec === undefined) throw new Error("missing debug-skill record");
    const othersOwn = {
      ...manifest,
      components: { "debug-skill": { ...debugRec, skillNames: ["debug", "verify-web"] } },
    };
    expect(detectComponentBrownfield(runtimeDef, facts, templatesDir, undefined, othersOwn)).toBeUndefined();

    // Plain re-plan: recorded decision, zero changes.
    const replan = computePlan({
      facts,
      manifest,
      selectedComponents: ["runtime-verification", "debug-skill"],
      optionsByComponent: new Map(),
      skills: skills(),
      registry: COMPONENT_REGISTRY,
      templatesDir,
    });
    expect(replan.counts).toMatchObject({ create: 0, adopt: 0, queueAgent: 0, replace: 0 });
    expect(replan.nextManifest.components["runtime-verification"]).toEqual(runtimeRec);

    // Explicit switch to Create separate drops the adopted task and queues create-* for the new skill.
    const switched = computePlan({
      facts,
      manifest,
      selectedComponents: ["runtime-verification"],
      optionsByComponent: new Map(),
      brownfieldChoices: new Map([["runtime-verification", { resolution: "separate" }]]),
      skills: skills(),
      registry: COMPONENT_REGISTRY,
      templatesDir,
    });
    const task = switched.nextManifest.components["runtime-verification"]?.agentTask;
    expect(task).toMatchObject({ status: "pending", generatorSkill: "create-verification-skill" });
    expect(task?.adoption).toBeUndefined();
  });
});

describe("Hybrid Adoption bridge", () => {
  it("refuses to complete an audit until every Poteto section exists, and keeps names verbatim in prompts and status", () => {
    const dir = createRepo({ ".agents/skills/verify/SKILL.md": skillMd("verify") });
    const result = plan(dir, ["runtime-verification"], new Map([["runtime-verification", { resolution: "audit" }]]));
    saveManifest(dir, result.nextManifest);

    mkdirSync(join(dir, ".agents/skills/verify/features"));
    writeFileSync(join(dir, ".agents/skills/verify/features/README.md"), "# Features\n");
    expect(() => completeAgentTask({ rootDir: dir, componentId: "runtime-verification" })).toThrow(
      /missing required section heading\(s\): Launch, Doctor, Drive, Evidence, Cleanup/,
    );

    const agentPlan = buildAgentPlan(dir, result.nextManifest);
    const [item] = agentPlan.pending;
    expect(item?.skillPath).toBe(".agents/skills/maintain-verification-skill/SKILL.md");
    expect(item?.adoption?.names).toEqual(["verify"]);
    if (item === undefined) throw new Error("no pending item");
    const prompt = buildTaskPrompt(dir, inspectRepo(dir), item);
    expect(prompt).toContain("Mode: audit & upgrade existing artifact(s) in place");
    expect(prompt).toContain("names preserved verbatim (never rename them): verify");
    expect(prompt).toContain("Launch, Doctor, Drive, Evidence, Cleanup");

    const status = formatStatus(result.nextManifest, COMPONENT_REGISTRY, agentPlan);
    expect(status).toContain("audited: verify (.agents/skills/verify)");

    writeFileSync(
      join(dir, ".agents/skills/verify/SKILL.md"),
      `${skillMd("verify")}\n## Launch\n## Doctor\n## Drive\n## Evidence\n## Cleanup\n`,
    );
    expect(completeAgentTask({ rootDir: dir, componentId: "runtime-verification" }).syncCommit).toMatch(/^[0-9a-f]{40}$/);
  });
});

function fail(): never {
  throw new Error("unexpected undefined");
}
