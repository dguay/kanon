import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildAgentPlan,
  completeAgentTask,
  validateMergeTarget,
  type AgentTaskItem,
} from "./agent-bridge.js";
import { validateAdoptionAudit } from "./hybrid-adoption.js";
import { loadManifest } from "./manifest.js";
import type { AgentRunnerId, ComponentId, MergeReferenceSyntax, RepoFacts, StaticConfigMergeSpec } from "./types.js";

export type ExecutableAgentRunner = Exclude<AgentRunnerId, "manual">;

export const EXECUTABLE_AGENT_RUNNERS: readonly ExecutableAgentRunner[] = [
  "claude",
  "codex",
  "opencode",
  "copilot",
];

export interface DetectedAgentRunner {
  readonly id: ExecutableAgentRunner;
  readonly available: boolean;
  readonly version: string | undefined;
}

export interface AgentSpawnSpec {
  readonly runner: ExecutableAgentRunner;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly prompt: string;
  readonly model?: string;
}

export interface AgentRunOutput {
  readonly exitCode: number;
  readonly errorMessage?: string;
}

export interface ArtifactValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

export interface AutomatedTaskOutcome {
  readonly componentId: ComponentId;
  readonly kind: "pending" | "stale";
  readonly type: AgentTaskItem["type"];
  readonly skill: string;
  readonly status: "completed" | "failed";
  readonly attempts: number;
  readonly syncCommit?: string;
  readonly errors: readonly string[];
}

export interface AutomatedRunSummary {
  readonly runner: ExecutableAgentRunner;
  readonly outcomes: readonly AutomatedTaskOutcome[];
  readonly allSucceeded: boolean;
}

const DRAFT_STUB_MARKERS = [
  "Pending /kanon-bootstrap",
  "(Pending Bootstrap)",
  "Pending `/kanon-bootstrap`",
  "<!-- Add terms as decisions crystallise using the domain-modeling discipline. -->",
] as const;

