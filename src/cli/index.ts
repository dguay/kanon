import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import pc from "picocolors";
import { buildAgentPlan, completeAgentTask, type AgentTaskItem } from "../core/agent-bridge.js";
import {
  detectAgentRunners,
  isAgentRunnerId,
  type AgentRunOutput,
  type AgentSpawnSpec,
} from "../core/agent-runner.js";
import { inspectRepo } from "../core/inspector.js";
import { loadManifest } from "../core/manifest.js";
import { scriptInvokesCheckGate } from "../core/static-config-merge.js";
import {
  COMPONENT_IDS,
  KANON_VERSION,
  type AgentRunnerId,
  type ComponentId,
} from "../core/types.js";
import { COMPONENT_REGISTRY } from "../registry/index.js";
import {
  formatDoctorReport,
  formatStatus,
  type DoctorCheckResult,
} from "./render.js";
import { runWizard, type WizardPrompts } from "./wizard.js";

function isComponentId(value: string): value is ComponentId {
  return COMPONENT_IDS.some((id) => id === value);
}

interface ParsedArgs {
  readonly command: string;
  readonly flags: ReadonlyMap<string, string | boolean | readonly string[]>;
}

function parseArgv(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean | string[]>();
  const multiFlags = new Set(["covered"]);
  const valueFlags = new Set([
    "cwd",
    "complete",
    "note",
    "covered",
    "agent",
    "model",
    "max-retries",
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;

    if (token === "-h") {
      flags.set("help", true);
      continue;
    }
    if (token === "-v") {
      flags.set("version", true);
      continue;
    }

    if (token.startsWith("--")) {
      const stripped = token.slice(2);
      const eqIdx = stripped.indexOf("=");
      if (eqIdx !== -1) {
        const key = stripped.slice(0, eqIdx);
        const val = stripped.slice(eqIdx + 1);
        if (multiFlags.has(key)) {
          const prev = flags.get(key);
          const list = Array.isArray(prev) ? prev : [];
          list.push(val);
          flags.set(key, list);
        } else {
          flags.set(key, val);
        }
        continue;
      }

      if (valueFlags.has(stripped)) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) {
          throw new Error(`Flag --${stripped} requires a value.`);
        }
        i += 1;
        if (multiFlags.has(stripped)) {
          const prev = flags.get(stripped);
          const list = Array.isArray(prev) ? prev : [];
          list.push(next);
          flags.set(stripped, list);
        } else {
          flags.set(stripped, next);
        }
      } else {
        flags.set(stripped, true);
      }
      continue;
    }

    positionals.push(token);
  }

  return {
    command: positionals[0] ?? "run",
    flags,
  };
}

function getStringFlag(flags: ParsedArgs["flags"], name: string): string | undefined {
  const val = flags.get(name);
  return typeof val === "string" ? val : undefined;
}

function getBoolFlag(flags: ParsedArgs["flags"], name: string): boolean {
  return flags.get(name) === true;
}

function getStringArrayFlag(flags: ParsedArgs["flags"], name: string): readonly string[] {
  const val = flags.get(name);
  if (Array.isArray(val)) {
    return val.filter((item): item is string => typeof item === "string");
  }
  return typeof val === "string" ? [val] : [];
}

function parseAgentFlag(raw: string | undefined): AgentRunnerId | undefined {
  if (raw === undefined) return undefined;
  if (!isAgentRunnerId(raw)) {
    throw new Error(
      `Unsupported --agent "${raw}". Supported: claude, codex, opencode, copilot, manual.`,
    );
  }
  return raw;
}

