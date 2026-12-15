import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateAdoptionAudit } from "./hybrid-adoption.js";
import { countCommitsSince, getGitHead, loadManifest, saveManifest } from "./manifest.js";
import { validateStaticConfigMerge } from "./static-config-merge.js";
import {
  COMPONENT_IDS,
  type ComponentId,
  type HybridAdoptionSpec,
  type KanonManifest,
  type StaticConfigMergeSpec,
} from "./types.js";

export interface AgentTaskItem {
  readonly componentId: ComponentId;
  readonly kind: "pending" | "stale";
  /** `hybrid`: author a repo-specific artifact; `static-config-merge`: wire a `.kanon/...` preset into an existing config. */
  readonly type: "hybrid" | "static-config-merge";
  readonly merge?: StaticConfigMergeSpec;
  /** Existing Hybrid artifacts bound to the Component (Adopt as-is or Audit & upgrade), names verbatim. */
  readonly adoption?: HybridAdoptionSpec;
  readonly skill: string;
  readonly skillPath: string;
  readonly summary: string;
  readonly proofStandard: string;
  readonly expectedPaths: readonly string[];
  readonly coveredPaths: readonly string[];
  readonly commitsBehind?: number;
  readonly syncCommit?: string;
  readonly completeCommand: string;
}

export interface AgentPlanPayload {
  readonly rootDir: string;
  readonly canonicalSkillsDir: string;
  readonly pending: readonly AgentTaskItem[];
  readonly stale: readonly AgentTaskItem[];
  readonly completed: readonly ComponentId[];
}

export function buildAgentPlan(rootDir: string, manifest: KanonManifest): AgentPlanPayload {
  const pending: AgentTaskItem[] = [];
  const stale: AgentTaskItem[] = [];
  const completed: ComponentId[] = [];

  for (const id of COMPONENT_IDS) {
    const rec = manifest.components[id];
    const task = rec?.agentTask;
    if (task === undefined) {
      continue;
    }

    const coveredFlags = task.coveredPaths.map((p) => `--covered "${p}"`).join(" ");
    const completeCommand =
      coveredFlags.length > 0
        ? `kanon agent-plan --complete ${id} ${coveredFlags}`
        : `kanon agent-plan --complete ${id}`;

    const typing: Pick<AgentTaskItem, "type" | "merge" | "adoption"> =
      task.merge !== undefined
        ? { type: "static-config-merge", merge: task.merge }
        : { type: "hybrid", ...(task.adoption !== undefined ? { adoption: task.adoption } : {}) };

    if (task.status === "pending") {
      pending.push({
        componentId: id,
        kind: "pending",
        ...typing,
        skill: task.generatorSkill,
        skillPath: `${manifest.skills.canonicalDir}/${task.generatorSkill}/SKILL.md`,
        summary: task.summary,
        proofStandard: task.proofStandard,
        expectedPaths: task.expectedPaths,
        coveredPaths: task.coveredPaths,
        completeCommand,
      });
      continue;
    }

    completed.push(id);

    if (task.syncCommit !== undefined && task.maintainSkill !== undefined) {
      const commitsBehind = countCommitsSince(rootDir, task.syncCommit, task.coveredPaths);
      if (commitsBehind > 0) {
        stale.push({
          componentId: id,
          kind: "stale",
          ...typing,
          skill: task.maintainSkill,
          skillPath: `${manifest.skills.canonicalDir}/${task.maintainSkill}/SKILL.md`,
          summary: `Sync ${id} after ${commitsBehind} commits touching covered paths`,
          proofStandard: task.proofStandard,
          expectedPaths: task.expectedPaths,
          coveredPaths: task.coveredPaths,
          commitsBehind,
          syncCommit: task.syncCommit,
          completeCommand,
        });
      }
    }
  }

  return {
    rootDir,
    canonicalSkillsDir: manifest.skills.canonicalDir,
    pending,
    stale,
    completed,
  };
}

export interface CompleteAgentTaskOptions {
  readonly rootDir: string;
  readonly componentId: ComponentId;
  readonly coveredPaths?: readonly string[];
  readonly note?: string;
  readonly skipPathCheck?: boolean;
}

