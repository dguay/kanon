import pc from "picocolors";
import type { AgentPlanPayload, AgentTaskItem } from "../core/agent-bridge.js";
import type { AutomatedRunSummary } from "../core/agent-runner.js";
import {
  MANIFEST_FILENAME,
  PYRAMID_LAYER_NAMES,
  SKILL_MIRROR_TOOL,
  type AgentRunnerId,
  type ComponentDefinition,
  type KanonManifest,
  type PlannedOp,
  type PyramidLayer,
  type ReconciliationPlan,
} from "../core/types.js";

interface FormatPlanOptions {
  readonly agentRunner?: AgentRunnerId;
  readonly includeStale?: boolean;
  readonly skipInstall?: boolean;
}

export function formatPlan(plan: ReconciliationPlan, opts: FormatPlanOptions = {}): string {
  const lines: string[] = [];
  const c = plan.counts;

  lines.push(`${pc.bold("Target repo:")} ${plan.rootDir}`);

  const summaryParts = [
    pc.green(`${c.create} create`),
    pc.cyan(`${c.upgrade} upgrade`),
    pc.blue(`${c.patch} patch`),
    ...(c.conflict > 0 ? [pc.red(`${c.conflict} conflict`)] : []),
    ...(c.adopt > 0 ? [pc.magenta(`${c.adopt} adopt`)] : []),
    ...(c.replace > 0 ? [pc.yellow(`${c.replace} replace`)] : []),
    ...(c.promote > 0 ? [pc.magenta(`${c.promote} promote`)] : []),
    ...(c.mirrorConflict > 0 ? [pc.red(`${c.mirrorConflict} mirror conflict`)] : []),
    ...(c.localDrift > 0 ? [pc.yellow(`${c.localDrift} local drift`)] : []),
    pc.dim(`${c.noop} up-to-date`),
  ];
  lines.push(`${pc.bold("Summary:")} ${summaryParts.join(", ")}`);

  const fileOps = plan.operations.filter(
    (op): op is Extract<
      PlannedOp,
      { kind: "create" | "upgrade" | "patch-json" | "patch-marker" | "conflict" | "local-drift" }
    > =>
      op.kind === "create" ||
      op.kind === "upgrade" ||
      op.kind === "patch-json" ||
      op.kind === "patch-marker" ||
      op.kind === "conflict" ||
      op.kind === "local-drift",
  );

  const brownfieldOps = plan.operations.filter(
    (op): op is Extract<PlannedOp, { kind: "adopt" | "replace" }> =>
      (op.kind === "adopt" || op.kind === "replace") && op.tool !== SKILL_MIRROR_TOOL,
  );

  const mirrorConflictOps = plan.operations.filter(
    (op): op is MirrorConflictOp =>
      op.kind === "mirror-conflict" ||
      op.kind === "promote-skill" ||
      ((op.kind === "adopt" || op.kind === "replace") && op.tool === SKILL_MIRROR_TOOL),
  );

  const pkgOps = plan.operations.filter(
    (op): op is Extract<PlannedOp, { kind: "install-packages" }> => op.kind === "install-packages",
  );
  const mirrorOps = plan.operations.filter(
    (op): op is Extract<PlannedOp, { kind: "mirror-skills" }> => op.kind === "mirror-skills",
  );
  const allQueueOps = plan.operations.filter(
    (op): op is Extract<PlannedOp, { kind: "queue-agent" }> => op.kind === "queue-agent",
  );
  const queueOps = allQueueOps.filter((op) => op.task.merge === undefined);
  const mergeOps = allQueueOps.filter((op) => op.task.merge !== undefined);
  const staleOps = plan.operations.filter(
    (op): op is Extract<PlannedOp, { kind: "flag-stale-agent" }> => op.kind === "flag-stale-agent",
  );

  const hasAnyWork =
    brownfieldOps.length > 0 ||
    mirrorConflictOps.length > 0 ||
    fileOps.length > 0 ||
    pkgOps.length > 0 ||
    mirrorOps.length > 0 ||
    allQueueOps.length > 0 ||
    staleOps.length > 0;

  if (!hasAnyWork) {
    lines.push(pc.green("Everything is already up to date. Nothing will be written."));
    return lines.join("\n");
  }

  // 0. Existing repository configs kanon adopts or moves aside (brownfield)
  if (brownfieldOps.length > 0) {
    lines.push("");
    lines.push(pc.bold("Existing configs (path):"));
    for (const op of brownfieldOps) {
      lines.push(formatBrownfieldOp(op));
    }
    if (fileOps.length === 0) {
      lines.push(`  ${pc.blue("MANIFEST")} ${MANIFEST_FILENAME} ${pc.dim("(records adoption state)")}`);
    }
  }

  // 0b. Pre-existing entries at skill mirror targets (never touched without an explicit resolution)
  if (mirrorConflictOps.length > 0) {
    lines.push("");
    lines.push(pc.bold("Existing skill mirror entries (path):"));
    for (const op of mirrorConflictOps) {
      lines.push(formatMirrorConflictOp(op));
    }
  }

  // 1. Files and exact destination paths
  if (fileOps.length > 0) {
    lines.push("");
    lines.push(pc.bold("Files to write or update (path):"));
    for (const op of fileOps) {
      lines.push(formatFileOp(op));
    }
    lines.push(`  ${pc.blue("MANIFEST")} ${MANIFEST_FILENAME} ${pc.dim("(kanon state & file hashes)")}`);
  }

  // 2. Linked skill folders with exact target paths
  if (mirrorOps.length > 0) {
    lines.push("");
    lines.push(pc.bold("Skill folder links (path):"));
    for (const op of mirrorOps) {
      const excluded = new Set(op.excluded);
      for (const mirrorDir of op.mirrors) {
        for (const skillName of op.skillNames) {
          if (excluded.has(`${mirrorDir}/${skillName}`)) continue;
          lines.push(
            `  ${pc.blue(op.strategy.toUpperCase().padEnd(8))} ${mirrorDir}/${skillName} -> ${op.canonicalDir}/${skillName}`,
          );
        }
      }
    }
  }

  // 3. Packages to install into package.json
  if (pkgOps.length > 0) {
    lines.push("");
    const skipNote = opts.skipInstall === true ? pc.dim(" (skipped via --skip-install)") : "";
    lines.push(`${pc.bold("Packages (package.json):")}${skipNote}`);
    for (const op of pkgOps) {
      for (const pkg of op.devPackages) {
        lines.push(`  ${pc.blue("DEVDEP")}   ${pkg.name}@${pkg.version} ${pc.dim(`(${op.packageManager})`)}`);
      }
      for (const pkg of op.prodPackages) {
        lines.push(`  ${pc.blue("DEP")}      ${pkg.name}@${pkg.version} ${pc.dim(`(${op.packageManager})`)}`);
      }
    }
  }

  const runnerLabel =
    opts.agentRunner !== undefined && opts.agentRunner !== "manual"
      ? `will run via ${opts.agentRunner}`
      : "queued for /kanon-bootstrap";

  // 4. Existing configs that must import/extend kanon presets (static-config merge Agent Tasks)
  if (mergeOps.length > 0) {
    lines.push("");
    lines.push(`${pc.bold("Existing config wiring")} ${pc.dim(`(${runnerLabel})`)}:`);
    for (const op of mergeOps) {
      const merge = op.task.merge;
      if (merge === undefined) continue;
      lines.push(
        `  ${pc.magenta("MERGE   ")} ${merge.target} <- ${merge.references.join(", ")} ${pc.dim(`(${op.componentId}: existing config kept; wire presets in)`)}`,
      );
    }
  }

  // 5. Repo-specific skills to generate or sync with agent CLI
  if (queueOps.length > 0 || staleOps.length > 0) {
    lines.push("");
    lines.push(`${pc.bold("Repo-specific skills")} ${pc.dim(`(${runnerLabel})`)}:`);
    for (const op of queueOps) {
      const tag = op.task.adoption?.resolution === "audit" ? "UPGRADE " : "GENERATE";
      lines.push(
        `  ${pc.magenta(tag)} ${op.task.expectedPaths.join(", ")} ${pc.dim(`(${op.componentId} via /${op.skill})`)}`,
      );
    }
    for (const op of staleOps) {
      const actionTag = opts.includeStale === true ? pc.yellow("SYNC    ") : pc.yellow("OUTDATED");
      lines.push(
        `  ${actionTag} ${op.coveredPaths.join(", ")} ${pc.dim(`(${op.componentId}, +${op.commitsBehind} commits via /${op.maintainSkill})`)}`,
      );
    }
  }

  return lines.join("\n");
}

