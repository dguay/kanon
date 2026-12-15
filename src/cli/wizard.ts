import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import * as p from "@clack/prompts";
import pc from "picocolors";
import { autoCompleteWiredMergeTasks, buildAgentPlan, type AgentTaskItem } from "../core/agent-bridge.js";
import {
  detectAgentRunners,
  isExecutableAgentRunner,
  pickDefaultAgentRunner,
  runAutomatedAgentTasks,
  type AgentRunOutput,
  type AgentSpawnSpec,
} from "../core/agent-runner.js";
import { applyPlan } from "../core/applier.js";
import { detectComponentBrownfield } from "../core/brownfield.js";
import { inspectRepo } from "../core/inspector.js";
import { loadManifest } from "../core/manifest.js";
import { computePlan } from "../core/planner.js";
import { resolveTemplatesDir } from "../core/templates.js";
import {
  PYRAMID_LAYER_NAMES,
  type AgentRunnerConfig,
  type AgentRunnerId,
  type BrownfieldChoice,
  type BrownfieldDetection,
  type BrownfieldRecord,
  type BrownfieldResolution,
  type ComponentId,
  type ConflictResolution,
  type MirrorConflictResolution,
  type MirrorStrategy,
  type PlannedOp,
  type SkillMirrorTarget,
  type SkillMode,
  type SkillsConfig,
} from "../core/types.js";
import { COMPONENT_REGISTRY, getComponentsForFacts } from "../registry/index.js";
import { getStackAdapter } from "../stacks/index.js";
import { formatAutomatedSummary, formatMergeSnippets, formatPlan } from "./render.js";

export interface SelectOption<T> {
  readonly value: T;
  readonly label: string;
  readonly hint?: string;
}

export interface WizardPrompts {
  intro(message: string): void;
  outro(message: string): void;
  note(message: string, title?: string): void;
  cancel(message: string): void;
  logStep(message: string): void;
  logSuccess(message: string): void;
  logError(message: string): void;
  select<T extends string>(opts: {
    readonly message: string;
    readonly initialValue?: T;
    readonly options: readonly SelectOption<T>[];
  }): Promise<T>;
  multiselect<T extends string>(opts: {
    readonly message: string;
    readonly initialValues?: readonly T[];
    readonly required?: boolean;
    readonly options: readonly SelectOption<T>[];
  }): Promise<readonly T[]>;
  text(opts: {
    readonly message: string;
    readonly initialValue?: string;
    readonly validate?: (value: string) => string | undefined;
  }): Promise<string>;
  confirm(opts: { readonly message: string; readonly initialValue?: boolean }): Promise<boolean>;
}

function abortIfCancelled<T>(value: T | symbol): T {
  if (p.isCancel(value)) {
    p.cancel("Operation cancelled.");
    process.exit(130);
  }
  return value;
}

export function formatPromptOption<T extends string>(
  opt: SelectOption<T>,
): { readonly value: T; readonly label: string } {
  // @clack/prompts hides `hint` on unfocused, unselected options; folding it into
  // `label` keeps every option's explanation visible without hovering or selecting it.
  return {
    value: opt.value,
    label: opt.hint !== undefined ? `${opt.label} ${pc.dim(`(${opt.hint})`)}` : opt.label,
  };
}

function createClackPrompts(): WizardPrompts {
  return {
    intro: (msg) => {
      p.intro(msg);
    },
    outro: (msg) => {
      p.outro(msg);
    },
    note: (msg, title) => {
      p.note(msg, title);
    },
    cancel: (msg) => {
      p.cancel(msg);
    },
    logStep: (msg) => {
      p.log.step(msg);
    },
    logSuccess: (msg) => {
      p.log.success(msg);
    },
    logError: (msg) => {
      p.log.error(msg);
    },
    select: async <T extends string>(opts: {
      readonly message: string;
      readonly initialValue?: T;
      readonly options: readonly SelectOption<T>[];
    }) => {
      const result = abortIfCancelled(
        await p.select<string>({
          message: opts.message,
          ...(opts.initialValue !== undefined ? { initialValue: opts.initialValue } : {}),
          options: opts.options.map((opt) => formatPromptOption(opt)),
        }),
      );
      const matched = opts.options.find((opt) => opt.value === result);
      if (matched === undefined) {
        throw new Error(`Unexpected selection "${result}" for prompt: ${opts.message}`);
      }
      return matched.value;
    },
    multiselect: async <T extends string>(opts: {
      readonly message: string;
      readonly initialValues?: readonly T[];
      readonly required?: boolean;
      readonly options: readonly SelectOption<T>[];
    }) => {
      const result = abortIfCancelled(
        await p.multiselect<string>({
          message: opts.message,
          ...(opts.initialValues !== undefined ? { initialValues: [...opts.initialValues] } : {}),
          ...(opts.required !== undefined ? { required: opts.required } : {}),
          options: opts.options.map((opt) => formatPromptOption(opt)),
        }),
      );
      const selectedSet = new Set(result);
      return opts.options.filter((opt) => selectedSet.has(opt.value)).map((opt) => opt.value);
    },
    text: async (opts) => {
      const result = await p.text({
        message: opts.message,
        ...(opts.initialValue !== undefined ? { initialValue: opts.initialValue } : {}),
        ...(opts.validate !== undefined ? { validate: opts.validate } : {}),
      });
      return abortIfCancelled(result);
    },
    confirm: async (opts) => {
      const result = await p.confirm({
        message: opts.message,
        ...(opts.initialValue !== undefined ? { initialValue: opts.initialValue } : {}),
      });
      return abortIfCancelled(result);
    },
  };
}