export function detectAgentRunners(): readonly DetectedAgentRunner[] {
  return EXECUTABLE_AGENT_RUNNERS.map((id) => {
    try {
      const out = execFileSync(id, ["--version"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
        .trim()
        .split("\n")[0];
      return { id, available: true, version: out && out.length > 0 ? out : "installed" };
    } catch {
      return { id, available: false, version: undefined };
    }
  });
}

export function pickDefaultAgentRunner(
  detected: readonly DetectedAgentRunner[],
): AgentRunnerId {
  const firstAvailable = detected.find((entry) => entry.available);
  return firstAvailable?.id ?? "manual";
}

export function isAgentRunnerId(value: string): value is AgentRunnerId {
  return (
    value === "manual" ||
    EXECUTABLE_AGENT_RUNNERS.some((runner) => runner === value)
  );
}

export function isExecutableAgentRunner(value: AgentRunnerId): value is ExecutableAgentRunner {
  return value !== "manual";
}

export function buildAgentCommand(
  runner: ExecutableAgentRunner,
  prompt: string,
  cwd: string,
  model?: string,
): AgentSpawnSpec {
  switch (runner) {
    case "claude":
      return {
        runner,
        command: "claude",
        args: [
          "-p",
          "--permission-mode",
          "auto",
          "--no-session-persistence",
          ...(model !== undefined ? ["--model", model] : []),
          prompt,
        ],
        cwd,
        prompt,
        ...(model !== undefined ? { model } : {}),
      };

    case "codex":
      return {
        runner,
        command: "codex",
        args: [
          "exec",
          "--sandbox",
          "workspace-write",
          "--approve-for-me",
          "--ephemeral",
          "-C",
          cwd,
          ...(model !== undefined ? ["--model", model] : []),
          prompt,
        ],
        cwd,
        prompt,
        ...(model !== undefined ? { model } : {}),
      };

    case "opencode":
      return {
        runner,
        command: "opencode",
        args: [
          "run",
          ...(model !== undefined ? ["--model", model] : []),
          prompt,
        ],
        cwd,
        prompt,
        ...(model !== undefined ? { model } : {}),
      };

    case "copilot":
      return {
        runner,
        command: "copilot",
        args: ["-p", prompt],
        cwd,
        prompt,
        ...(model !== undefined ? { model } : {}),
      };

    default: {
      const _exhaustive: never = runner;
      return _exhaustive;
    }
  }
}

function retrySection(retryErrors: readonly string[] | undefined): readonly string[] {
  if (retryErrors === undefined || retryErrors.length === 0) {
    return [];
  }
  return [
    "",
    "## Previous Attempt Failed Deterministic Validation (Fix All Issues Below)",
    ...retryErrors.map((e) => `- ${e}`),
  ];
}

const MERGE_RULE_BY_SYNTAX: Readonly<Record<MergeReferenceSyntax, string>> = {
  js: "Import or extend every required preset",
  shell: "Invoke every required preset script as a command (it must keep running on every gate run)",
  yaml: "List every required preset path as a value (for example a `ruleDirs` entry)",
  "package-script":
    "Point package.json `scripts.check` to run every required gate script, and move any extra steps from the old `scripts.check` (such as `build`) into `check.sh` below `./.kanon/run-gate.sh`",
};

const SNIPPET_FENCE_BY_SYNTAX: Readonly<Record<MergeReferenceSyntax, string>> = {
  js: "js",
  shell: "sh",
  yaml: "yaml",
  "package-script": "jsonc",
};

/** Focused prompt for a static-config merge task: edit existing config(s) to wire kanon's preset(s) in. */
function buildMergePrompt(
  facts: RepoFacts,
  task: AgentTaskItem,
  merge: StaticConfigMergeSpec,
  retryErrors: readonly string[] | undefined,
): string {
  const refs = merge.references.map((ref) => `"${ref}"`).join(", ");
  const extras = merge.extraTargets ?? [];
  const allTargets = [merge.target, ...extras.map((extra) => extra.target)];
  const targetLine =
    extras.length === 0
      ? `- The only file you may edit: ${merge.target}`
      : `- Files you may edit: ${allTargets.join(", ")}`;
  const extraRules = extras.map((extra, index) => {
    const extraRefs = extra.references.map((ref) => `"${ref}"`).join(", ");
    return `${index + 3}. In ${extra.target}: ${MERGE_RULE_BY_SYNTAX[extra.syntax ?? "js"]} using exactly ${extraRefs}; kanon validates this deterministically.`;
  });
  const baseRuleOffset = extras.length;
  return [
    `You are executing an automated kanon static-config merge task for repository "${facts.packageName}".`,
    "",
    "## Task Specification",
    `- Component: ${task.componentId}`,
    "- Mode: static-config merge (wire kanon preset into an existing config)",
    `- Goal: ${task.summary}`,
    `- Proof standard: ${task.proofStandard}`,
    targetLine,
    `- Required preset module specifier(s), verbatim: ${refs}`,
    "",
    "## Strict Rules",
    extras.length === 0
      ? `1. Edit ${merge.target} in place. Do not create a second config file, and do not delete or rename ${merge.target}.`
      : `1. Edit ${allTargets.join(" and ")} in place. Do not create duplicate config files, and do not delete or rename them.`,
    `2. ${MERGE_RULE_BY_SYNTAX[merge.syntax ?? "js"]} using exactly ${refs}; kanon validates this deterministically.`,
    ...extraRules,
    `${3 + baseRuleOffset}. Apply the kanon preset(s) first and keep every existing repo rule, plugin, ignore, and override after them, unchanged.`,
    `${4 + baseRuleOffset}. Do not edit the managed .kanon/ preset files; they are owned and upgraded by kanon.`,
    `${5 + baseRuleOffset}. Do NOT edit .kanon.json directly; kanon validates your edit and stamps .kanon.json automatically after you finish.`,
    "",
    "## Reference Snippet (adapt to the existing config's structure)",
    `\`\`\`${SNIPPET_FENCE_BY_SYNTAX[merge.syntax ?? "js"]}`,
    merge.snippet.trimEnd(),
    "```",
    ...retrySection(retryErrors),
  ].join("\n");
}

export function buildTaskPrompt(
  rootDir: string,
  facts: RepoFacts,
  task: AgentTaskItem,
  retryErrors?: readonly string[],
): string {
  if (task.merge !== undefined) {
    return buildMergePrompt(facts, task, task.merge, retryErrors);
  }

  const absSkillPath = resolve(rootDir, task.skillPath);
  const skillText = existsSync(absSkillPath)
    ? readFileSync(absSkillPath, "utf8").trim()
    : `Skill file not found at ${task.skillPath}; apply standard ${task.skill} methodology directly against this repository.`;

  const scripts = Object.entries(facts.packageJson?.scripts ?? {})
    .map(([k, v]) => `  - ${k}: ${v}`)
    .join("\n");

  const adoption = task.adoption;
  const mode =
    task.kind === "stale"
      ? `maintenance sync (${task.commitsBehind ?? 0} commits behind ${task.syncCommit ?? "unknown"})`
      : adoption?.resolution === "audit"
        ? "audit & upgrade existing artifact(s) in place"
        : "initial generation";
  const adoptionLines: string[] =
    adoption === undefined
      ? []
      : [
          `- Existing artifact(s) bound to this Component, names preserved verbatim (never rename them): ${adoption.names.join(", ")}`,
          ...(adoption.resolution === "audit" && (adoption.requiredSections ?? []).length > 0
            ? [`- Every SKILL.md must keep its existing content and gain these section headings: ${(adoption.requiredSections ?? []).join(", ")}`]
            : []),
        ];
  const adoptionRules: string[] =
    adoption === undefined
      ? []
      : [
          "6. These artifacts already existed before kanon: edit them in place, preserve every existing instruction, command, and piece of domain knowledge, and never replace them with a fresh template.",
        ];

  const sections: string[] = [
    `You are executing an automated kanon Hybrid setup task for repository "${facts.packageName}".`,
    "",
    "## Task Specification",
    `- Component: ${task.componentId}`,
    `- Mode: ${mode}`,
    ...adoptionLines,
    `- Goal: ${task.summary}`,
    `- Proof standard: ${task.proofStandard}`,
    `- Target files you must author or update: ${task.expectedPaths.join(", ")}`,
    `- Covered source globs: ${task.coveredPaths.join(", ")}`,
    "",
    "## Repository Context",
    `- Stack: ${facts.stacks.join(", ")} (frameworks: ${facts.frameworks.join(", ")})`,
    `- Package manager: ${facts.packageManager}`,
    ...(scripts.length > 0 ? ["- Known package.json scripts:", scripts] : []),
    "",
    "## Strict Rules",
    "1. Inspect real files and commands in this repository; leave zero placeholders or draft stubs.",
    "2. Replace any 'Pending /kanon-bootstrap' or '(Pending Bootstrap)' stub text completely.",
    "3. Every SKILL.md file you write must start with valid YAML frontmatter containing name and description.",
    "4. Prove your artifact works end-to-end per the proof standard before exiting.",
    "5. Do NOT edit .kanon.json directly; kanon validates your outputs and stamps .kanon.json automatically after you finish.",
    ...adoptionRules,
    "",
    `## Methodology (${task.skill})`,
    skillText,
  ];

  sections.push(...retrySection(retryErrors));

  return sections.join("\n");
}

export function validateTaskArtifacts(
  rootDir: string,
  task: AgentTaskItem,
): ArtifactValidationResult {
  if (task.merge !== undefined) {
    return validateMergeTarget(rootDir, task.merge);
  }

  const errors: string[] = [];

  for (const relPath of task.expectedPaths) {
    const absPath = resolve(rootDir, relPath);
    if (!existsSync(absPath)) {
      errors.push(`Expected file is missing: ${relPath}`);
      continue;
    }

    const content = readFileSync(absPath, "utf8");
    if (content.trim().length < 40) {
      errors.push(`Expected file looks empty or incomplete (<40 chars): ${relPath}`);
      continue;
    }

    for (const marker of DRAFT_STUB_MARKERS) {
      if (content.includes(marker)) {
        errors.push(`File still contains unreplaced draft stub marker ("${marker}"): ${relPath}`);
      }
    }

    if (relPath.endsWith("SKILL.md")) {
      const hasFrontmatter = /^---\r?\n[\s\S]*?\r?\n---/.test(content);
      if (!hasFrontmatter) {
        errors.push(`SKILL.md is missing valid YAML frontmatter: ${relPath}`);
      } else {
        if (!/^name:\s+\S+/m.test(content)) {
          errors.push(`SKILL.md frontmatter missing "name": ${relPath}`);
        }
        if (!/^description:\s+\S+/m.test(content)) {
          errors.push(`SKILL.md frontmatter missing "description": ${relPath}`);
        }
      }
    }
  }

  if (task.adoption !== undefined) {
    const audit = validateAdoptionAudit(rootDir, task.expectedPaths, task.adoption);
    errors.push(...audit.errors.filter((error) => !error.startsWith("Expected file is missing")));
  }

  return {
    ok: errors.length === 0,
    errors,
  };
}

export function spawnAgentProcess(spec: AgentSpawnSpec): Promise<AgentRunOutput> {
  return new Promise((resolvePromise) => {
    const child = spawn(spec.command, [...spec.args], {
      cwd: spec.cwd,
      stdio: "inherit",
    });

    child.on("error", (err) => {
      resolvePromise({ exitCode: 1, errorMessage: err.message });
    });

    child.on("close", (code) => {
      resolvePromise({ exitCode: code ?? 1 });
    });
  });
}

export interface RunAutomatedTasksOptions {
  readonly rootDir: string;
  readonly facts: RepoFacts;
  readonly runner: ExecutableAgentRunner;
  readonly model?: string;
  readonly includeStale?: boolean;
  readonly only?: readonly ComponentId[];
  readonly maxRetries?: number;
  readonly spawnAgent?: (spec: AgentSpawnSpec) => Promise<AgentRunOutput>;
  readonly onTaskStart?: (task: AgentTaskItem, attempt: number, maxAttempts: number) => void;
  readonly onTaskResult?: (outcome: AutomatedTaskOutcome) => void;
}

export async function runAutomatedAgentTasks(
  options: RunAutomatedTasksOptions,
): Promise<AutomatedRunSummary> {
  const manifest = loadManifest(options.rootDir);
  if (manifest === undefined) {
    throw new Error("No .kanon.json manifest found in this repository.");
  }

  const plan = buildAgentPlan(options.rootDir, manifest);
  const candidates: AgentTaskItem[] = [
    ...plan.pending,
    ...(options.includeStale === true ? plan.stale : []),
  ];

  const onlySet = options.only !== undefined && options.only.length > 0 ? new Set(options.only) : undefined;
  const tasks = onlySet === undefined ? candidates : candidates.filter((t) => onlySet.has(t.componentId));

  const spawner = options.spawnAgent ?? spawnAgentProcess;
  const maxRetries = options.maxRetries ?? 1;
  const maxAttempts = maxRetries + 1;
  const outcomes: AutomatedTaskOutcome[] = [];

  for (const task of tasks) {
    let lastErrors: readonly string[] = [];
    let completed = false;
    let attempts = 0;
    let stampedCommit: string | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      attempts = attempt;
      options.onTaskStart?.(task, attempt, maxAttempts);

      const prompt = buildTaskPrompt(
        options.rootDir,
        options.facts,
        task,
        attempt > 1 ? lastErrors : undefined,
      );
      const spec = buildAgentCommand(options.runner, prompt, options.rootDir, options.model);
      const runResult = await spawner(spec);

      if (runResult.exitCode !== 0) {
        lastErrors = [
          runResult.errorMessage ?? `${options.runner} exited with non-zero status ${runResult.exitCode}`,
        ];
        continue;
      }

      const validation = validateTaskArtifacts(options.rootDir, task);
      if (!validation.ok) {
        lastErrors = validation.errors;
        continue;
      }

      const done = completeAgentTask({
        rootDir: options.rootDir,
        componentId: task.componentId,
        coveredPaths: task.coveredPaths,
        note: `Automated by kanon (${options.runner}${options.model !== undefined ? `:${options.model}` : ""})`,
      });
      stampedCommit = done.syncCommit;
      completed = true;
      lastErrors = [];
      break;
    }

    const outcome: AutomatedTaskOutcome = {
      componentId: task.componentId,
      kind: task.kind,
      type: task.type,
      skill: task.skill,
      status: completed ? "completed" : "failed",
      attempts,
      ...(stampedCommit !== undefined ? { syncCommit: stampedCommit } : {}),
      errors: lastErrors,
    };
    outcomes.push(outcome);
    options.onTaskResult?.(outcome);
  }

  return {
    runner: options.runner,
    outcomes,
    allSucceeded: outcomes.every((o) => o.status === "completed"),
  };
}