type MirrorConflictOp = Extract<PlannedOp, { kind: "mirror-conflict" | "promote-skill" | "adopt" | "replace" }>;

function formatMirrorConflictOp(op: MirrorConflictOp): string {
  switch (op.kind) {
    case "mirror-conflict": {
      const found = op.found === "symlink" ? `symlink to ${op.linkTarget ?? "?"}` : `existing ${op.found}`;
      return `  ${pc.red("CONFLICT")} ${op.path} ${pc.dim(`(${found}, not linked to ${op.canonicalPath}; left untouched until resolved: ${op.resolutions.join(" | ")})`)}`;
    }
    case "promote-skill":
      return `  ${pc.magenta("PROMOTE ")} ${op.path} -> ${op.canonicalPath} ${pc.dim("(moved into canonical skills, mirror linked back)")}`;
    case "adopt":
      return `  ${pc.magenta("KEEP    ")} ${op.path} ${pc.dim("(kept local; not linked)")}`;
    case "replace":
      return `  ${pc.yellow("REPLACE ")} ${op.path} -> ${op.backupPath} ${pc.dim("(moved aside, mirror linked to canonical skill)")}`;
    default: {
      const _exhaustive: never = op;
      return _exhaustive;
    }
  }
}

const ADOPT_REASON_TEXT: Readonly<Record<Extract<PlannedOp, { kind: "adopt" }>["reason"], string>> = {
  selected: "kept as-is; no kanon presets, packages, stubs, or regeneration",
  "major-mismatch": "kept as-is; older major than kanon preset, no presets or packages installed",
  "mirror-kept-local": "kept local; not linked",
  audit: "kept; queued for an in-place upgrade via maintain-*",
  "kept-alongside": "left untouched; a new kanon skill is created alongside",
};