type ReturningAction = "update" | "components" | "settings" | "exit";

/** How a Hybrid Component names the new skill it creates (`<prefix><option value>`). */
const NEW_SKILL_NAMING: Partial<Record<ComponentId, { readonly optionKey: string; readonly prefix: string }>> = {
  "runtime-verification": { optionKey: "appName", prefix: "verify-" },
  "debug-skill": { optionKey: "appName", prefix: "debug-" },
  "formal-verification": { optionKey: "areaName", prefix: "verify-formal-" },
};

function brownfieldOption(
  resolution: BrownfieldResolution,
  detection: BrownfieldDetection,
): SelectOption<BrownfieldResolution> {
  const recommended = resolution === detection.defaultResolution ? " (Recommended)" : "";
  switch (resolution) {
    case "adopt":
      return {
        value: "adopt",
        label: `Adopt as-is${recommended}`,
        hint:
          detection.maintainSkill !== undefined
            ? "Bind it under its own name, mark it completed at HEAD, and track drift via maintain-*; no stubs, no regeneration"
            : "Keep your config and record it in .kanon.json; skip kanon presets, packages, and scripts",
      };
    case "merge":
      return {
        value: "merge",
        label: `Merge/wire preset${recommended}`,
        hint: "Write kanon presets to wire into your existing config; your config stays untouched",
      };
    case "audit":
      return {
        value: "audit",
        label: `Audit & upgrade via /${detection.maintainSkill ?? "maintain-*"}${recommended}`,
        hint: "Keep existing instructions and queue an in-place upgrade to kanon's structure (validated before completion)",
      };
    case "separate":
      return {
        value: "separate",
        label: `Create separate${recommended}`,
        hint: "Leave existing skills untouched and create a new kanon skill alongside them",
      };
    case "replace":
      return {
        value: "replace",
        label: `Backup & replace${recommended}`,
        hint: `Move ${detection.replaceablePaths.join(", ")} to *.kanon.bak and scaffold kanon's ${detection.skills !== undefined || detection.maintainSkill !== undefined ? "own version" : "config"}`,
      };
    default: {
      const _exhaustive: never = resolution;
      return _exhaustive;
    }
  }
}

const NEW_SKILL_OPTION = "+new";

/**
 * Multi-select for Hybrid skill detections with several matches: which existing skills to bind (Adopt as-is or Audit &
 * upgrade, optionally creating a new skill alongside), keep indexed next to a new skill, or back up.
 */
async function promptSkillSelection(
  ui: WizardPrompts,
  componentId: ComponentId,
  detection: BrownfieldDetection,
  resolution: BrownfieldResolution,
  newSkillName: string | undefined,
  recorded: BrownfieldRecord | undefined,
): Promise<BrownfieldChoice> {
  const candidates = detection.skills ?? [];
  const previouslyBound = new Set((recorded?.skills ?? []).map((skill) => skill.name));
  if (candidates.length < 2) {
    return { resolution };
  }
  const binding = resolution === "adopt" || resolution === "audit";
  const message =
    resolution === "replace"
      ? `${componentId}: which existing skills should be backed up to *.kanon.bak?`
      : resolution === "separate"
        ? `${componentId}: which existing skills should stay indexed (untouched) next to the new skill?`
        : `${componentId}: which existing skills should kanon bind? (names are kept verbatim)`;
  const picked = await ui.multiselect<string>({
    message,
    required: false,
    initialValues: candidates
      .map((skill) => skill.name)
      .filter((name) => previouslyBound.size === 0 || previouslyBound.has(name)),
    options: [
      ...candidates.map((skill) => ({
        value: skill.name,
        label: skill.name,
        hint: skill.mirrorOnly ? `${skill.path}, only in a mirror folder` : skill.path,
      })),
      ...(binding
        ? [
            {
              value: NEW_SKILL_OPTION,
              label: `Also create a new ${newSkillName ?? "kanon"} skill alongside`,
              hint: "The selected skills stay untouched and indexed; kanon generates the new one",
            },
          ]
        : []),
    ],
  });
  const skills = picked.filter((name) => name !== NEW_SKILL_OPTION);
  return { resolution: binding && picked.includes(NEW_SKILL_OPTION) ? "separate" : resolution, skills };
}

