import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../../src/cli/index.js";
import type { SelectOption, WizardPrompts } from "../../src/cli/wizard.js";
import { buildAgentPlan } from "../../src/core/agent-bridge.js";
import { buildTaskPrompt, type AgentRunOutput, type AgentSpawnSpec } from "../../src/core/agent-runner.js";
import { inspectRepo } from "../../src/core/inspector.js";
import { loadManifest } from "../../src/core/manifest.js";
import type { ComponentId } from "../../src/core/types.js";
import { createScriptedPrompts } from "../helpers/scripted-prompts.js";

const tempDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

const ARGS = ["--skip-install", "--skip-check"];
const HYBRID: readonly ComponentId[] = [
  "domain-model",
  "runtime-verification",
  "debug-skill",
  "ui-fuzzing-bombadil",
  "formal-verification",
  "agents-md-minimal",
  "maintenance-skills",
];

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function commitAll(dir: string, message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
}

function skillMd(name: string): string {
  return `---\nname: ${name}\ndescription: Team-written ${name} skill.\n---\n\n# ${name}\n\nRun \`pnpm dev:${name}\` and wait for "ready".\n`;
}

function createRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "kanon-hybrid-e2e-"));
  tempDirs.push(dir);
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "test@kanon.local");
  git(dir, "config", "user.name", "Kanon Test");
  const all: Record<string, string> = {
    "package.json": `${JSON.stringify({ name: "hybrid-app", version: "1.0.0" }, null, 2)}\n`,
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "src/index.ts": "export const x = 1;\n",
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  commitAll(dir, "initial");
  return dir;
}

/** Content + mtime snapshot of every non-.git entry (symlinks by target), to prove a run performed zero mutations. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const abs = join(current, entry.name);
      const rel = relative(dir, abs);
      if (entry.isSymbolicLink()) {
        out.set(rel, `link:${readlinkSync(abs)}:${lstatSync(abs).mtimeMs}`);
      } else if (entry.isDirectory()) {
        out.set(rel, "dir");
        walk(abs);
      } else if (entry.isFile()) {
        out.set(rel, `${statSync(abs).mtimeMs}:${readFileSync(abs, "utf8")}`);
      }
    }
  };
  walk(dir);
  return out;
}

interface Answers {
  readonly pick?: readonly ComponentId[];
  readonly mirrors?: readonly string[];
  /** Brownfield resolution per Component (default: the offered default). */
  readonly brownfield?: Partial<Record<ComponentId, string>>;
  /** Answers to the skill multi-select per Component (default: the initial selection). */
  readonly skillPick?: Partial<Record<ComponentId, readonly string[]>>;
  /** Mirror placement answer per mirror path (default: the offered default). */
  readonly mirror?: Readonly<Record<string, string>>;
  readonly strategy?: "symlink" | "copy";
  readonly menu?: string;
  readonly text?: (message: string) => string | undefined;
}

interface PromptLog {
  readonly message: string;
  readonly initial: string | undefined;
  readonly options: readonly string[];
}

interface Recorder {
  readonly prompts: WizardPrompts;
  readonly selects: PromptLog[];
  readonly multiselects: string[];
  readonly texts: string[];
}

function recorder(answers: Answers = {}): Recorder {
  const selects: PromptLog[] = [];
  const multiselects: string[] = [];
  const texts: string[] = [];
  const base = createScriptedPrompts({
    multiselect: (msg, initial) => {
      if (msg.startsWith("Pick components")) return answers.pick ?? HYBRID;
      if (msg.startsWith("Skills install to")) return answers.mirrors ?? [];
      const skillPick = /^([a-z-]+): which existing skills/.exec(msg)?.[1];
      for (const [id, picked] of Object.entries(answers.skillPick ?? {})) {
        if (id === skillPick) return picked;
      }
      return initial ?? [];
    },
    select: (msg, initial) => {
      const bf = /^([a-z-]+): found existing /.exec(msg)?.[1];
      for (const [id, answer] of Object.entries(answers.brownfield ?? {})) {
        if (id === bf) return answer;
      }
      if (msg === "What do you want to do?" && answers.menu !== undefined) return answers.menu;
      if (msg.startsWith("How should those folders stay in sync") && answers.strategy !== undefined) return answers.strategy;
      for (const [path, answer] of Object.entries(answers.mirror ?? {})) {
        if (msg.includes(`(${path})`)) return answer;
      }
      return initial ?? "";
    },
    text: (msg, initial) => answers.text?.(msg) ?? initial ?? "",
  });
  return {
    selects,
    multiselects,
    texts,
    prompts: {
      ...base,
      select: <T extends string>(opts: {
        readonly message: string;
        readonly initialValue?: T;
        readonly options: readonly SelectOption<T>[];
      }) => {
        selects.push({ message: opts.message, initial: opts.initialValue, options: opts.options.map((o) => o.label) });
        return base.select(opts);
      },
      multiselect: (opts) => {
        multiselects.push(opts.message);
        return base.multiselect(opts);
      },
      text: (opts) => {
        texts.push(opts.message);
        return base.text(opts);
      },
    },
  };
}