function printHelp(): void {
  console.log(`kanon v${KANON_VERSION}
Adaptive, idempotent CLI wizard for Poteto Pyramid verification loops.

Usage:
  kanon [options]                  Adaptive wizard (sets up a new repo or updates an existing .kanon.json)
  kanon status [--json]            Show installed layers, pending skills, and git drift
  kanon doctor [--json]            Check local Node, package manager, agent CLIs, and ./check.sh
  kanon agent-plan [--json]        Bridge command for /kanon-bootstrap (or --complete <id>)

Options:
  --cwd <dir>          Target repository directory (default: current directory)
  --dry-run            Walk through the wizard and show the plan without writing files or running agents
  --agent <runner>     Override agent CLI runner (claude, codex, opencode, copilot, manual)
  --model <slug>       Optional model passed to the selected agent CLI
  --no-agent           Skip running an agent CLI (queue repo-specific tasks only)
  --max-retries <n>    Bounded retries if generated skills fail validation (default: 1)
  --skip-install       Skip package manager install commands
  --skip-check         Skip running ./check.sh at the end of the wizard
  --help, -h           Show this help text
  --version, -v        Show kanon version

Components (Poteto Pyramid order):
  L1: strict-types, domain-model, codemods
  L2: lint-rules, import-boundaries, dead-code, check-gate
  L3: test-harness, runtime-verification, debug-skill, ui-fuzzing-bombadil, formal-verification
  L4: agents-md-minimal, maintenance-skills
  L5: pr-proof-contract`);
}

function describeTask(task: AgentTaskItem): string {
  return task.merge !== undefined
    ? `${task.componentId} (merge: wire ${task.merge.references.join(", ")} into ${task.merge.target})`
    : task.componentId;
}

