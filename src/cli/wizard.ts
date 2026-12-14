import * as p from "@clack/prompts";
import pc from "picocolors";
import { applyPlan } from "../core/applier.js";
import { inspectRepo } from "../core/inspector.js";
import { loadManifest } from "../core/manifest.js";
import { computePlan } from "../core/planner.js";
import { resolveTemplatesDir } from "../core/templates.js";
import {
  PYRAMID_LAYER_NAMES,
  type ComponentId,
  type ConflictResolution,
  type MirrorStrategy,
  type SkillMirrorTarget,
  type SkillMode,
  type SkillsConfig,
} from "../core/types.js";
import { COMPONENT_REGISTRY, getComponentsForFacts } from "../registry/index.js";
import { getStackAdapter } from "../stacks/index.js";
import { formatPlan } from "./render.js";

interface WizardOptions {
  readonly cwd: string;
  readonly reconfigure: boolean;
  readonly skipInstall: boolean;
  readonly yes: boolean;
  readonly forceConflicts: boolean;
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
        message: "How should generic methodology skills (domain-modeling, codebase-design, greenlight) be managed?",
        initialValue: manifest?.skills.mode ?? "team-vendored",
        options: [
          {
            value: "team-vendored",
            label: "Team-vendored in repo (Recommended for work repos)",
            hint: "Everyone and CI get identical skills",
          },
          {
            value: "personal-global",
            label: "Personal global reference",
            hint: "Install repo upkeep skills only; rely on your local global skills",
          },
        ],
      }),
    );

    const mirrorsChoice = abortIfCancelled(
      await p.multiselect<SkillMirrorTarget>({
        message: "Mirror canonical .agents/skills/ into extra tool directories? (Space to toggle, Enter to skip)",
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
          message: "Mirror strategy",
          initialValue: mirrorStrategy,
          options: [
            { value: "symlink", label: "Relative symlinks (Recommended on macOS)" },
            { value: "copy", label: "File copies (Windows compatibility)" },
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

  // Pre-compute baseline plan for already-installed components so picker can show upgrade/stale hints.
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
        message: "Select components to install or reconcile (ordered top-down along the Poteto Pyramid)",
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

  // 3. Collect minimal repo-specific options for newly selected components (or when --reconfigure)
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
          message: "Primary user surface for runtime verification",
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

  // 4. Plan preview
  const plan = computePlan({
    facts,
    manifest,
    selectedComponents,
    optionsByComponent,
    skills,
    registry: COMPONENT_REGISTRY,
    templatesDir,
  });

  p.note(formatPlan(plan), "Reconciliation Plan");

  const hasChanges =
    plan.counts.create > 0 ||
    plan.counts.upgrade > 0 ||
    plan.counts.patch > 0 ||
    plan.counts.conflict > 0 ||
    plan.operations.some((op) => op.kind === "install-packages" || op.kind === "mirror-skills") ||
    manifest === undefined;

  if (!hasChanges) {
    p.outro("Repository is already in sync with kanon.");
    return 0;
  }

  if (!opts.yes) {
    const proceed = abortIfCancelled(
      await p.confirm({
        message: "Apply this plan?",
        initialValue: true,
      }),
    );
    if (!proceed) {
      p.cancel("No changes written.");
      return 0;
    }
  }

  // 5. Apply deterministically with interactive conflict prompts when needed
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

  const nextSteps: string[] = [];
  if (result.writtenFiles.length > 0) {
    nextSteps.push(`Updated ${result.writtenFiles.length} file(s) and .kanon.json.`);
  }
  if (plan.counts.queueAgent > 0) {
    nextSteps.push(
      `Run ${pc.bold("/kanon-bootstrap")} in T3 Code or GitHub Copilot desktop to complete ${plan.counts.queueAgent} Hybrid component(s).`,
    );
  }
  if (plan.counts.staleAgent > 0) {
    nextSteps.push(
      `Run ${pc.bold("kanon agent-plan")} to inspect ${plan.counts.staleAgent} stale Hybrid artifact(s).`,
    );
  }
  if (result.hadUnresolvedConflicts) {
    nextSteps.push(`Skipped ${result.skippedConflicts.length} conflicted file(s); review diffs and re-run.`);
  }

  p.outro(nextSteps.join(" "));
  return result.hadUnresolvedConflicts ? 3 : 0;
}