function adoptionPrompts(run: Recorder): PromptLog[] {
  return run.selects.filter((s) => / found existing |exists only in a mirror folder/.test(s.message));
}

function noAgentAllowed(): (spec: AgentSpawnSpec) => Promise<AgentRunOutput> {
  return () => Promise.reject(new Error("no agent may run"));
}

async function captureStatus(dir: string): Promise<string> {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  await runCli(["status", "--cwd", dir]);
  vi.restoreAllMocks();
  return lines.join("\n");
}

const EXISTING = {
  ".agents/skills/verify-web/SKILL.md": skillMd("verify-web"),
  ".agents/skills/verify-api/SKILL.md": skillMd("verify-api"),
  ".claude/skills/verify-formal/SKILL.md": skillMd("verify-formal"),
  ".agents/skills/debug/SKILL.md": skillMd("debug"),
  "GLOSSARY.md": "# Glossary\n\n## Invoice\n\nA bill sent to a customer for delivered work.\n",
  "verification/bombadil/spec.ts":
    'import { always } from "@antithesishq/bombadil/browser";\n\nexport const cartTotalNeverNegative = always(() => true);\n',
} as const;

describe("Hybrid skill & domain-model adoption end-to-end", () => {
  it("adopts every existing skill and doc as-is, promotes a mirror-only skill, re-runs with zero mutations, and flags drift via maintain-*", async () => {
    const repo = createRepo(EXISTING);
    const head = git(repo, "rev-parse", "HEAD");

    const run1 = recorder();
    expect(await runCli(["--cwd", repo, "--no-agent", ...ARGS], { prompts: run1.prompts, spawnAgent: noAgentAllowed() })).toBe(0);

    // Every Hybrid Component offered Adopt as-is by default; runtime verification asked which skills to bind.
    const adoption = adoptionPrompts(run1);
    expect(adoption.filter((p) => / found existing /.test(p.message)).map((p) => [p.message.split(":")[0], p.initial])).toEqual([
      ["domain-model", "adopt"],
      ["runtime-verification", "adopt"],
      ["debug-skill", "adopt"],
      ["ui-fuzzing-bombadil", "adopt"],
      ["formal-verification", "adopt"],
    ]);
    const runtimePrompt = adoption.find((p) => p.message.startsWith("runtime-verification:"));
    expect(runtimePrompt?.options).toEqual([
      "Adopt as-is (Recommended)",
      "Audit & upgrade via /maintain-verification-skill",
      "Create separate",
      "Backup & replace",
    ]);
    expect(run1.multiselects).toContain(
      "runtime-verification: which existing skills should kanon bind? (names are kept verbatim)",
    );
    const mirrorPrompt = adoption.find((p) => p.message.includes("exists only in a mirror folder"));
    expect(mirrorPrompt?.initial).toBe("promote");
    expect(mirrorPrompt?.options).toEqual(["Promote to .agents/skills/ & link back (Recommended)", "Keep in place"]);

    // Existing work is untouched: no stubs, no renames, no Phase 2 queue.
    expect(readFileSync(join(repo, ".agents/skills/verify-web/SKILL.md"), "utf8")).toBe(EXISTING[".agents/skills/verify-web/SKILL.md"]);
    expect(readFileSync(join(repo, "GLOSSARY.md"), "utf8")).toBe(EXISTING["GLOSSARY.md"]);
    expect(readFileSync(join(repo, "verification/bombadil/spec.ts"), "utf8")).toBe(EXISTING["verification/bombadil/spec.ts"]);
    expect(existsSync(join(repo, ".agents/skills/verify-web/features/README.md"))).toBe(false);
    expect(existsSync(join(repo, ".agents/skills/verify-hybrid-app"))).toBe(false);
    expect(existsSync(join(repo, ".agents/skills/debug-hybrid-app"))).toBe(false);
    expect(existsSync(join(repo, ".agents/skills/verify-formal-core"))).toBe(false);
    expect(existsSync(join(repo, "docs/adr/TEMPLATE.md"))).toBe(false);

    // The mirror-only skill moved to the canonical folder and its mirror links back.
    expect(readFileSync(join(repo, ".agents/skills/verify-formal/SKILL.md"), "utf8")).toBe(EXISTING[".claude/skills/verify-formal/SKILL.md"]);
    expect(lstatSync(join(repo, ".claude/skills/verify-formal")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(repo, ".claude/skills/verify-formal"))).toBe("../../.agents/skills/verify-formal");

    const manifest = loadManifest(repo);
    const runtime = manifest?.components["runtime-verification"];
    expect(runtime?.brownfield).toEqual({
      resolution: "adopt",
      tool: "verify-skill",
      paths: [".agents/skills/verify-api", ".agents/skills/verify-web"],
      skills: [
        { name: "verify-api", path: ".agents/skills/verify-api" },
        { name: "verify-web", path: ".agents/skills/verify-web" },
      ],
    });
    expect(runtime?.agentTask).toMatchObject({ status: "completed", syncCommit: head, maintainSkill: "maintain-verification-skill" });
    expect(manifest?.components["formal-verification"]?.brownfield?.skills).toEqual([
      { name: "verify-formal", path: ".agents/skills/verify-formal", origin: ".claude/skills/verify-formal" },
    ]);
    expect(manifest?.components["debug-skill"]?.agentTask).toMatchObject({ status: "completed", syncCommit: head });
    expect(manifest?.components["domain-model"]?.agentTask).toMatchObject({ status: "completed", syncCommit: head });
    expect(manifest?.components["ui-fuzzing-bombadil"]?.agentTask).toMatchObject({ status: "completed", syncCommit: head });
    expect(manifest?.mirrorConflicts).toEqual({ ".claude/skills/verify-formal": { resolution: "promote" } });
    expect(buildAgentPlan(repo, manifest ?? fail()).pending).toEqual([]);

    const agentsMd = readFileSync(join(repo, "AGENTS.md"), "utf8");
    expect(agentsMd).toContain("**Domain glossary:** `GLOSSARY.md`");
    expect(agentsMd).toContain(
      "**Runtime verification:** `.agents/skills/verify-api/SKILL.md`, `.agents/skills/verify-web/SKILL.md`",
    );
    expect(agentsMd).toContain("**Debugging helpers:** `.agents/skills/debug/SKILL.md`");
    expect(agentsMd).toContain("**Formal verification:** `.agents/skills/verify-formal/SKILL.md`");

    const status = await captureStatus(repo);
    expect(status).toContain("adopted: verify-api (.agents/skills/verify-api), verify-web (.agents/skills/verify-web)");
    expect(status).toContain("adopted: verify-formal (.agents/skills/verify-formal)");
    expect(status).toContain(`in sync (${head.slice(0, 7)})`);

    // Re-run: zero mutations and zero adoption prompts.
    commitAll(repo, "kanon adopt");
    const before = snapshot(repo);
    const run2 = recorder();
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: run2.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(adoptionPrompts(run2)).toEqual([]);
    expect(run2.multiselects).toEqual([]);
    expect(snapshot(repo)).toEqual(before);

    // Later source drift surfaces through syncCommit staleness and the maintain-* skill, names verbatim.
    writeFileSync(join(repo, "src/index.ts"), "export const x = 2;\n");
    commitAll(repo, "change source");
    const stale = buildAgentPlan(repo, loadManifest(repo) ?? fail()).stale;
    const runtimeStale = stale.find((item) => item.componentId === "runtime-verification");
    expect(runtimeStale).toMatchObject({
      skill: "maintain-verification-skill",
      commitsBehind: 1,
      expectedPaths: [".agents/skills/verify-api/SKILL.md", ".agents/skills/verify-web/SKILL.md"],
    });
    const prompt = buildTaskPrompt(repo, inspectRepo(repo), runtimeStale ?? fail());
    expect(prompt).toContain("maintenance sync (1 commits behind");
    expect(prompt).toContain("names preserved verbatim (never rename them): verify-api, verify-web");
    expect(prompt).toContain("## Methodology (maintain-verification-skill)");
    expect(stale.map((item) => item.componentId).sort()).toEqual([
      "debug-skill",
      "domain-model",
      "formal-verification",
      "runtime-verification",
      "ui-fuzzing-bombadil",
    ]);
  });

  it("Audit & upgrade runs maintain-* against the existing skill, validates Poteto sections with a retry, and preserves instructions", async () => {
    const original = skillMd("verify");
    const repo = createRepo({ ".agents/skills/verify/SKILL.md": original });
    const skillPath = join(repo, ".agents/skills/verify/SKILL.md");
    const prompts: string[] = [];
    let featuresBeforeAgent: boolean | undefined;

    const spawnAgent = (spec: AgentSpawnSpec): Promise<AgentRunOutput> => {
      prompts.push(spec.prompt);
      if (prompts.length === 1) {
        featuresBeforeAgent = existsSync(join(repo, ".agents/skills/verify/features/README.md"));
        writeFileSync(skillPath, `${readFileSync(skillPath, "utf8")}\n## Launch\n\nRun \`pnpm dev:verify\`.\n`);
      } else {
        writeFileSync(
          skillPath,
          `${readFileSync(skillPath, "utf8")}\n## Doctor\n\ncurl localhost\n\n## Drive\n\nOpen the app.\n\n## Evidence\n\nScreenshot.\n\n## Cleanup\n\nKill the dev server by PID.\n`,
        );
        mkdirSync(join(repo, ".agents/skills/verify/features"), { recursive: true });
        writeFileSync(join(repo, ".agents/skills/verify/features/README.md"), "# Features\n\n- [Checkout](checkout.md): pay for a cart as a signed-in customer.\n");
      }
      return Promise.resolve({ exitCode: 0 });
    };

    const run = recorder({
      pick: ["runtime-verification", "maintenance-skills"],
      brownfield: { "runtime-verification": "audit" },
    });
    expect(await runCli(["--cwd", repo, "--agent", "claude", ...ARGS], { prompts: run.prompts, spawnAgent })).toBe(0);

    expect(featuresBeforeAgent).toBe(false);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("Mode: audit & upgrade existing artifact(s) in place");
    expect(prompts[0]).toContain("## Methodology (maintain-verification-skill)");
    expect(prompts[0]).toContain("names preserved verbatim (never rename them): verify");
    expect(prompts[1]).toContain("missing required section heading(s): Doctor, Drive, Evidence, Cleanup");

    const upgraded = readFileSync(skillPath, "utf8");
    expect(upgraded.startsWith(original)).toBe(true);
    const task = loadManifest(repo)?.components["runtime-verification"]?.agentTask;
    expect(task).toMatchObject({
      status: "completed",
      generatorSkill: "maintain-verification-skill",
      adoption: { resolution: "audit", names: ["verify"] },
      expectedPaths: [".agents/skills/verify/SKILL.md", ".agents/skills/verify/features/README.md"],
    });

    commitAll(repo, "kanon audit");
    const before = snapshot(repo);
    const run2 = recorder();
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: run2.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(adoptionPrompts(run2)).toEqual([]);
    expect(snapshot(repo)).toEqual(before);
  });

  it("multi-select can add a new skill alongside the adopted ones (Create separate), renaming around collisions", async () => {
    const repo = createRepo({
      ".agents/skills/verify-web/SKILL.md": skillMd("verify-web"),
      ".agents/skills/verify-hybrid-app/SKILL.md": skillMd("verify-hybrid-app"),
    });
    const run = recorder({
      pick: ["runtime-verification", "agents-md-minimal", "maintenance-skills"],
      skillPick: { "runtime-verification": ["verify-web", "+new"] },
      text: (msg) => (msg.includes("already exists and stays in place") ? "mobile" : undefined),
    });
    expect(await runCli(["--cwd", repo, "--no-agent", ...ARGS], { prompts: run.prompts, spawnAgent: noAgentAllowed() })).toBe(0);

    expect(run.texts.some((m) => m.startsWith("verify-hybrid-app already exists and stays in place"))).toBe(true);
    expect(readFileSync(join(repo, ".agents/skills/verify-web/SKILL.md"), "utf8")).toBe(skillMd("verify-web"));
    expect(readFileSync(join(repo, ".agents/skills/verify-hybrid-app/SKILL.md"), "utf8")).toBe(skillMd("verify-hybrid-app"));
    expect(readFileSync(join(repo, ".agents/skills/verify-mobile/SKILL.md"), "utf8")).toContain("(Pending Bootstrap)");

    const rec = loadManifest(repo)?.components["runtime-verification"];
    expect(rec?.brownfield).toMatchObject({
      resolution: "separate",
      skills: [{ name: "verify-web", path: ".agents/skills/verify-web" }],
    });
    expect(rec?.agentTask).toMatchObject({ status: "pending", generatorSkill: "create-verification-skill" });
    expect(readFileSync(join(repo, "AGENTS.md"), "utf8")).toContain(
      "**Runtime verification:** `.agents/skills/verify-mobile/SKILL.md`, `.agents/skills/verify-web/SKILL.md`",
    );
  });

  it("Backup & replace moves the existing skill to *.kanon.bak; Keep in place leaves a mirror-only skill where it is", async () => {
    const replaced = createRepo({ ".agents/skills/verify/SKILL.md": skillMd("verify") });
    const run = recorder({
      pick: ["runtime-verification", "maintenance-skills"],
      brownfield: { "runtime-verification": "replace" },
    });
    expect(await runCli(["--cwd", replaced, "--no-agent", ...ARGS], { prompts: run.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(readFileSync(join(replaced, ".agents/skills/verify.kanon.bak/SKILL.md"), "utf8")).toBe(skillMd("verify"));
    expect(existsSync(join(replaced, ".agents/skills/verify"))).toBe(false);
    expect(existsSync(join(replaced, ".agents/skills/verify-hybrid-app/SKILL.md"))).toBe(true);
    expect(loadManifest(replaced)?.components["runtime-verification"]?.brownfield?.backups).toEqual([
      ".agents/skills/verify.kanon.bak",
    ]);

    const kept = createRepo({ ".claude/skills/verify/SKILL.md": skillMd("verify") });
    const keepRun = recorder({
      pick: ["runtime-verification", "agents-md-minimal", "maintenance-skills"],
      mirrors: [".claude/skills"],
      mirror: { ".claude/skills/verify": "adopt" },
    });
    expect(await runCli(["--cwd", kept, "--no-agent", ...ARGS], { prompts: keepRun.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(lstatSync(join(kept, ".claude/skills/verify")).isDirectory()).toBe(true);
    expect(existsSync(join(kept, ".agents/skills/verify"))).toBe(false);
    expect(lstatSync(join(kept, ".claude/skills/correct")).isSymbolicLink()).toBe(true);
    expect(loadManifest(kept)?.components["runtime-verification"]?.brownfield?.skills).toEqual([
      { name: "verify", path: ".claude/skills/verify", origin: ".claude/skills/verify" },
    ]);
    expect(readFileSync(join(kept, "AGENTS.md"), "utf8")).toContain("**Runtime verification:** `.claude/skills/verify/SKILL.md`");

    commitAll(kept, "kanon keep");
    const before = snapshot(kept);
    const run2 = recorder();
    expect(await runCli(["--cwd", kept, ...ARGS], { prompts: run2.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(adoptionPrompts(run2)).toEqual([]);
    expect(snapshot(kept)).toEqual(before);
  });
  it("copy strategy: a promoted mirror-only skill's copy stays owned, so later applies neither block nor touch it", async () => {
    const repo = createRepo({ ".claude/skills/verify-formal/SKILL.md": skillMd("verify-formal") });
    const answers: Answers = { pick: ["formal-verification"], mirrors: [".cursor/skills"], strategy: "copy" };

    expect(await runCli(["--cwd", repo, "--no-agent", ...ARGS], { prompts: recorder(answers).prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    const mirrorSkill = join(repo, ".claude/skills/verify-formal/SKILL.md");
    expect(lstatSync(join(repo, ".claude/skills/verify-formal")).isDirectory()).toBe(true);
    expect(readFileSync(mirrorSkill, "utf8")).toBe(skillMd("verify-formal"));
    commitAll(repo, "kanon adopt");

    // A later run that applies other changes re-syncs mirrors; the promoted copy must count as kanon-owned, not a conflict.
    const extend: Answers = { ...answers, pick: ["formal-verification", "debug-skill"], menu: "components" };
    const run2 = recorder(extend);
    const args2 = ["--cwd", repo, "--no-agent", ...ARGS];
    expect(await runCli(args2, { prompts: run2.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(run2.selects.filter((p) => p.message.includes("(.claude/skills/verify-formal)"))).toEqual([]);
    expect(readFileSync(mirrorSkill, "utf8")).toBe(skillMd("verify-formal"));
  });
});

function fail(): never {
  throw new Error("unexpected undefined");
}