async function promptBrownfield(
  ui: WizardPrompts,
  componentId: ComponentId,
  detection: BrownfieldDetection,
  recordedRecord: BrownfieldRecord | undefined,
  newSkillName?: string,
): Promise<BrownfieldChoice> {
  const recorded = recordedRecord?.resolution;
  const initialValue =
    recorded !== undefined && detection.resolutions.includes(recorded) ? recorded : detection.defaultResolution;
  const found =
    detection.skills !== undefined
      ? `${detection.tool} (${detection.skills.map((skill) => skill.path).join(", ")})`
      : detection.maintainSkill !== undefined
        ? `${detection.tool} (${detection.paths.join(", ")})`
        : `${detection.tool} config (${detection.paths.join(", ")})`;
  const resolution = await ui.select<BrownfieldResolution>({
    message: `${componentId}: found existing ${found}. How should kanon handle it?`,
    initialValue,
    options: detection.resolutions.map((r) => brownfieldOption(r, detection)),
  });
  if (detection.skills !== undefined) {
    return promptSkillSelection(ui, componentId, detection, resolution, newSkillName, recordedRecord);
  }

  const mismatch = detection.majorMismatch;
  if (resolution === "adopt" || mismatch === undefined) {
    return { resolution };
  }

  ui.note(
    `This repo uses ${mismatch.packageName} v${mismatch.installedMajor}, but kanon's preset targets v${mismatch.presetMajor}.\n` +
      "kanon will not mix majors: upgrade explicitly, or keep your setup with Adopt as-is.",
    "Major version mismatch",
  );
  const guard = await ui.select<"upgrade" | "adopt">({
    message: `Upgrade ${mismatch.packageName} from v${mismatch.installedMajor} to v${mismatch.presetMajor}, or fall back to Adopt as-is?`,
    initialValue: "adopt",
    options: [
      {
        value: "upgrade",
        label: `Upgrade ${mismatch.packageName} to v${mismatch.presetMajor}`,
        hint: "Installs the preset major; existing rules or plugins may need migration",
      },
      {
        value: "adopt",
        label: "Fall back to Adopt as-is",
        hint: "Keep your current config and version; skip kanon presets",
      },
    ],
  });
  return guard === "upgrade" ? { resolution, upgradeMajor: true } : { resolution: "adopt" };
}

type MirrorConflictOp = Extract<PlannedOp, { kind: "mirror-conflict" }>;

function mirrorConflictOption(
  resolution: MirrorConflictResolution,
  op: MirrorConflictOp,
  strategy: MirrorStrategy,
  initialValue: MirrorConflictResolution,
): SelectOption<MirrorConflictResolution> {
  const recommended = resolution === initialValue ? " (Recommended)" : "";
  const linkVerb = strategy === "symlink" ? "symlink" : "copy";
  if (op.adoptedSkill === true && resolution === "promote") {
    return {
      value: "promote",
      label: `Promote to ${op.canonicalPath.slice(0, -op.skillName.length)} & link back${recommended}`,
      hint: `Move it to ${op.canonicalPath} and ${linkVerb} ${op.path} back to it`,
    };
  }
  if (op.adoptedSkill === true && resolution === "adopt") {
    return {
      value: "adopt",
      label: `Keep in place${recommended}`,
      hint: `Leave ${op.path} where it is; kanon tracks it there`,
    };
  }
  switch (resolution) {
    case "promote":
      return {
        value: "promote",
        label: `Promote to canonical & link back${recommended}`,
        hint: `Move it to ${op.canonicalPath} and ${linkVerb} ${op.path} back to it`,
      };
    case "adopt":
      return {
        value: "adopt",
        label: `Keep mirror local${recommended}`,
        hint: "Leave it untouched and record the choice in .kanon.json; kanon will not link this skill here",
      };
    case "replace":
      return {
        value: "replace",
        label: `Backup & replace${recommended}`,
        hint: `Move it to ${op.path}.kanon.bak and ${linkVerb} kanon's ${op.canonicalPath} in its place`,
      };
    default: {
      const _exhaustive: never = resolution;
      return _exhaustive;
    }
  }
}

/** Asks how to resolve each skill mirror collision; a skill can be promoted into the canonical folder only once. */
async function promptMirrorConflicts(
  ui: WizardPrompts,
  ops: readonly MirrorConflictOp[],
  strategy: MirrorStrategy,
): Promise<Map<string, MirrorConflictResolution>> {
  const choices = new Map<string, MirrorConflictResolution>();
  const promoted = new Set<string>();
  for (const op of ops) {
    const resolutions = promoted.has(op.skillName)
      ? op.resolutions.filter((r) => r !== "promote")
      : op.resolutions;
    const initialValue = resolutions.includes(op.defaultResolution) ? op.defaultResolution : "replace";
    const found = op.found === "symlink" ? `a symlink to ${op.linkTarget ?? "?"}` : `an existing ${op.found}`;
    const choice = await ui.select<MirrorConflictResolution>({
      message:
        op.adoptedSkill === true
          ? `Adopted skill ${op.skillName} exists only in a mirror folder (${op.path}). Where should it live?`
          : `Skill mirror ${op.path} is ${found}, not kanon's link to ${op.canonicalPath}. How should kanon handle it?`,
      initialValue,
      options: resolutions.map((r) => mirrorConflictOption(r, op, strategy, initialValue)),
    });
    choices.set(op.path, choice);
    if (choice === "promote") {
      promoted.add(op.skillName);
    }
  }
  return choices;
}

const MERGE_SNIPPET_TITLE = "Wire kanon presets into your existing config";

