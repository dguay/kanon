import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import pc from "picocolors";
import { buildAgentPlan, completeAgentTask } from "../core/agent-bridge.js";
import { applyPlan } from "../core/applier.js";
import { inspectRepo } from "../core/inspector.js";
import { loadManifest } from "../core/manifest.js";
import { computePlan } from "../core/planner.js";
import { resolveTemplatesDir } from "../core/templates.js";
import {
  COMPONENT_IDS,
  KANON_VERSION,
  type ComponentId,
  type SkillsConfig,
} from "../core/types.js";
import { COMPONENT_REGISTRY, getComponentsForFacts } from "../registry/index.js";
import { getStackAdapter } from "../stacks/index.js";
import {
  formatDoctorReport,
  formatPlan,
  formatStatus,
  type DoctorCheckResult,
} from "./render.js";
import { runWizard } from "./wizard.js";

function isComponentId(value: string): value is ComponentId {
  return COMPONENT_IDS.some((id) => id === value);
}

interface ParsedArgs {
  readonly command: string;
  readonly positionals: readonly string[];
  readonly flags: ReadonlyMap<string, string | boolean | readonly string[]>;
}

function parseArgv(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean | string[]>();
  const multiFlags = new Set(["covered"]);
  const valueFlags = new Set(["cwd", "only", "complete", "note", "covered", "run-agent"]);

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
    if (token === "-y") {
      flags.set("yes", true);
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

  const command = positionals[0] ?? "wizard";
  return {
    command,
    positionals: positionals.slice(1),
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

function printHelp(): void {
  console.log(`kanon v${KANON_VERSION}
Idempotent CLI wizard and agent bridge for Poteto Pyramid verification loops.

Usage:
  kanon [wizard] [options]                Interactive wizard (init or add/upgrade existing repo)
  kanon plan [--json] [--only a,b]        Dry-run reconciliation (exit 0 clean, 2 pending, 3 conflicts)
  kanon upgrade [--dry-run] [--yes]       Upgrade installed managed and merged presets safely
  kanon add <id...> [--yes]               Add one or more components to this repository
  kanon status [--json]                   Pyramid scorecard, pending tasks, and syncCommit drift
  kanon doctor [--json]                   Verify local toolchain and deterministic gate availability
  kanon agent-plan [--json]               Show pending/stale Hybrid tasks for /kanon-bootstrap
  kanon agent-plan --complete <id> [--covered <glob>...] [--note <text>]

Common options:
  --cwd <dir>          Target repository directory (default: current directory)
  --yes, -y            Non-interactive mode (fail-safe skips conflicts unless --force)
  --dry-run            Show planned operations without writing files
  --force              Overwrite conflicted managed files in non-interactive mode
  --skip-install       Skip running package manager install commands
  --reconfigure        Re-prompt skill mode, mirror targets, and component options
  --run-agent <cli>    Optional headless agent runner (claude, codex, copilot) for pending tasks
  --help, -h           Show this help text
  --version, -v        Show kanon version

Components (Poteto Pyramid order):
  L1: strict-types, domain-model, codemods
  L2: lint-rules, import-boundaries, dead-code, check-gate
  L3: test-harness, runtime-verification, debug-skill, ui-fuzzing-bombadil, formal-verification
  L4: agents-md-minimal, maintenance-skills
  L5: pr-proof-contract`);
}

function defaultSkillsConfig(): SkillsConfig {
  return {
    mode: "team-vendored",
    canonicalDir: ".agents/skills",
    mirrors: [],
    mirrorStrategy: "symlink",
  };
}

function parseComponentList(raw: readonly string[]): readonly ComponentId[] {
  const ids: ComponentId[] = [];
  for (const item of raw) {
    for (const part of item.split(",")) {
      const trimmed = part.trim();
      if (trimmed.length === 0) continue;
      if (!isComponentId(trimmed)) {
        throw new Error(`Unknown component "${trimmed}". Valid IDs: ${COMPONENT_IDS.join(", ")}`);
      }
      ids.push(trimmed);
    }
  }
  return ids;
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

  if (manifest?.components["check-gate"] !== undefined) {
    const hasCheck = existsSync(resolve(facts.rootDir, "check.sh"));
    checks.push({
      name: "Canonical gate (./check.sh)",
      status: hasCheck ? "green" : "red",
      detail: hasCheck ? "present" : "missing (run `kanon upgrade`)",
    });
  }

  if (manifest !== undefined) {
    const agentPlan = buildAgentPlan(facts.rootDir, manifest);
    if (agentPlan.pending.length > 0) {
      checks.push({
        name: "Hybrid bootstrap queue",
        status: "yellow",
        detail: `${agentPlan.pending.length} pending task(s): ${agentPlan.pending.map((t) => t.componentId).join(", ")} (run /kanon-bootstrap)`,
      });
    } else if (agentPlan.stale.length > 0) {
      checks.push({
        name: "Hybrid artifact sync",
        status: "yellow",
        detail: `${agentPlan.stale.length} stale artifact(s): ${agentPlan.stale.map((t) => `${t.componentId} (+${t.commitsBehind ?? 0})`).join(", ")}`,
      });
    } else {
      checks.push({
        name: "Hybrid artifact sync",
        status: "green",
        detail: "All Hybrid components completed and in sync",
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

function runHeadlessAgent(adapter: string, cwd: string): number {
  const manifest = loadManifest(cwd);
  if (manifest === undefined) {
    console.error("No .kanon.json found.");
    return 1;
  }
  const payload = buildAgentPlan(cwd, manifest);
  if (payload.pending.length === 0) {
    console.log("No pending Hybrid agent tasks to execute.");
    return 0;
  }

  const prompt = `Execute the kanon-bootstrap skill at ${manifest.skills.canonicalDir}/kanon-bootstrap/SKILL.md for all pending tasks in .kanon.json. Run \`kanon agent-plan --json\` first and stamp each completed task via \`kanon agent-plan --complete\`.`;

  const commandMap: Readonly<Record<string, { cmd: string; args: readonly string[] }>> = {
    claude: { cmd: "claude", args: ["-p", prompt] },
    codex: { cmd: "codex", args: ["exec", prompt] },
    copilot: { cmd: "copilot", args: ["-p", prompt] },
  };

  const entry = commandMap[adapter];
  if (entry === undefined) {
    console.error(`Unsupported --run-agent adapter "${adapter}". Supported: claude, codex, copilot.`);
    return 1;
  }

  execFileSync(entry.cmd, [...entry.args], { cwd, stdio: "inherit" });
  return 0;
}

export async function runCli(argv: readonly string[]): Promise<number> {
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
  const yes = getBoolFlag(parsed.flags, "yes");
  const forceConflicts = getBoolFlag(parsed.flags, "force");
  const skipInstall = getBoolFlag(parsed.flags, "skip-install");
  const reconfigure = getBoolFlag(parsed.flags, "reconfigure");
  const runAgent = getStringFlag(parsed.flags, "run-agent");
  const templatesDir = resolveTemplatesDir();

  switch (parsed.command) {
    case "wizard":
    case "init": {
      const code = await runWizard({ cwd, reconfigure, skipInstall, yes, forceConflicts });
      if (code === 0 && runAgent !== undefined) {
        return runHeadlessAgent(runAgent, cwd);
      }
      return code;
    }

    case "plan": {
      const facts = inspectRepo(cwd);
      const manifest = loadManifest(facts.rootDir);
      const onlyFlag = getStringFlag(parsed.flags, "only");
      const selected =
        onlyFlag !== undefined
          ? parseComponentList([onlyFlag])
          : manifest !== undefined
            ? COMPONENT_IDS.filter((id) => manifest.components[id] !== undefined)
            : getComponentsForFacts(facts)
                .filter((d) => d.defaultSelected === true)
                .map((d) => d.id);

      const plan = computePlan({
        facts,
        manifest,
        selectedComponents: selected,
        optionsByComponent: new Map(),
        skills: manifest?.skills ?? defaultSkillsConfig(),
        registry: COMPONENT_REGISTRY,
        templatesDir,
      });

      if (jsonOutput) {
        console.log(JSON.stringify({ counts: plan.counts, operations: plan.operations }, null, 2));
      } else {
        console.log(formatPlan(plan));
      }

      if (plan.counts.conflict > 0) return 3;
      if (plan.counts.create + plan.counts.upgrade + plan.counts.patch > 0) return 2;
      return 0;
    }

    case "upgrade": {
      const facts = inspectRepo(cwd);
      const manifest = loadManifest(facts.rootDir);
      if (manifest === undefined) {
        console.error("No .kanon.json found. Run `kanon` first to initialize this repository.");
        return 1;
      }
      const onlyFlag = getStringFlag(parsed.flags, "only");
      const installed = COMPONENT_IDS.filter((id) => manifest.components[id] !== undefined);
      const selected = onlyFlag !== undefined ? parseComponentList([onlyFlag]) : installed;

      const plan = computePlan({
        facts,
        manifest,
        selectedComponents: selected,
        optionsByComponent: new Map(),
        skills: manifest.skills,
        registry: COMPONENT_REGISTRY,
        templatesDir,
      });

      console.log(formatPlan(plan));
      if (dryRun) {
        return plan.counts.conflict > 0 ? 3 : 0;
      }

      const primaryStack = facts.stacks[0] ?? "typescript";
      const stackAdapter = getStackAdapter(primaryStack);
      const result = await applyPlan(plan, {
        skipInstall,
        forceConflicts,
        ...(stackAdapter !== undefined ? { stackAdapter } : {}),
      });

      if (result.writtenFiles.length > 0) {
        console.log(pc.green(`Applied ${result.writtenFiles.length} file update(s).`));
      }
      if (result.hadUnresolvedConflicts) {
        console.error(
          pc.yellow(
            `Skipped ${result.skippedConflicts.length} conflicted file(s): ${result.skippedConflicts.join(", ")}. Re-run interactively or pass --force.`,
          ),
        );
        return 3;
      }
      if (runAgent !== undefined) {
        return runHeadlessAgent(runAgent, cwd);
      }
      return 0;
    }

    case "add": {
      if (parsed.positionals.length === 0) {
        console.error("Usage: kanon add <component-id...>");
        return 1;
      }
      const toAdd = parseComponentList(parsed.positionals);
      const facts = inspectRepo(cwd);
      const manifest = loadManifest(facts.rootDir);
      const existing =
        manifest !== undefined
          ? COMPONENT_IDS.filter((id) => manifest.components[id] !== undefined)
          : [];
      const selected = [...new Set<ComponentId>([...existing, ...toAdd])];

      const plan = computePlan({
        facts,
        manifest,
        selectedComponents: selected,
        optionsByComponent: new Map(),
        skills: manifest?.skills ?? defaultSkillsConfig(),
        registry: COMPONENT_REGISTRY,
        templatesDir,
      });

      console.log(formatPlan(plan));
      if (dryRun) {
        return plan.counts.conflict > 0 ? 3 : 0;
      }

      const primaryStack = facts.stacks[0] ?? "typescript";
      const stackAdapter = getStackAdapter(primaryStack);
      const result = await applyPlan(plan, {
        skipInstall,
        forceConflicts,
        ...(stackAdapter !== undefined ? { stackAdapter } : {}),
      });

      console.log(
        pc.green(
          `Added ${toAdd.join(", ")} (${result.writtenFiles.length} file(s) updated).`,
        ),
      );
      if (plan.counts.queueAgent > 0) {
        console.log(
          pc.magenta(
            `Next step: run /kanon-bootstrap in your coding agent to finish ${plan.counts.queueAgent} queued Hybrid task(s).`,
          ),
        );
      }
      if (runAgent !== undefined) {
        return runHeadlessAgent(runAgent, cwd);
      }
      return result.hadUnresolvedConflicts ? 3 : 0;
    }

    case "status": {
      const facts = inspectRepo(cwd);
      const manifest = loadManifest(facts.rootDir);
      if (manifest === undefined) {
        if (jsonOutput) {
          console.log(JSON.stringify({ initialized: false, rootDir: facts.rootDir }, null, 2));
        } else {
          console.log("Not initialized with kanon yet. Run `kanon` to start the wizard.");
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
          console.log(pc.green("All Hybrid agent tasks are completed and in sync."));
        } else {
          for (const item of payload.pending) {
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
