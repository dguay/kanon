import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WizardPrompts } from "../../src/cli/wizard.js";
import { runCli } from "../../src/cli/index.js";
import { buildAgentPlan, completeAgentTask } from "../../src/core/agent-bridge.js";
import type { AgentRunOutput, AgentSpawnSpec } from "../../src/core/agent-runner.js";
import { loadManifest } from "../../src/core/manifest.js";
import { createScriptedPrompts } from "../helpers/scripted-prompts.js";

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

const EXISTING_CONFIG = `import js from "@eslint/js";

export default [
  js.configs.recommended,
  { rules: { eqeqeq: "error", "no-var": "error" } },
];
`;

const WIRED_CONFIG = `import js from "@eslint/js";
import { createKanonEslintConfig } from "./.kanon/eslint.base.mjs";

export default [
  ...createKanonEslintConfig({ browser: false }),
  js.configs.recommended,
  { rules: { eqeqeq: "error", "no-var": "error" } },
];
`;

const BASE = "./.kanon/eslint.base.mjs";

function createRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "kanon-merge-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@kanon.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Kanon Test"], { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/index.ts"), "export const x = 1;\n");
  writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify({ name: "merge-app", version: "1.0.0", devDependencies: { eslint: "^10.1.0" } }, null, 2)}\n`,
  );
  writeFileSync(join(dir, "eslint.config.mjs"), EXISTING_CONFIG);
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "ignore" });
  return dir;
}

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
  readonly confirms: string[];
  readonly notes: string[];
  readonly outros: string[];
}

const LINTER_PROMPT = "lint-rules: found existing";

/** Picks only lint-rules and Merge/wire preset; records every interactive prompt and note. */
function recorder(): Recorder {
  const base = createScriptedPrompts({
    multiselect: (msg, initial) => (msg.startsWith("Pick components") ? ["lint-rules"] : (initial ?? [])),
    select: (msg, initial) => (msg.startsWith(LINTER_PROMPT) ? "merge" : (initial ?? "")),
  });
  const selects: string[] = [];
  const confirms: string[] = [];
  const notes: string[] = [];
  const outros: string[] = [];
  return {
    selects,
    confirms,
    notes,
    outros,
    prompts: {
      ...base,
      select: (opts) => {
        selects.push(opts.message);
        return base.select(opts);
      },
      multiselect: (opts) => {
        selects.push(opts.message);
        return base.multiselect(opts);
      },
      text: (opts) => {
        selects.push(opts.message);
        return base.text(opts);
      },
      confirm: (opts) => {
        confirms.push(opts.message);
        return base.confirm(opts);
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

function noAgentAllowed(): (spec: AgentSpawnSpec) => Promise<AgentRunOutput> {
  return () => Promise.reject(new Error("no agent may run"));
}

async function captureStdout(run: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  const code = await run();
  vi.restoreAllMocks();
  return { code, out: lines.join("\n") };
}

describe("static-config Merge/wire preset pipeline end-to-end", () => {
  it("automated agent: Phase 1 keeps the config intact, Phase 2 retries on a missing reference, then stamps completion", async () => {
    const repo = createRepo();
    const prompts: string[] = [];
    const spawner = (spec: AgentSpawnSpec): Promise<AgentRunOutput> => {
      prompts.push(spec.prompt);
      expect(spec.runner).toBe("claude");
      if (prompts.length === 1) {
        // Phase 1 wrote presets and queued the task without touching the user's config.
        expect(readFileSync(join(repo, "eslint.config.mjs"), "utf8")).toBe(EXISTING_CONFIG);
        expect(existsSync(join(repo, ".kanon/eslint.base.mjs"))).toBe(true);
        expect(loadManifest(repo)?.components["lint-rules"]?.agentTask?.status).toBe("pending");
        // First attempt "succeeds" but forgets the preset reference.
        writeFileSync(join(repo, "eslint.config.mjs"), `${EXISTING_CONFIG}// TODO wire kanon\n`);
        return Promise.resolve({ exitCode: 0 });
      }
      expect(spec.prompt).toContain("Previous Attempt Failed Deterministic Validation");
      expect(spec.prompt).toContain(`eslint.config.mjs does not import or extend the kanon preset "${BASE}"`);
      writeFileSync(join(repo, "eslint.config.mjs"), WIRED_CONFIG);
      return Promise.resolve({ exitCode: 0 });
    };

    const run = recorder();
    const code = await runCli(["--cwd", repo, "--skip-install", "--skip-check", "--agent", "claude"], {
      prompts: run.prompts,
      spawnAgent: spawner,
    });
    expect(code).toBe(0);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("static-config merge");
    expect(prompts[0]).toContain("- Component: lint-rules");
    expect(prompts[0]).toContain("The only file you may edit: eslint.config.mjs");
    expect(run.notes.join("\n")).toMatch(/MERGE\s+eslint\.config\.mjs <- \.\/\.kanon\/eslint\.base\.mjs/);
    expect(run.notes.join("\n")).toMatch(/DEVDEP\s+typescript-eslint@/);

    const task = loadManifest(repo)?.components["lint-rules"]?.agentTask;
    expect(task?.status).toBe("completed");
    expect(task?.syncCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(task?.note).toContain("Automated by kanon (claude)");
    expect(readFileSync(join(repo, "eslint.config.mjs"), "utf8")).toBe(WIRED_CONFIG);
    expect(run.notes.join("\n")).not.toContain("Wire kanon presets into your existing config");
  });

  it("automated agent that never wires the preset exhausts bounded retries and leaves the task pending", async () => {
    const repo = createRepo();
    let calls = 0;
    const run = recorder();
    const code = await runCli(
      ["--cwd", repo, "--skip-install", "--skip-check", "--agent", "codex", "--max-retries", "2"],
      {
        prompts: run.prompts,
        spawnAgent: () => {
          calls += 1;
          return Promise.resolve({ exitCode: 0 });
        },
      },
    );
    expect(code).toBe(1);
    expect(calls).toBe(3);
    expect(loadManifest(repo)?.components["lint-rules"]?.agentTask?.status).toBe("pending");
    expect(readFileSync(join(repo, "eslint.config.mjs"), "utf8")).toBe(EXISTING_CONFIG);
    // The manual fallback snippet is still printed for the failed merge.
    expect(run.notes.join("\n")).toContain(`import { createKanonEslintConfig } from "${BASE}";`);
    expect(() => completeAgentTask({ rootDir: repo, componentId: "lint-rules" })).toThrow(
      /does not import or extend the kanon preset/,
    );
  });

  it("manual mode keeps the task pending with the exact snippet; a hand-wired config auto-completes with zero prompts or agent runs", async () => {
    const repo = createRepo();

    // 1. --no-agent: presets written, config untouched, task pending, snippet printed.
    const first = recorder();
    expect(await runCli(["--cwd", repo, "--skip-install", "--skip-check", "--no-agent"], { prompts: first.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(readFileSync(join(repo, "eslint.config.mjs"), "utf8")).toBe(EXISTING_CONFIG);
    expect(existsSync(join(repo, ".kanon/eslint.base.mjs"))).toBe(true);
    const manifest = loadManifest(repo);
    const task = manifest?.components["lint-rules"]?.agentTask;
    expect(task?.status).toBe("pending");
    expect(task?.merge?.target).toBe("eslint.config.mjs");
    expect(task?.merge?.references).toEqual([BASE]);
    expect(first.notes.join("\n")).toMatch(/MERGE\s+eslint\.config\.mjs/);
    const snippetNote = first.notes.find((n) => n.startsWith("Wire kanon presets into your existing config"));
    expect(snippetNote).toBeDefined();
    expect(snippetNote).toContain(task?.merge?.snippet.trimEnd());
    expect(snippetNote).toContain(`import { createKanonEslintConfig } from "${BASE}";`);
    expect(first.outros.join("\n")).toContain("config merge task(s) (eslint.config.mjs)");

    // 2. status, doctor and agent-plan --json surface the pending merge task (alongside any Hybrid tasks).
    const planJson = await captureStdout(() => runCli(["agent-plan", "--json", "--cwd", repo]));
    expect(planJson.code).toBe(0);
    const payload: unknown = JSON.parse(planJson.out);
    expect(payload).toMatchObject({
      pending: [
        {
          componentId: "lint-rules",
          type: "static-config-merge",
          merge: { target: "eslint.config.mjs", references: [BASE] },
        },
      ],
    });
    const planText = await captureStdout(() => runCli(["agent-plan", "--cwd", repo]));
    expect(planText.out).toContain("lint-rules -> eslint.config.mjs (reference ./.kanon/eslint.base.mjs)");
    const status = await captureStdout(() => runCli(["status", "--cwd", repo]));
    expect(status.out).toContain(`pending merge: wire ${BASE} into eslint.config.mjs`);
    const doctor = await captureStdout(() => runCli(["doctor", "--json", "--cwd", repo]));
    expect(doctor.out).toContain(`lint-rules (merge: wire ${BASE} into eslint.config.mjs)`);

    // 3. Re-running without wiring keeps it pending and reprints the snippet, without touching the config.
    const pendingRerun = recorder();
    expect(await runCli(["--cwd", repo, "--skip-install", "--skip-check", "--no-agent"], { prompts: pendingRerun.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(loadManifest(repo)?.components["lint-rules"]?.agentTask?.status).toBe("pending");
    expect(pendingRerun.notes.some((n) => n.startsWith("Wire kanon presets into your existing config"))).toBe(true);
    expect(readFileSync(join(repo, "eslint.config.mjs"), "utf8")).toBe(EXISTING_CONFIG);

    // 4. The user pastes the snippet by hand; the next run auto-completes the task with no agent and no extra prompt.
    execFileSync("git", ["add", "."], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "kanon"], { cwd: repo, stdio: "ignore" });
    writeFileSync(join(repo, "eslint.config.mjs"), WIRED_CONFIG);
    const before = snapshot(repo);
    const wiredRun = recorder();
    expect(await runCli(["--cwd", repo, "--skip-install", "--skip-check"], { prompts: wiredRun.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    // Only the standard returning-repo menu is shown, and it defaults to exit because nothing is left to do.
    expect(wiredRun.selects).toEqual(["What do you want to do?"]);
    expect(wiredRun.confirms).toEqual([]);
    const completed = loadManifest(repo)?.components["lint-rules"]?.agentTask;
    expect(completed?.status).toBe("completed");
    expect(completed?.note).toBe("Wiring detected in existing config by kanon");
    expect(completed?.syncCommit).toMatch(/^[0-9a-f]{40}$/);
    const after = snapshot(repo);
    for (const [path, value] of before) {
      if (path === ".kanon.json") continue;
      expect(after.get(path)).toBe(value);
    }
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    expect(buildAgentPlan(repo, loadManifest(repo)!).pending).toEqual([]);

    // 5. Fully idempotent afterwards: zero mutations, including .kanon.json.
    const settled = snapshot(repo);
    const again = recorder();
    expect(await runCli(["--cwd", repo, "--skip-install", "--skip-check"], { prompts: again.prompts, spawnAgent: noAgentAllowed() })).toBe(0);
    expect(snapshot(repo)).toEqual(settled);
    const statusAfter = await captureStdout(() => runCli(["status", "--cwd", repo]));
    expect(statusAfter.out).toContain("wired into eslint.config.mjs");
  });
});
