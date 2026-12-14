import pc from "picocolors";
import type { AgentPlanPayload } from "../core/agent-bridge.js";
import type { AutomatedRunSummary } from "../core/agent-runner.js";
import {
  PYRAMID_LAYER_NAMES,
  type ComponentDefinition,
  type KanonManifest,
  type PlannedOp,
  type PyramidLayer,
  type ReconciliationPlan,
} from "../core/types.js";

export function formatPlan(plan: ReconciliationPlan): string {
  const lines: string[] = [];
  const c = plan.counts;

  const summaryParts = [
    pc.green(`${c.create} create`),
    pc.cyan(`${c.upgrade} upgrade`),
    pc.blue(`${c.patch} patch`),
    pc.yellow(`${c.conflict} conflict`),
    pc.dim(`${c.noop} up-to-date`),
  ];
  if (c.queueAgent > 0) summaryParts.push(pc.magenta(`${c.queueAgent} agent-queued`));
  if (c.staleAgent > 0) summaryParts.push(pc.yellow(`${c.staleAgent} stale-agent`));

  lines.push(`${pc.bold("Plan summary:")} ${summaryParts.join(", ")}`);

  const visibleOps = plan.operations.filter((op) => op.kind !== "noop");
  if (visibleOps.length === 0) {
    lines.push(pc.green("Everything is already up to date. Zero mutations required."));
    return lines.join("\n");
  }

  lines.push("");
  for (const op of visibleOps) {
    lines.push(formatSingleOp(op));
  }

  return lines.join("\n");
}

function formatSingleOp(op: PlannedOp): string {
  switch (op.kind) {
    case "create":
      return `  ${pc.green("CREATE")}   ${op.path} ${pc.dim(`(${op.componentId}, ${op.ownership})`)}`;
    case "upgrade":
      return `  ${pc.cyan("UPGRADE")}  ${op.path} ${pc.dim(`(${op.componentId}, managed preset updated)`)}`;
    case "patch-json":
      return `  ${pc.blue("PATCH")}    ${op.path} ${pc.dim(`(${op.componentId}: ${op.changedKeys.join(", ")})`)}`;
    case "patch-marker":
      return `  ${pc.blue("PATCH")}    ${op.path} ${pc.dim(`(${op.componentId}, block: ${op.markerId})`)}`;
    case "local-drift":
      return `  ${pc.yellow("DRIFT")}    ${op.path} ${pc.dim(`(${op.componentId}, modified locally; skipped)`)}`;
    case "conflict":
      return `  ${pc.red("CONFLICT")} ${op.path} ${pc.dim(`(${op.componentId}, both local file and preset changed)`)}`;
    case "install-packages": {
      const names = [...op.devPackages, ...op.prodPackages].map((p) => p.name);
      return `  ${pc.blue("INSTALL")}  ${op.packageManager}: ${names.join(", ")}`;
    }
    case "mirror-skills":
      return `  ${pc.blue("MIRROR")}   ${op.canonicalDir} -> ${op.mirrors.join(", ")} (${op.skillNames.length} skills, ${op.strategy})`;
    case "queue-agent":
      return `  ${pc.magenta("AGENT")}    ${op.componentId}: queue /${op.skill} (${op.reason})`;
    case "flag-stale-agent":
      return `  ${pc.yellow("STALE")}    ${op.componentId}: ${op.commitsBehind} commits since ${op.syncCommit.slice(0, 7)} (run /${op.maintainSkill})`;
    case "noop":
      return `  ${pc.dim("NOOP")}     ${op.path}`;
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

      let badge = pc.green("installed");
      if (pending !== undefined) {
        badge = pc.magenta(`pending bootstrap (/${pending.skill})`);
      } else if (stale !== undefined) {
        badge = pc.yellow(
          `stale (${stale.commitsBehind ?? 0} commits since ${(stale.syncCommit ?? "").slice(0, 7)}, run /${stale.skill})`,
        );
      } else if (installed.agentTask?.syncCommit !== undefined) {
        badge = pc.green(`in sync (${installed.agentTask.syncCommit.slice(0, 7)})`);
      }

      lines.push(`  ${pc.green("[+]")} ${def.id} ${pc.dim(`v${installed.version}`)}  ${badge}`);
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
  const lines: string[] = [pc.bold(`Automated Hybrid phase (runner: ${summary.runner})`)];
  if (summary.outcomes.length === 0) {
    lines.push(pc.green("  All Hybrid tasks already completed and in sync."));
    return lines.join("\n");
  }
  for (const outcome of summary.outcomes) {
    if (outcome.status === "completed") {
      const sha = outcome.syncCommit !== undefined ? ` (${outcome.syncCommit.slice(0, 7)})` : "";
      lines.push(
        `  ${pc.green("DONE")}  ${outcome.componentId} via /${outcome.skill}${sha}` +
          (outcome.attempts > 1 ? pc.dim(` [attempt ${outcome.attempts}]`) : ""),
      );
    } else {
      lines.push(
        `  ${pc.red("FAIL")}  ${outcome.componentId} via /${outcome.skill}: ${outcome.errors.join("; ")}`,
      );
    }
  }
  return lines.join("\n");
}
