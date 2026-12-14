import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import * as p from "@clack/prompts";
import pc from "picocolors";
import {
  detectAgentRunners,
  isExecutableAgentRunner,
  pickDefaultAgentRunner,
  runAutomatedAgentTasks,
  type AgentRunOutput,
  type AgentSpawnSpec,
} from "../core/agent-runner.js";
import { applyPlan } from "../core/applier.js";
import { inspectRepo } from "../core/inspector.js";
import { loadManifest } from "../core/manifest.js";
import { computePlan } from "../core/planner.js";
import { resolveTemplatesDir } from "../core/templates.js";
import {
  PYRAMID_LAYER_NAMES,
  type AgentRunnerConfig,
  type AgentRunnerId,
  type ComponentId,
  type ConflictResolution,
  type MirrorStrategy,
  type SkillMirrorTarget,
  type SkillMode,
  type SkillsConfig,
} from "../core/types.js";
import { COMPONENT_REGISTRY, getComponentsForFacts } from "../registry/index.js";
import { getStackAdapter } from "../stacks/index.js";
import { formatAutomatedSummary, formatPlan } from "./render.js";

interface WizardOptions {
  readonly cwd: string;
  readonly reconfigure: boolean;
  readonly skipInstall: boolean;
  readonly skipCheck: boolean;
  readonly noAgent: boolean;
  readonly includeStale: boolean;
  readonly yes: boolean;
  readonly forceConflicts: boolean;
  readonly agentOverride?: AgentRunnerId;
  readonly modelOverride?: string;
  readonly spawnAgent?: (spec: AgentSpawnSpec) => Promise<AgentRunOutput>;
}

function abortIfCancelled<T>(value: T | symbol): T {
  if (p.isCancel(value)) {
    p.cancel("Operation cancelled.");
    process.exit(130);
  }
  return value;
}