function runDoctor(cwd: string, jsonOutput: boolean): number {
  const facts = inspectRepo(cwd);
  const manifest = loadManifest(facts.rootDir);
  const checks: DoctorCheckResult[] = [];

  checks.push({
    name: "Git repository",
    status: facts.isGitRepo ? "green" : "yellow",
    detail: facts.isGitRepo
      ? `HEAD ${facts.gitHead?.slice(0, 7) ?? "unborn"}${facts.gitDirty ? " (dirty working tree)" : ""}`
      : "Not a git repo (syncCommit drift tracking requires git)",
  });

  checks.push({
    name: "Manifest (.kanon.json)",
    status: manifest !== undefined ? "green" : "yellow",
    detail:
      manifest !== undefined
        ? `v${manifest.kanonVersion}, ${Object.keys(manifest.components).length} components installed`
        : "Not initialized yet (run `kanon`)",
  });

  const checkTool = (cmd: string, label: string): void => {
    try {
      const out = execFileSync(cmd, ["--version"], {
        cwd: facts.rootDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
        .trim()
        .split("\n")[0];
      checks.push({ name: label, status: "green", detail: out ?? "available" });
    } catch {
      checks.push({ name: label, status: "red", detail: `${cmd} not found on PATH` });
    }
  };

  checkTool("node", "Node.js");
  checkTool(facts.packageManager, `Package manager (${facts.packageManager})`);

  const detectedAgents = detectAgentRunners().filter((a) => a.available);
  checks.push({
    name: "Local agent CLIs",
    status: detectedAgents.length > 0 ? "green" : "yellow",
    detail:
      detectedAgents.length > 0
        ? detectedAgents.map((a) => `${a.id} (${a.version ?? "installed"})`).join(", ") +
          (manifest?.agent !== undefined ? ` | configured: ${manifest.agent.runner}` : "")
        : "None found on PATH (install claude, codex, or opencode for automated skill generation)",
  });

  const checkGateRecord = manifest?.components["check-gate"];
  if (checkGateRecord !== undefined) {
    const adoptedPaths =
      checkGateRecord.brownfield?.resolution === "adopt" ? checkGateRecord.brownfield.paths : undefined;
    const adoptedPkgOnly =
      adoptedPaths !== undefined &&
      !adoptedPaths.includes("check.sh") &&
      adoptedPaths.includes("package.json#scripts.check");

    if (adoptedPkgOnly) {
      const checkScript = facts.packageJson?.scripts["check"];
      checks.push({
        name: "Canonical gate (package.json scripts.check)",
        status: checkScript !== undefined && checkScript.trim().length > 0 ? "green" : "red",
        detail:
          checkScript !== undefined && checkScript.trim().length > 0
            ? `adopted (${checkScript})`
            : "missing in package.json (run `kanon`)",
      });
    } else {
      const hasCheck = existsSync(resolve(facts.rootDir, "check.sh"));
      checks.push({
        name: "Canonical gate (./check.sh)",
        status: hasCheck ? "green" : "red",
        detail: hasCheck ? "present" : "missing (run `kanon`)",
      });
      if (facts.packageJson !== undefined) {
        const checkScript = facts.packageJson.scripts["check"];
        if (checkScript !== undefined && scriptInvokesCheckGate(checkScript)) {
          checks.push({
            name: "Package script (scripts.check)",
            status: "green",
            detail: `runs ./check.sh (${checkScript})`,
          });
        } else if (checkScript !== undefined) {
          checks.push({
            name: "Package script (scripts.check)",
            status: "yellow",
            detail: `"${checkScript}" does not run ./check.sh (point scripts.check to "./check.sh" and move extra steps into check.sh)`,
          });
        } else {
          checks.push({
            name: "Package script (scripts.check)",
            status: "yellow",
            detail: 'missing in package.json (add "check": "./check.sh")',
          });
        }
      }
    }
  }

  if (manifest !== undefined) {
    const agentPlan = buildAgentPlan(facts.rootDir, manifest);
    if (agentPlan.pending.length > 0) {
      checks.push({
        name: "Repo-specific skills",
        status: "yellow",
        detail: `${agentPlan.pending.length} pending: ${agentPlan.pending.map(describeTask).join(", ")} (run \`kanon\` or /kanon-bootstrap)`,
      });
    } else if (agentPlan.stale.length > 0) {
      checks.push({
        name: "Repo-specific skills",
        status: "yellow",
        detail: `${agentPlan.stale.length} outdated: ${agentPlan.stale.map((t) => `${t.componentId} (+${t.commitsBehind ?? 0})`).join(", ")} (run \`kanon\`)`,
      });
    } else {
      checks.push({
        name: "Repo-specific skills",
        status: "green",
        detail: "All repo-specific skills completed and in sync",
      });
    }
  }

  if (jsonOutput) {
    console.log(JSON.stringify({ rootDir: facts.rootDir, checks }, null, 2));
  } else {
    console.log(formatDoctorReport(checks));
  }

  return checks.some((c) => c.status === "red") ? 1 : 0;
}

export interface CliRuntimeOverrides {
  readonly spawnAgent?: (spec: AgentSpawnSpec) => Promise<AgentRunOutput>;
  readonly prompts?: WizardPrompts;
}

export async function runCli(
  argv: readonly string[],
  overrides: CliRuntimeOverrides = {},
): Promise<number> {
  const parsed = parseArgv(argv);

  if (getBoolFlag(parsed.flags, "version")) {
    console.log(KANON_VERSION);
    return 0;
  }
  if (getBoolFlag(parsed.flags, "help") || parsed.command === "help") {
    printHelp();
    return 0;
  }

  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const jsonOutput = getBoolFlag(parsed.flags, "json");
  const dryRun = getBoolFlag(parsed.flags, "dry-run");
  const skipInstall = getBoolFlag(parsed.flags, "skip-install");
  const skipCheck = getBoolFlag(parsed.flags, "skip-check");
  const noAgent = getBoolFlag(parsed.flags, "no-agent");
  const agentOverride = parseAgentFlag(getStringFlag(parsed.flags, "agent"));
  const modelOverride = getStringFlag(parsed.flags, "model");
  const maxRetriesRaw = getStringFlag(parsed.flags, "max-retries");
  const maxRetries =
    maxRetriesRaw !== undefined ? Math.max(0, Number.parseInt(maxRetriesRaw, 10) || 0) : 1;

  switch (parsed.command) {
    case "run": {
      return runWizard({
        cwd,
        dryRun,
        skipInstall,
        skipCheck,
        noAgent,
        maxRetries,
        ...(agentOverride !== undefined ? { agentOverride } : {}),
        ...(modelOverride !== undefined ? { modelOverride } : {}),
        ...(overrides.spawnAgent !== undefined ? { spawnAgent: overrides.spawnAgent } : {}),
        ...(overrides.prompts !== undefined ? { prompts: overrides.prompts } : {}),
      });
    }

    case "status": {
      const facts = inspectRepo(cwd);
      const manifest = loadManifest(facts.rootDir);
      if (manifest === undefined) {
        if (jsonOutput) {
          console.log(JSON.stringify({ initialized: false, rootDir: facts.rootDir }, null, 2));
        } else {
          console.log("Not initialized with kanon yet. Run `kanon` to set up this repo.");
        }
        return 0;
      }
      const agentPlan = buildAgentPlan(facts.rootDir, manifest);
      if (jsonOutput) {
        console.log(JSON.stringify({ initialized: true, manifest, agentPlan }, null, 2));
      } else {
        console.log(formatStatus(manifest, COMPONENT_REGISTRY, agentPlan));
      }
      return 0;
    }

    case "doctor":
      return runDoctor(cwd, jsonOutput);

    case "agent-plan": {
      const completeId = getStringFlag(parsed.flags, "complete");
      if (completeId !== undefined) {
        if (!isComponentId(completeId)) {
          console.error(`Unknown component "${completeId}".`);
          return 1;
        }
        const coveredPaths = getStringArrayFlag(parsed.flags, "covered");
        const note = getStringFlag(parsed.flags, "note");
        const skipPathCheck = getBoolFlag(parsed.flags, "skip-path-check");
        const result = completeAgentTask({
          rootDir: cwd,
          componentId: completeId,
          coveredPaths,
          ...(note !== undefined ? { note } : {}),
          skipPathCheck,
        });
        if (jsonOutput) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(
            pc.green(
              `Marked "${result.componentId}" completed (syncCommit: ${result.syncCommit?.slice(0, 7) ?? "none"}, covered: ${result.coveredPaths.join(", ")}).`,
            ),
          );
        }
        return 0;
      }

      const manifest = loadManifest(cwd);
      if (manifest === undefined) {
        console.error("No .kanon.json found in this repository.");
        return 1;
      }
      const payload = buildAgentPlan(cwd, manifest);
      if (jsonOutput) {
        console.log(JSON.stringify(payload, null, 2));
      } else {
        if (payload.pending.length === 0 && payload.stale.length === 0) {
          console.log(pc.green("All repo-specific skills are completed and in sync."));
        } else {
          for (const item of payload.pending) {
            if (item.merge !== undefined) {
              console.log(
                `${pc.magenta("MERGE  ")} ${item.componentId} -> ${item.merge.target} (reference ${item.merge.references.join(", ")})`,
              );
              console.log(`        ${item.summary}`);
              console.log(item.merge.snippet.trimEnd().replace(/^/gm, "        "));
              console.log(`        Complete: ${item.completeCommand}`);
              continue;
            }
            console.log(`${pc.magenta("PENDING")} ${item.componentId} -> ${item.skillPath}`);
            console.log(`        ${item.summary}`);
            console.log(`        Complete: ${item.completeCommand}`);
          }
          for (const item of payload.stale) {
            console.log(
              `${pc.yellow("STALE")}   ${item.componentId} (+${item.commitsBehind ?? 0} commits) -> ${item.skillPath}`,
            );
            console.log(`        Complete: ${item.completeCommand}`);
          }
        }
      }
      return 0;
    }

    default:
      console.error(`Unknown command "${parsed.command}". Run \`kanon --help\` for usage.`);
      return 1;
  }
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("/cli.js") ||
    process.argv[1].endsWith("/index.ts") ||
    process.argv[1].endsWith("/kanon"));

if (isDirectEntry) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error(pc.red(`kanon error: ${message}`));
      process.exitCode = 1;
    });
}