/** Pending static-config merge tasks as recorded in `.kanon.json` right now. */
function pendingMergeTasks(rootDir: string): readonly AgentTaskItem[] {
  const current = loadManifest(rootDir);
  if (current === undefined) {
    return [];
  }
  return buildAgentPlan(rootDir, current).pending.filter((task) => task.merge !== undefined);
}

interface WizardOptions {
  readonly cwd: string;
  readonly dryRun: boolean;
  readonly skipInstall: boolean;
  readonly skipCheck: boolean;
  readonly noAgent: boolean;
  readonly maxRetries: number;
  readonly agentOverride?: AgentRunnerId;
  readonly modelOverride?: string;
  readonly spawnAgent?: (spec: AgentSpawnSpec) => Promise<AgentRunOutput>;
  readonly prompts?: WizardPrompts;
}

export async function runWizard(opts: WizardOptions): Promise<number> {
  const ui = opts.prompts ?? createClackPrompts();
  const facts = inspectRepo(opts.cwd);
  // Existing configs the user already wired by hand close their pending merge task with no prompt and no agent run.
  const autoWired = opts.dryRun ? [] : autoCompleteWiredMergeTasks(facts.rootDir);
  const manifest = loadManifest(facts.rootDir);
  const templatesDir = resolveTemplatesDir();
  const available = getComponentsForFacts(facts);
  const detectedRunners = detectAgentRunners();

  const isExisting = manifest !== undefined;
  const dryRunTag = opts.dryRun ? " (dry run)" : "";
  ui.intro(
    isExisting
      ? `kanon: ${facts.packageName} (existing setup v${manifest.kanonVersion})${dryRunTag}`
      : `kanon: set up ${facts.packageName} (${facts.stacks.join(", ")}, ${facts.packageManager})${dryRunTag}`,
  );
  if (autoWired.length > 0) {
    ui.logSuccess(`Detected kanon preset wiring in existing config; marked ${autoWired.join(", ")} merge task completed.`);
  }

  const installedIds = new Set<ComponentId>(
    available.filter((d) => manifest?.components[d.id] !== undefined).map((d) => d.id),
  );

  // Baseline inspection for returning repos so kanon adapts automatically.
  const baselinePlan = isExisting
    ? computePlan({
        facts,
        manifest,
        selectedComponents: [...installedIds],
        optionsByComponent: new Map(),
        skills: manifest.skills,
        registry: COMPONENT_REGISTRY,
        templatesDir,
      })
    : undefined;
  const baselineAgentPlan = isExisting ? buildAgentPlan(facts.rootDir, manifest) : undefined;

  let action: ReturningAction = "components";
  let reconfigureSettings = !isExisting;
  let pickComponents = !isExisting;
  let syncStaleSkills = false;

  if (isExisting && baselinePlan !== undefined && baselineAgentPlan !== undefined) {
    const presetUpdates =
      baselinePlan.counts.create + baselinePlan.counts.upgrade + baselinePlan.counts.patch;
    const conflicts = baselinePlan.counts.conflict + baselinePlan.counts.mirrorConflict;
    const pendingSkills = baselineAgentPlan.pending.length;
    const staleSkills = baselineAgentPlan.stale.length;
    const uninstalledCount = available.length - installedIds.size;
    const hasPendingWork = presetUpdates > 0 || conflicts > 0 || pendingSkills > 0 || staleSkills > 0;

    const statusBits = [
      `Installed: ${installedIds.size}/${available.length} components`,
      `Preset updates: ${presetUpdates}`,
      ...(conflicts > 0 ? [`Conflicts: ${conflicts}`] : []),
      `Pending skills: ${pendingSkills}`,
      `Outdated skills: ${staleSkills}`,
    ];
    ui.note(statusBits.join("\n"), "Current Setup");

    const menuOptions: SelectOption<ReturningAction>[] = [];
    if (hasPendingWork) {
      const workParts: string[] = [];
      if (presetUpdates > 0) workParts.push(`${presetUpdates} preset update(s)`);
      if (conflicts > 0) workParts.push(`${conflicts} conflict(s)`);
      if (pendingSkills > 0) workParts.push(`${pendingSkills} pending skill(s)`);
      if (staleSkills > 0) workParts.push(`${staleSkills} outdated skill(s)`);
      menuOptions.push({
        value: "update",
        label: "Update presets and sync skills",
        hint: workParts.join(", "),
      });
    }
    menuOptions.push({
      value: "components",
      label: "Add or change components",
      hint:
        uninstalledCount > 0
          ? `${uninstalledCount} more component(s) available`
          : "Review all installed components",
    });
    menuOptions.push({
      value: "settings",
      label: "Change skill folders or agent CLI",
      hint: `Currently ${manifest.skills.mode}, agent: ${manifest.agent?.runner ?? "not set"}`,
    });
    if (!hasPendingWork) {
      menuOptions.push({
        value: "exit",
        label: "Everything is up to date, exit",
      });
    }

    action = await ui.select<ReturningAction>({
      message: "What do you want to do?",
      initialValue: hasPendingWork ? "update" : "exit",
      options: menuOptions,
    });

    if (action === "exit") {
      ui.outro("Everything is already up to date.");
      return 0;
    }

    reconfigureSettings = action === "settings";
    pickComponents = action === "components";
    syncStaleSkills = action === "update" && staleSkills > 0;
  }

  // 1. Skills configuration (fresh repo or "Change skill folders or agent CLI")
  let skills: SkillsConfig;
  if (!reconfigureSettings && manifest !== undefined) {
    skills = manifest.skills;
  } else {
    const modeChoice = await ui.select<SkillMode>({
      message: "Commit shared skills (domain-modeling, codebase-design) into this repo?",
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
    });

    const mirrorsChoice = await ui.multiselect<SkillMirrorTarget>({
      message:
        "Skills install to .agents/skills/. Also link them for other tools? (Space to select, Enter to skip)",
      required: false,
      initialValues: [...(manifest?.skills.mirrors ?? [])],
      options: [
        { value: ".github/skills", label: ".github/skills (GitHub Copilot)" },
        { value: ".cursor/skills", label: ".cursor/skills (Cursor)" },
        { value: ".claude/skills", label: ".claude/skills (Claude Code)" },
        { value: ".gemini/skills", label: ".gemini/skills (Gemini CLI)" },
        { value: ".codex/skills", label: ".codex/skills (Codex)" },
      ],
    });

    let mirrorStrategy: MirrorStrategy = manifest?.skills.mirrorStrategy ?? "symlink";
    if (mirrorsChoice.length > 0) {
      mirrorStrategy = await ui.select<MirrorStrategy>({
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
      });
    }

    skills = {
      mode: modeChoice,
      canonicalDir: manifest?.skills.canonicalDir ?? ".agents/skills",
      mirrors: mirrorsChoice,
      mirrorStrategy,
    };
  }

  // 2. Component picker (fresh repo or "Add or change components")
  let selectedComponents: ComponentId[];
  if (!pickComponents && manifest !== undefined) {
    selectedComponents = [...installedIds];
  } else {
    const initialValues: ComponentId[] = isExisting
      ? [...installedIds]
      : available.filter((d) => d.defaultSelected === true).map((d) => d.id);

    const picked = await ui.multiselect<ComponentId>({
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

        let statusHint = def.mode === "hybrid" ? "CLI + Agent" : "CLI only";
        if (isInstalled) {
          if (hasUpgrade === true) {
            statusHint = "installed, upgrade available";
          } else if (staleOp?.kind === "flag-stale-agent") {
            statusHint = `installed, outdated (${staleOp.commitsBehind} commits)`;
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
    });
    selectedComponents = [...picked];
  }

  // 4. Minimal repo-specific options for newly selected components (or when changing settings)
  const optionsByComponent = new Map<ComponentId, Record<string, unknown>>();
  const needsConfig = (id: ComponentId): boolean =>
    selectedComponents.includes(id) && (!installedIds.has(id) || reconfigureSettings);

  if (needsConfig("runtime-verification")) {
    const appName = await ui.text({
      message: "App name for verify-<app> skill",
      initialValue: facts.packageName,
      validate: (v) => (v.trim().length === 0 ? "App name is required" : undefined),
    });
    const surface = await ui.select<"web" | "cli" | "api" | "desktop" | "mobile">({
      message: "What kind of app is this? (sets how verify-<app> drives it)",
      initialValue: facts.frameworks.includes("react") ? "web" : "cli",
      options: [
        { value: "web", label: "Web UI (browser / Playwright / CDP)" },
        { value: "cli", label: "CLI / TUI (isolated PTY / shell)" },
        { value: "api", label: "HTTP / API service" },
        { value: "desktop", label: "Desktop app (Electron / native)" },
        { value: "mobile", label: "Mobile app (iOS / Android)" },
      ],
    });
    optionsByComponent.set("runtime-verification", { appName: appName.trim(), surface });
  }

  if (needsConfig("debug-skill")) {
    const runtimeApp = optionsByComponent.get("runtime-verification")?.["appName"];
    const defaultApp = typeof runtimeApp === "string" ? runtimeApp : facts.packageName;
    const appName = await ui.text({
      message: "App name for debug-<app> skill",
      initialValue: defaultApp,
      validate: (v) => (v.trim().length === 0 ? "App name is required" : undefined),
    });
    optionsByComponent.set("debug-skill", { appName: appName.trim() });
  }

  if (needsConfig("ui-fuzzing-bombadil")) {
    const targetUrl = await ui.text({
      message: "Local dev URL for Bombadil UI fuzzing",
      initialValue: "http://localhost:3000",
    });
    const includeCiJob = await ui.confirm({
      message: "Add a scheduled/manual GitHub Actions workflow for Bombadil?",
      initialValue: false,
    });
    optionsByComponent.set("ui-fuzzing-bombadil", {
      targetUrl: targetUrl.trim(),
      timeLimit: "1m",
      includeCiJob,
    });
  }

  if (needsConfig("formal-verification")) {
    const areaName = await ui.text({
      message: "Target area name for verify-formal-<area>",
      initialValue: "core",
    });
    const tool = await ui.select<"tla+" | "lean4">({
      message: "Primary formal verification toolchain",
      initialValue: "tla+",
      options: [
        {
          value: "tla+",
          label: "TLA+ / TLC (Recommended for most apps)",
          hint: "Model checker: explores every interleaving for concurrency, retries, locks, and state machines",
        },
        {
          value: "lean4",
          label: "Lean 4",
          hint: "Theorem prover: mathematically proves pure algorithms, parsers, or data invariants hold for all inputs",
        },
      ],
    });
    optionsByComponent.set("formal-verification", { areaName: areaName.trim(), tool });
  }

  // 4b. Brownfield: existing repo equivalents (a linter config, verification skills, a glossary) for new or explicitly
  // reconfigured components. Installed components keep their recorded decision, so plain re-runs never re-prompt.
  const brownfieldChoices = new Map<ComponentId, BrownfieldChoice>();
  for (const id of selectedComponents) {
    const def = available.find((d) => d.id === id);
    const prevRecord = manifest?.components[id];
    if (def === undefined || (prevRecord !== undefined && !pickComponents)) {
      continue;
    }
    const detection = detectComponentBrownfield(def, facts, templatesDir, prevRecord, manifest);
    if (detection === undefined) {
      continue;
    }
    const naming = NEW_SKILL_NAMING[id];
    const currentName = (): string | undefined => {
      if (naming === undefined) return undefined;
      const value =
        optionsByComponent.get(id)?.[naming.optionKey] ??
        prevRecord?.options[naming.optionKey] ??
        def.defaultOptions(facts)[naming.optionKey];
      return typeof value === "string" ? `${naming.prefix}${value}` : undefined;
    };
    const choice = await promptBrownfield(ui, id, detection, prevRecord?.brownfield, currentName());
    brownfieldChoices.set(id, choice);

    // A new kanon skill must not collide with an existing one that stays in place.
    const newName = currentName();
    const createsNewSkill = choice.resolution === "separate" || choice.resolution === "replace";
    if (naming !== undefined && newName !== undefined && createsNewSkill) {
      const movedAside = new Set(
        choice.resolution === "replace" ? (choice.skills ?? detection.skills?.map((s) => s.name) ?? []) : [],
      );
      const taken = new Set((detection.skills ?? []).map((s) => s.name).filter((name) => !movedAside.has(name)));
      if (taken.has(newName)) {
        const value = await ui.text({
          message: `${newName} already exists and stays in place. Name suffix for the new ${naming.prefix}<name> skill`,
          initialValue: "",
          validate: (v) =>
            v.trim().length === 0
              ? "A name is required"
              : taken.has(`${naming.prefix}${v.trim()}`)
                ? `${naming.prefix}${v.trim()} already exists`
                : undefined,
        });
        optionsByComponent.set(id, { ...(optionsByComponent.get(id) ?? {}), [naming.optionKey]: value.trim() });
      }
    }
  }

  // 4c. Automated agent CLI runner selection (asked after brownfield answers: Merge/wire preset queues an agent task)
  const hasHybridSelected = selectedComponents.some(
    (id) => available.find((d) => d.id === id)?.mode === "hybrid",
  );
  const hasMergeTask =
    [...brownfieldChoices.values()].some((choice) => choice.resolution === "merge") ||
    (baselineAgentPlan?.pending.some((task) => task.merge !== undefined) ?? false);
  const hasAgentWork = hasHybridSelected || hasMergeTask;

  const needsAgentForUpdate =
    action === "update" &&
    manifest?.agent?.runner === "manual" &&
    ((baselineAgentPlan?.pending.length ?? 0) > 0 || (baselineAgentPlan?.stale.length ?? 0) > 0);

  let agentConfig: AgentRunnerConfig | undefined = manifest?.agent;
  if (opts.noAgent) {
    agentConfig = { runner: "manual" };
  } else if (opts.agentOverride !== undefined) {
    agentConfig = {
      runner: opts.agentOverride,
      ...(opts.modelOverride !== undefined ? { model: opts.modelOverride } : {}),
    };
  } else if (
    hasAgentWork &&
    (manifest?.agent === undefined || reconfigureSettings || needsAgentForUpdate)
  ) {
    const defaultRunner = needsAgentForUpdate
      ? pickDefaultAgentRunner(detectedRunners)
      : (manifest?.agent?.runner ?? pickDefaultAgentRunner(detectedRunners));
    const availableOptions = detectedRunners
      .filter((r) => r.available)
      .map((r) => ({
        value: r.id,
        label: `${r.id} (${r.version ?? "installed"})`,
        hint: "Runs automatically at the end of this wizard",
      }));

    const chosenRunner = await ui.select<AgentRunnerId>({
      message: hasHybridSelected
        ? "Which agent CLI should generate the repo-specific skills (verify-<app>, debug-<app>, domain-model)?"
        : "Which agent CLI should wire kanon presets into your existing config?",
      initialValue: defaultRunner,
      options: [
        ...availableOptions,
        {
          value: "manual",
          label: "None, I will run /kanon-bootstrap myself",
          hint: "Save tasks to .kanon.json without running an agent now",
        },
      ],
    });

    agentConfig = {
      runner: chosenRunner,
      ...(opts.modelOverride !== undefined ? { model: opts.modelOverride } : {}),
    };
  } else if (agentConfig !== undefined && opts.modelOverride !== undefined) {
    agentConfig = {
      ...agentConfig,
      model: opts.modelOverride,
    };
  }

  // 5. Compute and display plan
  const planWith = (mirrorChoices: ReadonlyMap<string, MirrorConflictResolution>) =>
    computePlan({
      facts,
      manifest,
      selectedComponents,
      optionsByComponent,
      brownfieldChoices,
      mirrorChoices,
      skills,
      ...(agentConfig !== undefined ? { agent: agentConfig } : {}),
      registry: COMPONENT_REGISTRY,
      templatesDir,
    });
  let plan = planWith(new Map());

  // 5b. Skill mirror collisions: a dry run only reports them (exit code 3); a real run asks for an explicit resolution.
  const mirrorConflictOps = plan.operations.filter((op): op is MirrorConflictOp => op.kind === "mirror-conflict");
  if (!opts.dryRun && mirrorConflictOps.length > 0) {
    plan = planWith(await promptMirrorConflicts(ui, mirrorConflictOps, skills.mirrorStrategy));
  }

  const agentChanged =
    manifest !== undefined &&
    agentConfig !== undefined &&
    (manifest.agent === undefined ||
      agentConfig.runner !== manifest.agent.runner ||
      agentConfig.model !== manifest.agent.model);

  const hasDeterministicChanges =
    plan.counts.create > 0 ||
    plan.counts.upgrade > 0 ||
    plan.counts.patch > 0 ||
    plan.counts.conflict > 0 ||
    plan.counts.adopt > 0 ||
    plan.counts.replace > 0 ||
    plan.counts.promote > 0 ||
    plan.counts.mirrorConflict > 0 ||
    (!opts.skipInstall && plan.operations.some((op) => op.kind === "install-packages")) ||
    manifest === undefined ||
    reconfigureSettings ||
    agentChanged;

  const executableRunner =
    !opts.noAgent && agentConfig !== undefined && isExecutableAgentRunner(agentConfig.runner)
      ? agentConfig.runner
      : undefined;

  if (!syncStaleSkills && plan.counts.staleAgent > 0 && executableRunner !== undefined && !opts.dryRun) {
    syncStaleSkills = await ui.confirm({
      message: `Update ${plan.counts.staleAgent} outdated skill(s) with ${executableRunner}?`,
      initialValue: true,
    });
  }

  const agentRunnerToRun =
    executableRunner !== undefined &&
    (plan.counts.queueAgent > 0 || (syncStaleSkills && plan.counts.staleAgent > 0))
      ? executableRunner
      : undefined;

  ui.note(
    formatPlan(plan, {
      ...(agentRunnerToRun !== undefined ? { agentRunner: agentRunnerToRun } : {}),
      includeStale: syncStaleSkills,
      skipInstall: opts.skipInstall,
    }),
    opts.dryRun
      ? "Dry-Run Install List (Nothing Will Be Written)"
      : "Everything That Will Be Installed",
  );

  if (opts.dryRun) {
    ui.outro("Dry run complete. No files were written and no agent was executed.");
    return plan.counts.conflict + plan.counts.mirrorConflict > 0 ? 3 : 0;
  }

  if (!hasDeterministicChanges && agentRunnerToRun === undefined) {
    const remainingTasks = plan.counts.queueAgent + (syncStaleSkills ? plan.counts.staleAgent : 0);
    const pendingMerges = pendingMergeTasks(facts.rootDir);
    if (pendingMerges.length > 0) {
      ui.note(formatMergeSnippets(pendingMerges), MERGE_SNIPPET_TITLE);
    }
    if (remainingTasks > 0) {
      ui.outro(
        `No files to write. ${remainingTasks} agent task(s) remain queued; run \`/kanon-bootstrap\` in your agent or re-run \`kanon --agent <cli>\`.`,
      );
      return 0;
    }
    ui.outro("Everything is already up to date.");
    return 0;
  }

  const proceed = await ui.confirm({
    message:
      agentRunnerToRun !== undefined
        ? `Write these files and run ${agentRunnerToRun} to generate or update the repo-specific skills?`
        : "Write these files now?",
    initialValue: true,
  });

  if (!proceed) {
    ui.cancel("No changes written.");
    return 0;
  }

  // 6. Phase 1: Deterministic apply
  let hadUnresolvedConflicts = false;
  let writtenCount = 0;
  let backupFiles: readonly string[] = [];
  let promotedSkills: readonly string[] = [];
  if (hasDeterministicChanges) {
    const primaryStack = facts.stacks[0] ?? "typescript";
    const stackAdapter = getStackAdapter(primaryStack);
    const result = await applyPlan(plan, {
      skipInstall: opts.skipInstall,
      ...(stackAdapter !== undefined ? { stackAdapter } : {}),
      resolveConflict: async (op) => {
        const decision = await ui.select<ConflictResolution>({
          message: `Conflict on managed file ${op.path} (edited locally and updated in kanon):`,
          initialValue: "keep",
          options: [
            { value: "keep", label: "Keep local file (skip update)" },
            { value: "backup-overwrite", label: "Backup local (.kanon.bak) and apply update" },
            { value: "overwrite", label: "Overwrite with new managed base" },
          ],
        });
        return decision;
      },
    });
    hadUnresolvedConflicts = result.hadUnresolvedConflicts;
    writtenCount = result.writtenFiles.length;
    backupFiles = result.backupFiles;
    promotedSkills = result.promotedSkills;
    // A config that already referenced the preset before this run needs no agent: close its merge task right away.
    autoCompleteWiredMergeTasks(facts.rootDir);
  }

  // 7. Phase 2: Automated agent execution (per-task validation + retry + syncCommit checkpointing)
  let agentFailed = false;
  if (agentRunnerToRun !== undefined) {
    const freshFacts = inspectRepo(facts.rootDir);
    const summary = await runAutomatedAgentTasks({
      rootDir: facts.rootDir,
      facts: freshFacts,
      runner: agentRunnerToRun,
      ...(agentConfig?.model !== undefined ? { model: agentConfig.model } : {}),
      includeStale: syncStaleSkills,
      maxRetries: opts.maxRetries,
      ...(opts.spawnAgent !== undefined ? { spawnAgent: opts.spawnAgent } : {}),
      onTaskStart: (task, attempt, maxAttempts) => {
        const retryTag = attempt > 1 ? ` (retry ${attempt}/${maxAttempts})` : "";
        ui.logStep(
          `Running ${pc.bold(task.componentId)} via ${pc.cyan(agentRunnerToRun)} (/${task.skill})${retryTag}`,
        );
      },
      onTaskResult: (outcome) => {
        if (outcome.status === "completed") {
          ui.logSuccess(
            `Verified and stamped ${outcome.componentId} (${outcome.syncCommit?.slice(0, 7) ?? "no-git"})`,
          );
        } else {
          ui.logError(`Failed ${outcome.componentId}: ${outcome.errors.join("; ")}`);
        }
      },
    });
    ui.note(formatAutomatedSummary(summary), "Automated Agent Tasks");
    agentFailed = !summary.allSucceeded;
  }

  // Merge tasks still pending (manual / --no-agent mode, or a failed agent run) stay queued for /kanon-bootstrap;
  // print the exact snippet for users who prefer wiring the preset by hand.
  const pendingMerges = pendingMergeTasks(facts.rootDir);
  if (pendingMerges.length > 0) {
    ui.note(formatMergeSnippets(pendingMerges), MERGE_SNIPPET_TITLE);
  }
  const queuedSkillTasks = plan.operations.filter(
    (op) => op.kind === "queue-agent" && op.task.merge === undefined,
  ).length;

  // 8. Phase 3: Optional repository gate check (./check.sh)
  let gateFailed = false;
  let gateSkipped = false;
  const checkScript = resolve(facts.rootDir, "check.sh");
  if (!opts.skipCheck && !opts.skipInstall && existsSync(checkScript)) {
    const runGate = await ui.confirm({
      message:
        "Run repository gate (./check.sh) now? (Existing repos may have pre-existing lint or type errors)",
      initialValue: false,
    });
    if (runGate) {
      ui.logStep("Running repository gate (./check.sh)");
      try {
        execFileSync(checkScript, [], { cwd: facts.rootDir, stdio: "inherit" });
        ui.logSuccess("Repository gate passed (./check.sh)");
      } catch {
        ui.logError("Repository gate failed (./check.sh). Review output above.");
        gateFailed = true;
      }
    } else {
      gateSkipped = true;
    }
  }

  const closing: string[] = [];
  if (writtenCount > 0) {
    closing.push(`Updated ${writtenCount} file(s) and .kanon.json.`);
  }
  if (agentRunnerToRun === undefined && queuedSkillTasks > 0) {
    closing.push(
      `Queued ${queuedSkillTasks} repo-specific skill task(s); re-run \`kanon\` or \`/kanon-bootstrap\` when ready.`,
    );
  }
  if (pendingMerges.length > 0) {
    closing.push(
      `Queued ${pendingMerges.length} config merge task(s) (${pendingMerges.map((t) => t.merge?.target ?? t.componentId).join(", ")}) for \`/kanon-bootstrap\`; paste the snippet above to wire it by hand.`,
    );
  }
  if (promotedSkills.length > 0) {
    closing.push(`Promoted ${promotedSkills.join(", ")} into the canonical skills folder.`);
  }
  if (backupFiles.length > 0) {
    closing.push(
      `Backed up ${backupFiles.join(", ")}. Review and remove the *.kanon.bak backup(s) once nothing else needs them (they are not gitignored).`,
    );
  }
  if (hadUnresolvedConflicts) {
    closing.push("Some conflicts were skipped and left untouched; re-run `kanon` to resolve them.");
  }
  if (agentFailed) {
    closing.push("One or more agent tasks failed validation; re-run `kanon` to resume only unfinished tasks.");
  }
  if (gateSkipped) {
    closing.push("Run `./check.sh` when ready to verify repository gates.");
  }
  if (closing.length === 0) {
    closing.push("All layers are complete and verified.");
  }

  ui.outro(closing.join(" "));
  if (hadUnresolvedConflicts) return 3;
  if (agentFailed || gateFailed) return 1;
  return 0;
}