export async function runWizard(opts: WizardOptions): Promise<number> {
  const facts = inspectRepo(opts.cwd);
  const manifest = loadManifest(facts.rootDir);
  const templatesDir = resolveTemplatesDir();
  const available = getComponentsForFacts(facts);
  const detectedRunners = detectAgentRunners();

  p.intro(
    manifest === undefined
      ? `kanon: initialize ${facts.packageName} (${facts.stacks.join(", ")}, ${facts.packageManager})`
      : `kanon: reconcile ${facts.packageName} (manifest v${manifest.kanonVersion})`,
  );

  // 1. Skills configuration (fresh repo or --reconfigure)
  let skills: SkillsConfig;
  if (manifest !== undefined && !opts.reconfigure) {
    skills = manifest.skills;
  } else if (opts.yes) {
    skills = manifest?.skills ?? {
      mode: "team-vendored",
      canonicalDir: ".agents/skills",
      mirrors: [],
      mirrorStrategy: "symlink",
    };
  } else {
    const modeChoice = abortIfCancelled(
      await p.select<SkillMode>({
        message: "Commit shared skills (domain-modeling, codebase-design, greenlight) into this repo?",
        initialValue: manifest?.skills.mode ?? "team-vendored",
        options: [
          {
            value: "team-vendored",
            label: "Yes, commit them here (Recommended for team repos)",
            hint: "Teammates and CI get the same skills",
          },
          {
            value: "personal-global",
            label: "No, use my local global skills",
            hint: "Install repo-specific skills only",
          },
        ],
      }),
    );

    const mirrorsChoice = abortIfCancelled(
      await p.multiselect<SkillMirrorTarget>({
        message:
          "Skills install to .agents/skills/. Also link them for other tools? (Space to select, Enter to skip)",
        required: false,
        initialValues: [...(manifest?.skills.mirrors ?? [])],
        options: [
          { value: ".github/skills", label: ".github/skills (GitHub Copilot)" },
          { value: ".cursor/skills", label: ".cursor/skills (Cursor)" },
          { value: ".claude/skills", label: ".claude/skills (Claude Code)" },
        ],
      }),
    );

    let mirrorStrategy: MirrorStrategy = manifest?.skills.mirrorStrategy ?? "symlink";
    if (mirrorsChoice.length > 0) {
      mirrorStrategy = abortIfCancelled(
        await p.select<MirrorStrategy>({
          message: "How should those folders stay in sync with .agents/skills/?",
          initialValue: mirrorStrategy,
          options: [
            {
              value: "symlink",
              label: "Symlinks (Recommended on macOS)",
              hint: "Point to .agents/skills/ without duplicating files",
            },
            {
              value: "copy",
              label: "Copy files (Windows)",
              hint: "Write separate copies if teammates cannot use symlinks",
            },
          ],
        }),
      );
    }

    skills = {
      mode: modeChoice,
      canonicalDir: manifest?.skills.canonicalDir ?? ".agents/skills",
      mirrors: mirrorsChoice,
      mirrorStrategy,
    };
  }

  // 2. Component selection grouped along the Poteto Pyramid
  const installedIds = new Set<ComponentId>(
    available.filter((d) => manifest?.components[d.id] !== undefined).map((d) => d.id),
  );

  const baselinePlan =
    manifest !== undefined
      ? computePlan({
          facts,
          manifest,
          selectedComponents: [...installedIds],
          optionsByComponent: new Map(),
          skills,
          registry: COMPONENT_REGISTRY,
          templatesDir,
        })
      : undefined;

  let selectedComponents: ComponentId[];
  if (opts.yes) {
    selectedComponents =
      manifest !== undefined
        ? [...installedIds]
        : available.filter((d) => d.defaultSelected === true).map((d) => d.id);
  } else {
    const initialValues: ComponentId[] =
      manifest !== undefined
        ? [...installedIds]
        : available.filter((d) => d.defaultSelected === true).map((d) => d.id);

    const picked = abortIfCancelled(
      await p.multiselect<ComponentId>({
        message: "Pick components to install or update (top-down along the Poteto Pyramid)",
        initialValues,
        options: available.map((def) => {
          const isInstalled = installedIds.has(def.id);
          const hasUpgrade = baselinePlan?.operations.some(
            (op) =>
              op.kind !== "install-packages" &&
              op.kind !== "mirror-skills" &&
              op.componentId === def.id &&
              (op.kind === "upgrade" || op.kind === "patch-json" || op.kind === "patch-marker"),
          );
          const staleOp = baselinePlan?.operations.find(
            (op) => op.kind === "flag-stale-agent" && op.componentId === def.id,
          );

          let statusHint = def.mode === "hybrid" ? "Hybrid: CLI + Agent" : "CLI only";
          if (isInstalled) {
            if (hasUpgrade === true) {
              statusHint = "installed, upgrade available";
            } else if (staleOp?.kind === "flag-stale-agent") {
              statusHint = `installed, stale (${staleOp.commitsBehind} commits)`;
            } else {
              statusHint = "installed, up to date";
            }
          }

          return {
            value: def.id,
            label: `L${def.layer} (${PYRAMID_LAYER_NAMES[def.layer]}): ${def.id}`,
            hint: `${statusHint} | ${def.summary}`,
          };
        }),
      }),
    );
    selectedComponents = [...picked];
  }

  // 3. Automated agent runner configuration (for Hybrid components)
  const hasHybridSelected = selectedComponents.some(
    (id) => available.find((d) => d.id === id)?.mode === "hybrid",
  );

  let agentConfig: AgentRunnerConfig | undefined = manifest?.agent;
  if (opts.noAgent) {
    agentConfig = { runner: "manual" };
  } else if (opts.agentOverride !== undefined) {
    agentConfig = {
      runner: opts.agentOverride,
      ...(opts.modelOverride !== undefined ? { model: opts.modelOverride } : {}),
    };
  } else if (hasHybridSelected && (manifest?.agent === undefined || opts.reconfigure)) {
    const defaultRunner = manifest?.agent?.runner ?? pickDefaultAgentRunner(detectedRunners);
    if (opts.yes) {
      agentConfig = {
        runner: defaultRunner,
        ...(opts.modelOverride !== undefined ? { model: opts.modelOverride } : {}),
      };
    } else {
      const availableOptions = detectedRunners
        .filter((r) => r.available)
        .map((r) => ({
          value: r.id,
          label: `${r.id} (${r.version ?? "installed"})`,
          hint: "Runs automatically at the end of this wizard",
        }));

      const chosenRunner = abortIfCancelled(
        await p.select<AgentRunnerId>({
          message:
            "Which agent CLI should generate the repo-specific skills (verify-<app>, debug-<app>, domain-model)?",
          initialValue: defaultRunner,
          options: [
            ...availableOptions,
            {
              value: "manual",
              label: "None, I will run /kanon-bootstrap myself",
              hint: "Save tasks to .kanon.json without running an agent now",
            },
          ],
        }),
      );

      agentConfig = {
        runner: chosenRunner,
        ...(opts.modelOverride !== undefined ? { model: opts.modelOverride } : {}),
      };
    }
  } else if (agentConfig !== undefined && opts.modelOverride !== undefined) {
    agentConfig = {
      ...agentConfig,
      model: opts.modelOverride,
    };
  }

  // 4. Collect minimal repo-specific options for newly selected components (or when --reconfigure)
  const optionsByComponent = new Map<ComponentId, Record<string, unknown>>();
  if (!opts.yes) {
    const needsConfig = (id: ComponentId): boolean =>
      selectedComponents.includes(id) && (!installedIds.has(id) || opts.reconfigure);

    if (needsConfig("runtime-verification")) {
      const appName = abortIfCancelled(
        await p.text({
          message: "App name for verify-<app> skill",
          initialValue: facts.packageName,
          validate: (v) => (v.trim().length === 0 ? "App name is required" : undefined),
        }),
      );
      const surface = abortIfCancelled(
        await p.select<"web" | "cli" | "api" | "desktop" | "mobile">({
          message: "What kind of app is this? (sets how verify-<app> drives it)",
          initialValue: facts.frameworks.includes("react") ? "web" : "cli",
          options: [
            { value: "web", label: "Web UI (browser / Playwright / CDP)" },
            { value: "cli", label: "CLI / TUI (isolated PTY / shell)" },
            { value: "api", label: "HTTP / API service" },
            { value: "desktop", label: "Desktop app (Electron / native)" },
            { value: "mobile", label: "Mobile app (iOS / Android)" },
          ],
        }),
      );
      optionsByComponent.set("runtime-verification", { appName: appName.trim(), surface });
    }

    if (needsConfig("debug-skill")) {
      const defaultApp =
        typeof optionsByComponent.get("runtime-verification")?.["appName"] === "string"
          ? String(optionsByComponent.get("runtime-verification")?.["appName"])
          : facts.packageName;
      const appName = abortIfCancelled(
        await p.text({
          message: "App name for debug-<app> skill",
          initialValue: defaultApp,
          validate: (v) => (v.trim().length === 0 ? "App name is required" : undefined),
        }),
      );
      optionsByComponent.set("debug-skill", { appName: appName.trim() });
    }

    if (needsConfig("ui-fuzzing-bombadil")) {
      const targetUrl = abortIfCancelled(
        await p.text({
          message: "Local dev URL for Bombadil UI fuzzing",
          initialValue: "http://localhost:3000",
        }),
      );
      const includeCiJob = abortIfCancelled(
        await p.confirm({
          message: "Add a scheduled/manual GitHub Actions workflow for Bombadil?",
          initialValue: false,
        }),
      );
      optionsByComponent.set("ui-fuzzing-bombadil", {
        targetUrl: targetUrl.trim(),
        timeLimit: "1m",
        includeCiJob,
      });
    }

    if (needsConfig("formal-verification")) {
      const areaName = abortIfCancelled(
        await p.text({
          message: "Target area name for verify-formal-<area>",
          initialValue: "core",
        }),
      );
      const tool = abortIfCancelled(
        await p.select<"tla+" | "lean4">({
          message: "Primary formal verification toolchain",
          initialValue: "tla+",
          options: [
            { value: "tla+", label: "TLA+ / TLC (concurrency, retries, state machines)" },
            { value: "lean4", label: "Lean 4 (unbounded algorithm proofs)" },
          ],
        }),
      );
      optionsByComponent.set("formal-verification", { areaName: areaName.trim(), tool });
    }
  }

  // 5. Plan preview
  const plan = computePlan({
    facts,
    manifest,
    selectedComponents,
    optionsByComponent,
    skills,
    ...(agentConfig !== undefined ? { agent: agentConfig } : {}),
    registry: COMPONENT_REGISTRY,
    templatesDir,
  });

  p.note(formatPlan(plan), "Reconciliation Plan");

  const hasDeterministicChanges =
    plan.counts.create > 0 ||
    plan.counts.upgrade > 0 ||
    plan.counts.patch > 0 ||
    plan.counts.conflict > 0 ||
    plan.operations.some((op) => op.kind === "install-packages" || op.kind === "mirror-skills") ||
    manifest === undefined;

  const shouldSyncStale =
    opts.includeStale ||
    (!opts.yes &&
      plan.counts.staleAgent > 0 &&
      agentConfig !== undefined &&
      isExecutableAgentRunner(agentConfig.runner) &&
      abortIfCancelled(
        await p.confirm({
          message: `Update ${plan.counts.staleAgent} outdated skill(s) with ${agentConfig.runner}?`,
          initialValue: true,
        }),
      ));

  const executableRunner =
    !opts.noAgent && agentConfig !== undefined && isExecutableAgentRunner(agentConfig.runner)
      ? agentConfig.runner
      : undefined;

  const agentRunnerToRun =
    executableRunner !== undefined &&
    (plan.counts.queueAgent > 0 || (shouldSyncStale && plan.counts.staleAgent > 0))
      ? executableRunner
      : undefined;

  if (!hasDeterministicChanges && agentRunnerToRun === undefined) {
    p.outro("Repository is already in sync with kanon.");
    return 0;
  }

  if (!opts.yes) {
    const proceed = abortIfCancelled(
      await p.confirm({
        message:
          agentRunnerToRun !== undefined
            ? `Write these files and run ${agentRunnerToRun} to generate the repo-specific skills?`
            : "Write these files now?",
        initialValue: true,
      }),
    );
    if (!proceed) {
      p.cancel("No changes written.");
      return 0;
    }
  }

  // 6. Phase 1: Deterministic apply
  let hadUnresolvedConflicts = false;
  let writtenCount = 0;
  if (hasDeterministicChanges) {
    const primaryStack = facts.stacks[0] ?? "typescript";
    const stackAdapter = getStackAdapter(primaryStack);
    const result = await applyPlan(plan, {
      skipInstall: opts.skipInstall,
      forceConflicts: opts.forceConflicts,
      ...(stackAdapter !== undefined ? { stackAdapter } : {}),
      resolveConflict: async (op) => {
        if (opts.yes) {
          return "skip";
        }
        const decision = abortIfCancelled(
          await p.select<ConflictResolution>({
            message: `Conflict on managed file ${op.path} (edited locally and updated in kanon):`,
            initialValue: "keep",
            options: [
              { value: "keep", label: "Keep local file (skip update)" },
              { value: "backup-overwrite", label: "Backup local (.kanon.bak) and apply update" },
              { value: "overwrite", label: "Overwrite with new managed base" },
            ],
          }),
        );
        return decision;
      },
    });
    hadUnresolvedConflicts = result.hadUnresolvedConflicts;
    writtenCount = result.writtenFiles.length;
  }

  // 7. Phase 2: Automated Hybrid Agent Execution (with deterministic validation + retry + checkpointing)
  let agentFailed = false;
  if (agentRunnerToRun !== undefined) {
    const freshFacts = inspectRepo(facts.rootDir);
    const summary = await runAutomatedAgentTasks({
      rootDir: facts.rootDir,
      facts: freshFacts,
      runner: agentRunnerToRun,
      ...(agentConfig?.model !== undefined ? { model: agentConfig.model } : {}),
      includeStale: shouldSyncStale,
      ...(opts.spawnAgent !== undefined ? { spawnAgent: opts.spawnAgent } : {}),
      onTaskStart: (task, attempt, maxAttempts) => {
        const retryTag = attempt > 1 ? ` (retry ${attempt}/${maxAttempts})` : "";
        p.log.step(
          `Running ${pc.bold(task.componentId)} via ${pc.cyan(agentRunnerToRun)} (/${task.skill})${retryTag}`,
        );
      },
      onTaskResult: (outcome) => {
        if (outcome.status === "completed") {
          p.log.success(
            `Verified and stamped ${outcome.componentId} (${outcome.syncCommit?.slice(0, 7) ?? "no-git"})`,
          );
        } else {
          p.log.error(
            `Failed ${outcome.componentId}: ${outcome.errors.join("; ")}`,
          );
        }
      },
    });
    p.note(formatAutomatedSummary(summary), "Automated Hybrid Results");
    agentFailed = !summary.allSucceeded;
  }

  // 8. Phase 3: Final deterministic gate check (./check.sh)
  let gateFailed = false;
  const checkScript = resolve(facts.rootDir, "check.sh");
  if (!opts.skipCheck && !opts.skipInstall && existsSync(checkScript)) {
    p.log.step("Running repository gate (./check.sh)");
    try {
      execFileSync(checkScript, [], { cwd: facts.rootDir, stdio: "inherit" });
      p.log.success("Repository gate passed (./check.sh)");
    } catch {
      p.log.error("Repository gate failed (./check.sh). Review output above.");
      gateFailed = true;
    }
  }

  const closing: string[] = [];
  if (writtenCount > 0) {
    closing.push(`Updated ${writtenCount} file(s) and .kanon.json.`);
  }
  if (agentRunnerToRun === undefined && plan.counts.queueAgent > 0) {
    closing.push(
      `Queued ${plan.counts.queueAgent} Hybrid task(s); run ${pc.bold("kanon bootstrap")} or ${pc.bold("/kanon-bootstrap")} whenever ready.`,
    );
  }
  if (hadUnresolvedConflicts) {
    closing.push("Some managed conflicts were skipped; resolve and re-run.");
  }
  if (agentFailed) {
    closing.push("One or more Hybrid tasks failed validation; re-run `kanon bootstrap` to resume only unfinished tasks.");
  }
  if (closing.length === 0) {
    closing.push("All deterministic and Hybrid layers are complete and verified.");
  }

  p.outro(closing.join(" "));
  if (hadUnresolvedConflicts) return 3;
  if (agentFailed || gateFailed) return 1;
  return 0;
}