function formatBrownfieldOp(op: Extract<PlannedOp, { kind: "adopt" | "replace" }>): string {
  switch (op.kind) {
    case "adopt": {
      const why = ADOPT_REASON_TEXT[op.reason];
      const tag = op.reason === "audit" ? "AUDIT   " : op.reason === "kept-alongside" ? "KEEP    " : "ADOPT   ";
      return `  ${pc.magenta(tag)} ${op.path} ${pc.dim(`(${op.componentId}, ${op.tool}: ${why})`)}`;
    }
    case "replace":
      return `  ${pc.yellow("REPLACE ")} ${op.path} -> ${op.backupPath} ${pc.dim(`(${op.componentId}, ${op.tool}: moved aside, kanon config scaffolded)`)}`;
    default: {
      const _exhaustive: never = op;
      return _exhaustive;
    }
  }
}

function formatFileOp(
  op: Extract<
    PlannedOp,
    { kind: "create" | "upgrade" | "patch-json" | "patch-marker" | "conflict" | "local-drift" }
  >,
): string {
  switch (op.kind) {
    case "create":
      return `  ${pc.green("CREATE  ")} ${op.path} ${pc.dim(`(${op.componentId}, ${op.ownership})`)}`;
    case "upgrade":
      return `  ${pc.cyan("UPGRADE ")} ${op.path} ${pc.dim(`(${op.componentId}, managed preset)`)}`;
    case "patch-json":
      return `  ${pc.blue("PATCH   ")} ${op.path} ${pc.dim(`(${op.componentId}: ${op.changedKeys.join(", ")})`)}`;
    case "patch-marker":
      return `  ${pc.blue("PATCH   ")} ${op.path} ${pc.dim(`(${op.componentId}, block: ${op.markerId})`)}`;
    case "local-drift":
      return `  ${pc.yellow("DRIFT   ")} ${op.path} ${pc.dim(`(${op.componentId}, edited locally; skipped)`)}`;
    case "conflict":
      return `  ${pc.red("CONFLICT")} ${op.path} ${pc.dim(`(${op.componentId}, edited locally & updated in kanon)`)}`;
    default: {
      const _exhaustive: never = op;
      return _exhaustive;
    }
  }
}

