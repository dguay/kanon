import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli/index.js";
import { buildAgentPlan } from "../../src/core/agent-bridge.js";
import { buildAgentCommand, type AgentSpawnSpec } from "../../src/core/agent-runner.js";
import { loadManifest } from "../../src/core/manifest.js";
import { createScriptedPrompts } from "../helpers/scripted-prompts.js";

const tempDirs: string[] = [];

function createGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "kanon-auto-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@kanon.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Kanon Auto"], { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "auto-app" }, null, 2));
  writeFileSync(join(dir, "src/index.ts"), "export const run = (): string => 'ok';\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("automated adaptive kanon wizard", () => {
  it("builds verified headless commands for claude, codex, opencode, and copilot", () => {
    const claude = buildAgentCommand("claude", "do task", "/repo", "claude-opus-5-5");
    expect(claude.command).toBe("claude");
    expect(claude.args).toContain("--permission-mode");
    expect(claude.args).toContain("auto");
    expect(claude.args).toContain("--model");

    const codex = buildAgentCommand("codex", "do task", "/repo");
    expect(codex.command).toBe("codex");
    expect(codex.args).toContain("exec");
    expect(codex.args).toContain("--sandbox");
    expect(codex.args).toContain("workspace-write");
    expect(codex.args).toContain("--approve-for-me");

    const opencode = buildAgentCommand("opencode", "do task", "/repo");
    expect(opencode.command).toBe("opencode");
    expect(opencode.args[0]).toBe("run");

    const copilot = buildAgentCommand("copilot", "do task", "/repo");
    expect(copilot.command).toBe("copilot");
    expect(copilot.args).toEqual(["-p", "do task"]);
  });

  it("runs deterministic + Hybrid skills in one pass, retries on unreplaced stubs, exits clean on re-run, and syncs outdated skills automatically", async () => {
    const repo = createGitRepo();
    const seenPrompts: string[] = [];
    let verifyAttempt = 0;

    const fakeSpawner = (spec: AgentSpawnSpec) => {
      seenPrompts.push(spec.prompt);

      if (spec.prompt.includes("- Component: domain-model")) {
        writeFileSync(
          join(repo, "GLOSSARY.md"),
          "# Glossary\n\n## Run\n\nOne execution of the auto-app command line entrypoint.\n",
        );
        return Promise.resolve({ exitCode: 0 });
      }

      if (spec.prompt.includes("- Component: runtime-verification")) {
        verifyAttempt += 1;
        if (verifyAttempt === 1) {
          return Promise.resolve({ exitCode: 0 });
        }
        expect(spec.prompt).toContain("Previous Attempt Failed Deterministic Validation");
        expect(spec.prompt).toContain("Pending /kanon-bootstrap");
        writeFileSync(
          join(repo, ".agents/skills/verify-auto-app/SKILL.md"),
          `---
name: verify-auto-app
description: Launch and verify auto-app end-to-end.
---

# verify-auto-app

## Launch
Run node dist/index.js.
`,
        );
        writeFileSync(
          join(repo, ".agents/skills/verify-auto-app/features/README.md"),
          "# Feature Map\n\n- `core.md`: Primary CLI execution path verified end to end.\n",
        );
        return Promise.resolve({ exitCode: 0 });
      }

      if (spec.prompt.includes("- Component: debug-skill")) {
        writeFileSync(
          join(repo, ".agents/skills/debug-auto-app/SKILL.md"),
          `---
name: debug-auto-app
description: Inspect auto-app logs and state deterministically.
---

# debug-auto-app

## Triage
Check env vars and inspect structured logs cleanly.
`,
        );
        return Promise.resolve({ exitCode: 0 });
      }

      return Promise.resolve({ exitCode: 1, errorMessage: "unexpected component" });
    };

    // 1. Fresh run completes deterministic + all 3 Hybrid components
    const code = await runCli(["--cwd", repo, "--skip-install", "--agent", "claude"], {
      prompts: createScriptedPrompts(),
      spawnAgent: fakeSpawner,
    });
    expect(code).toBe(0);
    expect(verifyAttempt).toBe(2);

    const manifest = loadManifest(repo)!;
    expect(manifest.agent?.runner).toBe("claude");

    const planAfter = buildAgentPlan(repo, manifest);
    expect(planAfter.pending).toEqual([]);
    expect(planAfter.completed).toEqual([
      "domain-model",
      "runtime-verification",
      "debug-skill",
    ]);

    // 2. Re-running `kanon` detects everything is up to date -> defaults to "exit", zero agent calls
    const promptsBeforeRerun = seenPrompts.length;
    const rerunCode = await runCli(["--cwd", repo, "--skip-install"], {
      prompts: createScriptedPrompts({
        select: (msg, initial) => {
          if (msg === "What do you want to do?") {
            expect(initial).toBe("exit");
          }
          return initial ?? "exit";
        },
      }),
      spawnAgent: fakeSpawner,
    });
    expect(rerunCode).toBe(0);
    expect(seenPrompts.length).toBe(promptsBeforeRerun);

    // 3. Commit a source change -> re-running `kanon` auto-detects outdated skills, defaults to "update", and runs maintenance
    writeFileSync(join(repo, "src/index.ts"), "export const run = (): string => 'v2';\n");
    execFileSync("git", ["add", "src/index.ts"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "change src"], { cwd: repo, stdio: "ignore" });

    let staleSyncCalls = 0;
    const syncCode = await runCli(["--cwd", repo, "--skip-install"], {
      prompts: createScriptedPrompts({
        select: (msg, initial) => {
          if (msg === "What do you want to do?") {
            expect(initial).toBe("update");
          }
          return initial ?? "update";
        },
      }),
      spawnAgent: (spec) => {
        staleSyncCalls += 1;
        expect(spec.prompt).toContain("maintenance sync");
        return Promise.resolve({ exitCode: 0 });
      },
    });
    expect(syncCode).toBe(0);
    expect(staleSyncCalls).toBe(3);

    const afterSync = buildAgentPlan(repo, loadManifest(repo)!);
    expect(afterSync.stale).toEqual([]);
    expect(readFileSync(join(repo, ".agents/skills/verify-auto-app/SKILL.md"), "utf8")).toContain(
      "name: verify-auto-app",
    );
  });

  it("keeps ./check.sh opt-in on existing repos and prompts for an agent when manual mode has pending skills", async () => {
    const repo = createGitRepo();
    const checkPath = join(repo, "check.sh");
    writeFileSync(checkPath, "#!/bin/sh\nexit 1\n");
    chmodSync(checkPath, 0o755);

    // 1. Fresh install with only zero-package components + manual agent:
    //    ./check.sh prompt defaults to false so pre-existing lint/type errors do not block setup.
    const seenGateInitials: Array<boolean | undefined> = [];
    const installCode = await runCli(["--cwd", repo, "--no-agent"], {
      prompts: createScriptedPrompts({
        multiselect: (msg) =>
          msg.includes("Poteto Pyramid") ? ["domain-model", "agents-md-minimal"] : [],
        confirm: (msg, initial) => {
          if (msg.includes("./check.sh")) {
            seenGateInitials.push(initial);
          }
          return initial ?? true;
        },
      }),
    });
    expect(installCode).toBe(0);
    expect(seenGateInitials).toEqual([false]);
    expect(loadManifest(repo)?.agent?.runner).toBe("manual");

    // 2. Re-running with "update" while agent is "manual" re-prompts for an agent CLI;
    //    keeping "manual" exits cleanly with /kanon-bootstrap guidance and never runs ./check.sh.
    let promptedForAgent = false;
    let promptedForGate = false;
    const outros: string[] = [];
    const baseManualPrompts = createScriptedPrompts({
      select: (msg, initial) => {
        if (msg.includes("Which agent CLI")) {
          promptedForAgent = true;
          return "manual";
        }
        return initial ?? "update";
      },
      confirm: (msg, initial) => {
        if (msg.includes("./check.sh")) {
          promptedForGate = true;
        }
        return initial ?? true;
      },
    });
    const manualSyncCode = await runCli(["--cwd", repo], {
      prompts: {
        ...baseManualPrompts,
        outro: (msg) => {
          outros.push(msg);
        },
      },
    });
    expect(manualSyncCode).toBe(0);
    expect(promptedForAgent).toBe(true);
    expect(promptedForGate).toBe(false);
    expect(outros.join("\n")).toContain("/kanon-bootstrap");

    // 3. Running with an agent completes the pending skill, and opting into ./check.sh reports its failure.
    const optedInCode = await runCli(["--cwd", repo, "--agent", "claude"], {
      prompts: createScriptedPrompts({
        confirm: (msg, initial) => (msg.includes("./check.sh") ? true : (initial ?? true)),
      }),
      spawnAgent: () => {
        writeFileSync(
          join(repo, "GLOSSARY.md"),
          "# Glossary\n\n## Task\n\nOne unit of work executed by the auto-app CLI.\n",
        );
        return Promise.resolve({ exitCode: 0 });
      },
    });
    expect(optedInCode).toBe(1);
    expect(buildAgentPlan(repo, loadManifest(repo)!).pending).toEqual([]);
  });
});
