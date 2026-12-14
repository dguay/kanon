import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli/index.js";
import { buildAgentPlan, completeAgentTask } from "../../src/core/agent-bridge.js";
import { loadManifest } from "../../src/core/manifest.js";

const tempDirs: string[] = [];

function createGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "kanon-bridge-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@kanon.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Kanon Test"], { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, "src/routes"), { recursive: true });
  mkdirSync(join(dir, "src/logs"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "bridge-app" }, null, 2));
  writeFileSync(join(dir, "src/routes/home.ts"), "export const route = '/';\n");
  writeFileSync(join(dir, "src/logs/logger.ts"), "export const log = (): void => {};\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "ignore" });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("CLI-to-Agent bridge and syncCommit drift tracking", () => {
  it("queues Hybrid tasks in pyramid order, stamps syncCommit on completion, and detects drift only on covered paths", async () => {
    const repo = createGitRepo();
    expect(
      await runCli([
        "add",
        "domain-model",
        "runtime-verification",
        "debug-skill",
        "maintenance-skills",
        "--cwd",
        repo,
        "--yes",
        "--skip-install",
        "--no-agent",
      ]),
    ).toBe(0);

    const planBefore = buildAgentPlan(repo, loadManifest(repo)!);
    expect(planBefore.pending.map((t) => t.componentId)).toEqual([
      "domain-model",
      "runtime-verification",
      "debug-skill",
    ]);

    // Complete runtime-verification covering src/routes/** and debug-skill covering src/logs/**
    const rtDone = completeAgentTask({
      rootDir: repo,
      componentId: "runtime-verification",
      coveredPaths: ["src/routes/**"],
    });
    expect(rtDone.syncCommit).toBeDefined();

    const dbgDone = completeAgentTask({
      rootDir: repo,
      componentId: "debug-skill",
      coveredPaths: ["src/logs/**"],
    });
    expect(dbgDone.syncCommit).toBeDefined();

    // Immediately after completion, zero stale tasks
    const planClean = buildAgentPlan(repo, loadManifest(repo)!);
    expect(planClean.pending.map((t) => t.componentId)).toEqual(["domain-model"]);
    expect(planClean.stale).toEqual([]);

    // Commit a change touching ONLY src/routes/home.ts
    writeFileSync(join(repo, "src/routes/home.ts"), "export const route = '/dashboard';\n");
    execFileSync("git", ["add", "src/routes/home.ts"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "update home route"], { cwd: repo, stdio: "ignore" });

    // Only runtime-verification becomes stale; debug-skill stays in sync
    const planAfterCommit = buildAgentPlan(repo, loadManifest(repo)!);
    expect(planAfterCommit.stale.map((t) => t.componentId)).toEqual(["runtime-verification"]);
    expect(planAfterCommit.stale[0]?.commitsBehind).toBe(1);
    expect(planAfterCommit.stale[0]?.skill).toBe("maintain-verification-skill");

    // Re-completing via CLI stamps the new HEAD SHA and clears staleness
    const cliCode = await runCli([
      "agent-plan",
      "--cwd",
      repo,
      "--complete",
      "runtime-verification",
      "--covered",
      "src/routes/**",
    ]);
    expect(cliCode).toBe(0);

    const planResynced = buildAgentPlan(repo, loadManifest(repo)!);
    expect(planResynced.stale).toEqual([]);
  });
});
