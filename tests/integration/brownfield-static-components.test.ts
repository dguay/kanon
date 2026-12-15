import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { WizardPrompts } from "../../src/cli/wizard.js";
import { runCli } from "../../src/cli/index.js";
import { buildAgentPlan, completeAgentTask } from "../../src/core/agent-bridge.js";
import { buildTaskPrompt, type AgentRunOutput, type AgentSpawnSpec } from "../../src/core/agent-runner.js";
import { inspectRepo } from "../../src/core/inspector.js";
import { loadManifest } from "../../src/core/manifest.js";
import type { BrownfieldResolution, ComponentId } from "../../src/core/types.js";
import { createScriptedPrompts } from "../helpers/scripted-prompts.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

const SIX: readonly ComponentId[] = [
  "strict-types",
  "codemods",
  "import-boundaries",
  "dead-code",
  "check-gate",
  "test-harness",
];
const ARGS = ["--skip-install", "--skip-check"];

function git(dir: string, ...args: string[]): void {
  execFileSync("git", args, { cwd: dir, stdio: "ignore" });
}

function createRepo(files: Readonly<Record<string, string>>, pkg: Record<string, unknown> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "kanon-static-brownfield-"));
  tempDirs.push(dir);
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "test@kanon.local");
  git(dir, "config", "user.name", "Kanon Test");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/index.ts"), "export const x = 1;\n");
  writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "static-app", version: "1.0.0", ...pkg }, null, 2)}\n`);
  for (const [rel, content] of Object.entries(files)) {
    writeFileSync(join(dir, rel), content);
  }
  commitAll(dir, "initial");
  return dir;
}

function commitAll(dir: string, message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
}

/** Content + mtime snapshot of every non-.git file, to prove a run performed zero mutations. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const abs = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        out.set(relative(dir, abs), `${statSync(abs).mtimeMs}:${readFileSync(abs, "utf8")}`);
      }
    }
  };
  walk(dir);
  return out;
}

interface Recorder {
  readonly prompts: WizardPrompts;
  readonly selects: string[];
  /** Initial value offered by each brownfield prompt, keyed by Component id. */
  readonly brownfieldDefaults: Map<string, string | undefined>;
  readonly notes: string[];
  readonly outros: string[];
}

/** Picks `pick` (the six static Components) and answers every brownfield prompt with `answer` (or its default). */
function recorder(answer?: BrownfieldResolution, pick: readonly ComponentId[] = SIX): Recorder {
  const brownfieldDefaults = new Map<string, string | undefined>();
  const base = createScriptedPrompts({
    multiselect: (msg, initial) => (msg.startsWith("Pick components") ? pick : (initial ?? [])),
    select: (msg, initial) => {
      const brownfield = /^([a-z-]+): found existing /.exec(msg);
      if (brownfield?.[1] !== undefined) {
        brownfieldDefaults.set(brownfield[1], initial);
        return answer ?? initial ?? "";
      }
      return initial ?? "";
    },
  });
  const selects: string[] = [];
  const notes: string[] = [];
  const outros: string[] = [];
  return {
    selects,
    brownfieldDefaults,
    notes,
    outros,
    prompts: {
      ...base,
      select: (opts) => {
        selects.push(opts.message);
        return base.select(opts);
      },
      note: (message, title) => {
        notes.push(`${title ?? ""}\n${message}`);
      },
      outro: (message) => {
        outros.push(message);
      },
    },
  };
}

function brownfieldPrompts(run: Recorder): string[] {
  return run.selects.filter((m) => / found existing /.test(m));
}

function noAgentAllowed(): (spec: AgentSpawnSpec) => Promise<AgentRunOutput> {
  return () => Promise.reject(new Error("no agent may run"));
}

function readPkg(dir: string): unknown {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
}

const EXISTING = {
  "tsconfig.json": '{\n  "compilerOptions": { "strict": true, "outDir": "dist" }\n}\n',
  ".dependency-cruiser.js": 'module.exports = {\n  forbidden: [{ name: "no-lodash", from: {}, to: { path: "lodash" } }],\n};\n',
  "knip.config.ts": 'export default {\n  entry: ["src/index.ts"],\n};\n',
  "check.sh": "#!/bin/sh\nset -eu\npnpm test\n",
  "vitest.config.ts": 'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({ test: { globals: true } });\n',
  "sgconfig.yml": "ruleDirs:\n  - rules\n",
} as const;

const WIRED: Record<keyof typeof EXISTING, string> = {
  "tsconfig.json":
    '{\n  "extends": ["./.kanon/tsconfig.base.json"],\n  "compilerOptions": { "strict": true, "outDir": "dist" }\n}\n',
  ".dependency-cruiser.js":
    'const { kanonBaseBoundaryRules } = require("./.kanon/boundaries.base.cjs");\n\nmodule.exports = {\n  forbidden: [...kanonBaseBoundaryRules, { name: "no-lodash", from: {}, to: { path: "lodash" } }],\n};\n',
  "knip.config.ts":
    'import kanonKnipBase from "./.kanon/knip.base.json" with { type: "json" };\n\nexport default {\n  ...kanonKnipBase,\n  entry: ["src/index.ts"],\n};\n',
  "check.sh": "#!/bin/sh\nset -eu\n./.kanon/run-gate.sh\npnpm test\n",
  "vitest.config.ts":
    'import { defineConfig, mergeConfig } from "vitest/config";\nimport { kanonVitestConfig } from "./.kanon/vitest.base.mjs";\n\nexport default mergeConfig(kanonVitestConfig, defineConfig({ test: { globals: true } }));\n',
  "sgconfig.yml": "ruleDirs:\n  - .kanon/codemods\n  - rules\n",
};

const MERGE_TARGETS: Readonly<Record<string, { readonly target: string; readonly reference: string }>> = {
  "strict-types": { target: "tsconfig.json", reference: "./.kanon/tsconfig.base.json" },
  codemods: { target: "sgconfig.yml", reference: ".kanon/codemods" },
  "import-boundaries": { target: ".dependency-cruiser.js", reference: "./.kanon/boundaries.base.cjs" },
  "dead-code": { target: "knip.config.ts", reference: "./.kanon/knip.base.json" },
  "check-gate": { target: "check.sh", reference: "./.kanon/run-gate.sh" },
  "test-harness": { target: "vitest.config.ts", reference: "./.kanon/vitest.base.mjs" },
};

describe("brownfield adoption & merge across the remaining static Components", () => {
  it("Merge/wire preset: keeps every existing config, queues six merge tasks, auto-completes hand wiring, then re-runs with zero mutations", async () => {
    const repo = createRepo(EXISTING, { scripts: { test: "vitest run --reporter=dot" } });

    // 1. Every compatible config defaults to Merge/wire preset; presets are written, configs stay byte-identical.
    const first = recorder();
    expect(await runCli(["--cwd", repo, ...ARGS, "--no-agent"], { prompts: first.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(Object.fromEntries(first.brownfieldDefaults)).toEqual(Object.fromEntries(SIX.map((id) => [id, "merge"])));
    for (const [path, content] of Object.entries(EXISTING)) {
      expect(readFileSync(join(repo, path), "utf8")).toBe(content);
    }
    for (const preset of [
      ".kanon/tsconfig.base.json",
      ".kanon/boundaries.base.cjs",
      ".kanon/knip.base.json",
      ".kanon/run-gate.sh",
      ".kanon/vitest.base.mjs",
      ".kanon/vitest.base.d.mts",
      ".kanon/codemods/no-shipped-console-log.yml",
    ]) {
      expect(existsSync(join(repo, preset))).toBe(true);
    }
    // No second config beside the merged ones, and no orphaned base presets for the scaffolded flavor.
    for (const absent of ["dependency-cruiser.cjs", "knip.json", ".kanon/sgconfig.base.yml", "codemods"]) {
      expect(existsSync(join(repo, absent))).toBe(false);
    }
    // Scripts point at the configs the repo really uses and never overwrite existing ones.
    expect(readPkg(repo)).toMatchObject({
      scripts: {
        test: "vitest run --reporter=dot",
        boundaries: "depcruise src --config .dependency-cruiser.js",
        typecheck: "tsc --noEmit",
        "dead-code": "knip",
        "codemod:check": "ast-grep scan",
        check: "./check.sh",
      },
    });

    const manifest = loadManifest(repo);
    for (const id of SIX) {
      const expected = MERGE_TARGETS[id];
      const task = manifest?.components[id]?.agentTask;
      expect(manifest?.components[id]?.brownfield?.resolution).toBe("merge");
      expect(task?.status).toBe("pending");
      expect(task?.merge?.target).toBe(expected?.target);
      expect(task?.merge?.references).toEqual([expected?.reference]);
    }
    expect(manifest?.components["check-gate"]?.agentTask?.merge?.syntax).toBe("shell");
    expect(manifest?.components.codemods?.agentTask?.merge?.syntax).toBe("yaml");
    const snippets = first.notes.find((n) => n.startsWith("Wire kanon presets into your existing config"));
    expect(snippets).toContain('"extends": ["./.kanon/tsconfig.base.json"]');
    expect(snippets).toContain("./.kanon/run-gate.sh");
    expect(snippets).toContain("  - .kanon/codemods");
    expect(snippets).toContain('import { kanonVitestConfig } from "./.kanon/vitest.base.mjs";');

    // Automated agents get syntax-aware wiring rules for the shell gate and the YAML sgconfig.
    const agentPlan = manifest !== undefined ? buildAgentPlan(repo, manifest) : undefined;
    const promptFor = (id: ComponentId): string => {
      const item = agentPlan?.pending.find((t) => t.componentId === id);
      if (item === undefined) throw new Error(`no pending task for ${id}`);
      return buildTaskPrompt(repo, inspectRepo(repo), item);
    };
    expect(promptFor("check-gate")).toContain("Invoke every required preset script as a command");
    expect(promptFor("check-gate")).toContain("```sh\n");
    expect(promptFor("codemods")).toContain("```yaml\n");
    expect(promptFor("strict-types")).toContain("Import or extend every required preset");

    // 2. Re-running before wiring: no brownfield re-prompts and zero mutations.
    commitAll(repo, "kanon merge");
    const pendingBefore = snapshot(repo);
    const pending = recorder();
    expect(await runCli(["--cwd", repo, ...ARGS, "--no-agent"], { prompts: pending.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(brownfieldPrompts(pending)).toEqual([]);
    expect(snapshot(repo)).toEqual(pendingBefore);

    // 3. The user wires every config by hand: the next run auto-completes all six tasks with no agent and no prompt.
    for (const [path, content] of Object.entries(WIRED)) {
      writeFileSync(join(repo, path), content);
    }
    commitAll(repo, "wire kanon presets");
    const wired = recorder();
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: wired.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(wired.selects).toEqual(["What do you want to do?"]);
    const completed = loadManifest(repo);
    for (const id of SIX) {
      expect(completed?.components[id]?.agentTask).toMatchObject({
        status: "completed",
        note: "Wiring detected in existing config by kanon",
      });
    }
    for (const [path, content] of Object.entries(WIRED)) {
      expect(readFileSync(join(repo, path), "utf8")).toBe(content);
    }

    // 4. Fully wired: zero mutations (including .kanon.json) and zero prompts beyond the returning-repo menu.
    commitAll(repo, "stamp");
    const before = snapshot(repo);
    const again = recorder();
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: again.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(again.selects).toEqual(["What do you want to do?"]);
    expect(snapshot(repo)).toEqual(before);
  });

  it("Adopt as-is: defaults Jest and JSON-only configs to adoption, writes no presets, packages, or scripts, and never re-prompts", async () => {
    const files = {
      "tsconfig.json": EXISTING["tsconfig.json"],
      ".dependency-cruiser.json": '{ "forbidden": [] }\n',
      "knip.json": '{ "entry": ["src/index.ts"] }\n',
      "check.sh": EXISTING["check.sh"],
      "jest.config.js": "module.exports = { testEnvironment: \"node\" };\n",
      "sgconfig.yml": EXISTING["sgconfig.yml"],
    };
    const pkg = { scripts: { test: "jest" }, devDependencies: { jest: "^29.7.0" } };
    const repo = createRepo(files, pkg);
    const pkgBefore = readFileSync(join(repo, "package.json"), "utf8");

    // Dry run surfaces ADOPT for every Component and writes nothing.
    const dry = recorder("adopt");
    expect(await runCli(["--cwd", repo, "--dry-run", ...ARGS, "--no-agent"], { prompts: dry.prompts })).toBe(0);
    for (const path of Object.keys(files)) {
      expect(dry.notes.join("\n")).toMatch(new RegExp(`ADOPT\\s+${path.replace(/\./g, "\\.")}`));
    }
    expect(existsSync(join(repo, ".kanon.json"))).toBe(false);

    const first = recorder("adopt");
    expect(await runCli(["--cwd", repo, ...ARGS, "--no-agent"], { prompts: first.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    // Incompatible tools/formats default to Adopt as-is; compatible configs default to Merge/wire preset.
    expect(Object.fromEntries(first.brownfieldDefaults)).toEqual({
      "strict-types": "merge",
      codemods: "merge",
      "import-boundaries": "adopt",
      "dead-code": "adopt",
      "check-gate": "merge",
      "test-harness": "adopt",
    });

    for (const [path, content] of Object.entries(files)) {
      expect(readFileSync(join(repo, path), "utf8")).toBe(content);
    }
    expect(readFileSync(join(repo, "package.json"), "utf8")).toBe(pkgBefore);
    expect(existsSync(join(repo, ".kanon"))).toBe(false);
    for (const absent of ["vitest.config.ts", "tests/helpers/temp-dir.ts", "pnpm-workspace.yaml", "codemods", "dependency-cruiser.cjs"]) {
      expect(existsSync(join(repo, absent))).toBe(false);
    }
    const manifest = loadManifest(repo);
    expect(manifest?.schemaVersion).toBe(1);
    expect(manifest?.components["test-harness"]?.brownfield).toEqual({
      resolution: "adopt",
      tool: "jest",
      paths: ["jest.config.js"],
    });
    for (const id of SIX) {
      expect(manifest?.components[id]?.brownfield?.resolution).toBe("adopt");
      expect(manifest?.components[id]?.agentTask).toBeUndefined();
    }

    // Re-run: no brownfield re-prompts and zero mutations.
    commitAll(repo, "kanon adopt");
    const before = snapshot(repo);
    const second = recorder();
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: second.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(brownfieldPrompts(second)).toEqual([]);
    expect(snapshot(repo)).toEqual(before);
  });

  it("Backup & replace: moves existing or alternate configs to unignored *.kanon.bak files before scaffolding kanon's wrappers", async () => {
    const files: Readonly<Record<string, string>> = {
      "tsconfig.json": EXISTING["tsconfig.json"],
      ".dependency-cruiser.json": '{ "forbidden": [] }\n',
      "knip.config.ts": EXISTING["knip.config.ts"],
      "check.sh": EXISTING["check.sh"],
      "jest.config.ts": "export default { testEnvironment: \"node\" };\n",
      "sgconfig.yaml": EXISTING["sgconfig.yml"],
      ".gitignore": "node_modules\n",
    };
    const repo = createRepo(files);

    const first = recorder("replace");
    expect(await runCli(["--cwd", repo, ...ARGS, "--no-agent"], { prompts: first.prompts, spawnAgent: noAgentAllowed() })).toBe(0);

    const replaced = [".dependency-cruiser.json", "knip.config.ts", "jest.config.ts", "sgconfig.yaml"];
    const replacedInPlace = ["tsconfig.json", "check.sh"];
    for (const path of [...replaced, ...replacedInPlace]) {
      const backup = `${path}.kanon.bak`;
      expect(readFileSync(join(repo, backup), "utf8")).toBe(files[path]);
      // Backups stay visible to git so they are reviewed, never silently ignored.
      expect(spawnSync("git", ["check-ignore", "-q", backup], { cwd: repo }).status).toBe(1);
    }
    for (const path of replaced) {
      expect(existsSync(join(repo, path))).toBe(false);
    }
    expect(readFileSync(join(repo, "tsconfig.json"), "utf8")).toContain('"extends": "./.kanon/tsconfig.base.json"');
    expect(readFileSync(join(repo, "check.sh"), "utf8")).toContain("./.kanon/run-gate.sh");
    for (const scaffold of ["dependency-cruiser.cjs", "knip.json", "vitest.config.ts", "sgconfig.yml", "codemods/no-await-in-loop.yml"]) {
      expect(existsSync(join(repo, scaffold))).toBe(true);
    }
    expect(first.outros.join("\n")).toMatch(/Backed up .*\.kanon\.bak.*not gitignored/);
    const manifest = loadManifest(repo);
    for (const id of SIX) {
      expect(manifest?.components[id]?.brownfield?.resolution).toBe("replace");
      expect(manifest?.components[id]?.brownfield?.backups?.length).toBe(1);
    }

    commitAll(repo, "kanon replace");
    const before = snapshot(repo);
    const second = recorder();
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: second.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(brownfieldPrompts(second)).toEqual([]);
    expect(snapshot(repo)).toEqual(before);
  });

  it("guards an older TypeScript major: Merge/wire falls back to Adopt as-is unless the upgrade is chosen", async () => {
    const repo = createRepo({ "tsconfig.json": EXISTING["tsconfig.json"] }, { devDependencies: { typescript: "~4.9.5" } });
    const run = recorder(undefined, ["strict-types"]);
    expect(await runCli(["--cwd", repo, ...ARGS, "--no-agent"], { prompts: run.prompts })).toBe(0);
    expect(run.notes.some((n) => n.startsWith("Major version mismatch") && n.includes("typescript v4"))).toBe(true);
    expect(run.selects.some((m) => m.startsWith("Upgrade typescript from v4 to v5"))).toBe(true);
    expect(loadManifest(repo)?.components["strict-types"]?.brownfield).toEqual({
      resolution: "adopt",
      tool: "tsconfig",
      paths: ["tsconfig.json"],
    });
    expect(existsSync(join(repo, ".kanon/tsconfig.base.json"))).toBe(false);
    expect(readFileSync(join(repo, "tsconfig.json"), "utf8")).toBe(EXISTING["tsconfig.json"]);
  });

  it("package.json#scripts.check Merge/wire: keeps scripts.check intact, warns in doctor, enforces both targets, and auto-completes once wired", async () => {
    const doctorSchema = z.object({
      checks: z.array(z.object({ name: z.string(), status: z.enum(["green", "yellow", "red"]), detail: z.string() })),
    });
    const runDoctorJson = async (repo: string) => {
      const chunks: string[] = [];
      const spy = vi.spyOn(console, "log").mockImplementation((value: unknown) => {
        chunks.push(String(value));
      });
      try {
        const code = await runCli(["doctor", "--json", "--cwd", repo]);
        return { code, report: doctorSchema.parse(JSON.parse(chunks.join("\n"))) };
      } finally {
        spy.mockRestore();
      }
    };

    const existingScript = "pnpm test && pnpm typecheck && pnpm build";
    const repo = createRepo({}, { scripts: { check: existingScript } });

    const first = recorder(undefined, ["check-gate"]);
    expect(await runCli(["--cwd", repo, ...ARGS, "--no-agent"], { prompts: first.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(first.brownfieldDefaults.get("check-gate")).toBe("merge");
    expect(existsSync(join(repo, ".kanon/run-gate.sh"))).toBe(true);
    expect(existsSync(join(repo, "check.sh"))).toBe(true);
    expect(readPkg(repo)).toMatchObject({ scripts: { check: existingScript } });

    const manifest = loadManifest(repo);
    expect(manifest?.components["check-gate"]?.agentTask?.merge).toMatchObject({
      target: "package.json",
      references: ["./check.sh"],
      syntax: "package-script",
      extraTargets: [{ target: "check.sh", references: ["./.kanon/run-gate.sh"], syntax: "shell" }],
    });

    // Doctor warns about the split-brain scripts.check without failing exit code.
    const doctorBefore = await runDoctorJson(repo);
    expect(doctorBefore.code).toBe(0);
    expect(doctorBefore.report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Canonical gate (./check.sh)", status: "green" }),
        expect.objectContaining({ name: "Package script (scripts.check)", status: "yellow" }),
      ]),
    );

    // Completion is refused while scripts.check is still unwired.
    expect(() => completeAgentTask({ rootDir: repo, componentId: "check-gate" })).toThrow(/scripts\.check does not run/);

    // Wiring package.json while dropping ./.kanon/run-gate.sh from check.sh is also refused (extraTargets guard).
    const pkgBefore = readFileSync(join(repo, "package.json"), "utf8");
    const checkShBefore = readFileSync(join(repo, "check.sh"), "utf8");
    writeFileSync(join(repo, "package.json"), pkgBefore.replace(existingScript, "./check.sh"));
    writeFileSync(join(repo, "check.sh"), "#!/bin/sh\npnpm build\n");
    expect(() => completeAgentTask({ rootDir: repo, componentId: "check-gate" })).toThrow(/check\.sh does not run/);

    // Restoring ./.kanon/run-gate.sh alongside pnpm build in check.sh makes doctor green and auto-completes on next run.
    writeFileSync(join(repo, "check.sh"), `${checkShBefore}\npnpm build\n`);
    commitAll(repo, "wire scripts.check and preserve build in check.sh");

    const doctorAfter = await runDoctorJson(repo);
    expect(doctorAfter.code).toBe(0);
    expect(doctorAfter.report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Canonical gate (./check.sh)", status: "green" }),
        expect.objectContaining({ name: "Package script (scripts.check)", status: "green" }),
      ]),
    );

    const wired = recorder(undefined, ["check-gate"]);
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: wired.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(loadManifest(repo)?.components["check-gate"]?.agentTask).toMatchObject({
      status: "completed",
      note: "Wiring detected in existing config by kanon",
    });

    // Re-running after completion performs zero mutations.
    const settled = snapshot(repo);
    const after = recorder(undefined, ["check-gate"]);
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: after.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(snapshot(repo)).toEqual(settled);
  });

  it("package.json#scripts.check Adopt as-is: writes nothing and keeps kanon doctor green", async () => {
    const doctorSchema = z.object({
      checks: z.array(z.object({ name: z.string(), status: z.enum(["green", "yellow", "red"]), detail: z.string() })),
    });
    const repo = createRepo({}, { scripts: { check: "bun run test && bun run build" } });

    const first = recorder("adopt", ["check-gate"]);
    expect(await runCli(["--cwd", repo, ...ARGS, "--no-agent"], { prompts: first.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(existsSync(join(repo, "check.sh"))).toBe(false);
    expect(existsSync(join(repo, ".kanon/run-gate.sh"))).toBe(false);
    expect(readPkg(repo)).toMatchObject({ scripts: { check: "bun run test && bun run build" } });

    const chunks: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((value: unknown) => {
      chunks.push(String(value));
    });
    let code = 1;
    try {
      code = await runCli(["doctor", "--json", "--cwd", repo]);
    } finally {
      spy.mockRestore();
    }
    expect(code).toBe(0);
    const report = doctorSchema.parse(JSON.parse(chunks.join("\n")));
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Canonical gate (package.json scripts.check)", status: "green" }),
      ]),
    );
  });

  it("both check.sh and non-check.sh scripts.check: requires wiring both before auto-completing", async () => {
    const repo = createRepo({ "check.sh": EXISTING["check.sh"] }, { scripts: { check: "pnpm build" } });

    const first = recorder(undefined, ["check-gate"]);
    expect(await runCli(["--cwd", repo, ...ARGS, "--no-agent"], { prompts: first.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(readFileSync(join(repo, "check.sh"), "utf8")).toBe(EXISTING["check.sh"]);
    expect(readPkg(repo)).toMatchObject({ scripts: { check: "pnpm build" } });

    // Wiring only check.sh leaves the task pending because scripts.check still does not invoke ./check.sh.
    writeFileSync(join(repo, "check.sh"), WIRED["check.sh"]);
    commitAll(repo, "wire check.sh only");
    expect(() => completeAgentTask({ rootDir: repo, componentId: "check-gate" })).toThrow(/scripts\.check does not run/);

    // Wiring package.json scripts.check completes the task automatically on the next kanon run.
    const pkgText = readFileSync(join(repo, "package.json"), "utf8");
    writeFileSync(join(repo, "package.json"), pkgText.replace('"pnpm build"', '"./check.sh"'));
    commitAll(repo, "wire scripts.check");
    const wired = recorder(undefined, ["check-gate"]);
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: wired.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(loadManifest(repo)?.components["check-gate"]?.agentTask?.status).toBe("completed");
  });
});