export interface CompleteAgentTaskResult {
  readonly componentId: ComponentId;
  readonly syncCommit: string | undefined;
  readonly coveredPaths: readonly string[];
  readonly verifiedPaths: readonly string[];
}

export function completeAgentTask(options: CompleteAgentTaskOptions): CompleteAgentTaskResult {
  const manifest = loadManifest(options.rootDir);
  if (manifest === undefined) {
    throw new Error("No .kanon.json manifest found in this repository. Run `kanon` first.");
  }

  const component = manifest.components[options.componentId];
  if (component === undefined || component.agentTask === undefined) {
    throw new Error(`Component "${options.componentId}" has no Hybrid agent task in .kanon.json.`);
  }

  const task = component.agentTask;
  const missingPaths: string[] = [];
  if (options.skipPathCheck !== true) {
    for (const relPath of task.expectedPaths) {
      if (!existsSync(resolve(options.rootDir, relPath))) {
        missingPaths.push(relPath);
      }
    }
  }

  if (missingPaths.length > 0) {
    throw new Error(
      `Cannot complete "${options.componentId}": expected artifact path(s) missing: ${missingPaths.join(", ")}`,
    );
  }

  if (task.merge !== undefined && options.skipPathCheck !== true) {
    const validation = validateMergeTarget(options.rootDir, task.merge);
    if (!validation.ok) {
      throw new Error(`Cannot complete "${options.componentId}": ${validation.errors.join("; ")}`);
    }
  }

  if (task.adoption !== undefined && options.skipPathCheck !== true) {
    const audit = validateAdoptionAudit(options.rootDir, task.expectedPaths, task.adoption);
    if (!audit.ok) {
      throw new Error(`Cannot complete "${options.componentId}": ${audit.errors.join("; ")}`);
    }
  }

  const syncCommit = getGitHead(options.rootDir);
  const coveredPaths =
    options.coveredPaths !== undefined && options.coveredPaths.length > 0
      ? options.coveredPaths
      : task.coveredPaths;

  const updatedManifest: KanonManifest = {
    ...manifest,
    components: {
      ...manifest.components,
      [options.componentId]: {
        ...component,
        agentTask: {
          ...task,
          status: "completed",
          coveredPaths,
          completedAt: new Date().toISOString(),
          ...(syncCommit !== undefined ? { syncCommit } : {}),
          ...(options.note !== undefined ? { note: options.note } : {}),
        },
      },
    },
  };

  saveManifest(options.rootDir, updatedManifest);

  return {
    componentId: options.componentId,
    syncCommit,
    coveredPaths,
    verifiedPaths: task.expectedPaths,
  };
}

function readTargetFile(rootDir: string, target: string): string | undefined {
  const abs = resolve(rootDir, target);
  return existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
}

/** Deterministic check that every static-config merge target on disk references its expected `.kanon/...` preset(s). */
export function validateMergeTarget(
  rootDir: string,
  merge: StaticConfigMergeSpec,
): { readonly ok: boolean; readonly errors: readonly string[] } {
  const targets = [merge, ...(merge.extraTargets ?? [])];
  const errors: string[] = [];
  for (const item of targets) {
    const check = validateStaticConfigMerge(readTargetFile(rootDir, item.target), item);
    errors.push(...check.errors);
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Pending static-config merge tasks whose target config already references the expected preset(s), e.g. because the
 * user pasted the snippet by hand. Read-only.
 */
export function findWiredMergeTasks(rootDir: string, manifest: KanonManifest): readonly ComponentId[] {
  return COMPONENT_IDS.filter((id) => {
    const task = manifest.components[id]?.agentTask;
    return task?.status === "pending" && task.merge !== undefined && validateMergeTarget(rootDir, task.merge).ok;
  });
}

/**
 * Stamps every already-wired pending merge task completed through the Manifest bridge, with no agent run and no prompt.
 * Writes `.kanon.json` only when at least one task is completed.
 */
export function autoCompleteWiredMergeTasks(rootDir: string): readonly ComponentId[] {
  const manifest = loadManifest(rootDir);
  if (manifest === undefined) {
    return [];
  }
  const wired = findWiredMergeTasks(rootDir, manifest);
  for (const componentId of wired) {
    completeAgentTask({ rootDir, componentId, note: "Wiring detected in existing config by kanon" });
  }
  return wired;
}