export function formatStatus(
  manifest: KanonManifest,
  registry: readonly ComponentDefinition[],
  agentPlan: AgentPlanPayload,
): string {
  const lines: string[] = [];
  const runnerNote = manifest.agent !== undefined ? `, agent: ${manifest.agent.runner}` : "";
  lines.push(
    `${pc.bold("Kanon status")} (v${manifest.kanonVersion}, stack: ${manifest.stack.languages.join(", ")}, skills: ${manifest.skills.canonicalDir} [${manifest.skills.mode}]${runnerNote})`,
  );

  const layers: readonly PyramidLayer[] = [1, 2, 3, 4, 5];
  for (const layer of layers) {
    lines.push("");
    lines.push(pc.bold(`L${layer} ${PYRAMID_LAYER_NAMES[layer]}`));
    const layerDefs = registry.filter((d) => d.layer === layer);
    for (const def of layerDefs) {
      const installed = manifest.components[def.id];
      if (installed === undefined) {
        lines.push(`  ${pc.dim("[-]")} ${pc.dim(def.id)}`);
        continue;
      }
      const pending = agentPlan.pending.find((t) => t.componentId === def.id);
      const stale = agentPlan.stale.find((t) => t.componentId === def.id);

      const merge = installed.agentTask?.merge;
      let badge = pc.green("installed");
      if (pending?.merge !== undefined) {
        badge = pc.magenta(
          `pending merge: wire ${pending.merge.references.join(", ")} into ${pending.merge.target} (/${pending.skill})`,
        );
      } else if (pending !== undefined) {
        badge = pc.magenta(`pending bootstrap (/${pending.skill})`);
      } else if (merge !== undefined) {
        badge = pc.green(`wired into ${merge.target}`);
      } else if (stale !== undefined) {
        badge = pc.yellow(
          `stale (${stale.commitsBehind ?? 0} commits since ${(stale.syncCommit ?? "").slice(0, 7)}, run /${stale.skill})`,
        );
      } else if (installed.agentTask?.syncCommit !== undefined) {
        badge = pc.green(`in sync (${installed.agentTask.syncCommit.slice(0, 7)})`);
      }

      const bound = installed.brownfield?.skills ?? [];
      const adoption = installed.agentTask?.adoption;
      const boundNote =
        bound.length > 0
          ? pc.dim(
              ` [${installed.brownfield?.resolution === "separate" ? "kept alongside" : installed.brownfield?.resolution === "audit" ? "audited" : "adopted"}: ${bound.map((skill) => `${skill.name} (${skill.path})`).join(", ")}]`,
            )
          : adoption !== undefined
            ? pc.dim(` [${adoption.resolution === "audit" ? "audited" : "adopted"}: ${adoption.names.join(", ")}]`)
            : "";
      lines.push(`  ${pc.green("[+]")} ${def.id} ${pc.dim(`v${installed.version}`)}  ${badge}${boundNote}`);
    }
  }

  return lines.join("\n");
}

export interface DoctorCheckResult {
  readonly name: string;
  readonly status: "green" | "yellow" | "red";
  readonly detail: string;
}

export function formatDoctorReport(checks: readonly DoctorCheckResult[]): string {
  const lines: string[] = [pc.bold("Kanon doctor")];
  for (const check of checks) {
    const tag =
      check.status === "green"
        ? pc.green("PASS")
        : check.status === "yellow"
          ? pc.yellow("WARN")
          : pc.red("FAIL");
    lines.push(`  ${tag}  ${check.name}: ${check.detail}`);
  }
  return lines.join("\n");
}

export function formatAutomatedSummary(summary: AutomatedRunSummary): string {
  const lines: string[] = [pc.bold(`Automated skill generation (runner: ${summary.runner})`)];
  if (summary.outcomes.length === 0) {
    lines.push(pc.green("  All repo-specific skills are already completed and in sync."));
    return lines.join("\n");
  }
  for (const outcome of summary.outcomes) {
    const via = outcome.type === "static-config-merge" ? "config merge" : `/${outcome.skill}`;
    if (outcome.status === "completed") {
      const sha = outcome.syncCommit !== undefined ? ` (${outcome.syncCommit.slice(0, 7)})` : "";
      lines.push(
        `  ${pc.green("DONE")}  ${outcome.componentId} via ${via}${sha}` +
          (outcome.attempts > 1 ? pc.dim(` [attempt ${outcome.attempts}]`) : ""),
      );
    } else {
      lines.push(
        `  ${pc.red("FAIL")}  ${outcome.componentId} via ${via}: ${outcome.errors.join("; ")}`,
      );
    }
  }
  return lines.join("\n");
}

/**
 * Copy-paste wiring instructions for pending static-config merge tasks. Kept free of color codes inside the snippet so
 * it can be pasted verbatim.
 */
export function formatMergeSnippets(items: readonly AgentTaskItem[]): string {
  const blocks: string[] = [];
  for (const item of items) {
    const merge = item.merge;
    if (merge === undefined) continue;
    blocks.push(
      [
        `${pc.bold(merge.target)} ${pc.dim(`(${item.componentId}: must reference ${merge.references.join(", ")})`)}`,
        "",
        merge.snippet.trimEnd(),
      ].join("\n"),
    );
  }
  blocks.push(
    "Paste the snippet yourself or run /kanon-bootstrap in your editor agent. " +
      "The next `kanon` run detects the reference and marks the task completed automatically.",
  );
  return blocks.join("\n\n");
}
