import { posix } from "node:path";
import { backupPathFor } from "./brownfield.js";
import {
  SKILL_MIRROR_TOOL,
  type ComponentId,
  type FileHash,
  type MirrorConflictRecord,
  type MirrorConflictResolution,
  type MirrorPathState,
  type PlannedOp,
  type SkillsConfig,
} from "./types.js";

type MirrorOp = Extract<PlannedOp, { kind: "mirror-conflict" | "promote-skill" | "adopt" | "replace" | "noop" }>;

interface MirrorConflictInput {
  readonly skills: SkillsConfig;
  /** Skill name -> owning Component, for every skill kanon will mirror. */
  readonly skillOwners: ReadonlyMap<string, ComponentId>;
  readonly readPathState: (relativePath: string) => MirrorPathState;
  readonly previous: Readonly<Record<string, MirrorConflictRecord>> | undefined;
  /** Explicit resolutions keyed by mirror target path (wizard answers). */
  readonly choices: ReadonlyMap<string, MirrorConflictResolution> | undefined;
}

interface MirrorConflictPlan {
  /** Operations to run before any file is written (promotion must precede canonical skill writes). */
  readonly operations: readonly MirrorOp[];
  /** Mirror target path -> canonical skill path whose contents arrive by promotion. */
  readonly promotions: ReadonlyMap<string, string>;
  readonly excluded: readonly string[];
  readonly ownedCopies: readonly { readonly path: string; readonly treeHash: FileHash }[];
  readonly records: Readonly<Record<string, MirrorConflictRecord>>;
}

function offeredResolutions(
  state: Exclude<MirrorPathState, { kind: "missing" }>,
  canonicalTaken: boolean,
): readonly MirrorConflictResolution[] {
  return state.kind === "directory" && !canonicalTaken ? ["promote", "adopt", "replace"] : ["adopt", "replace"];
}

/**
 * Pure mirror collision detection. A planned mirror target conflicts when it holds a real directory or file that is not
 * a byte-identical kanon copy of the canonical skill, or a symlink that does not point at the canonical skill. Only
 * targets for skills kanon manages are inspected; other entries in mirror folders are never looked at.
 */
export function planMirrorConflicts(input: MirrorConflictInput): MirrorConflictPlan {
  const operations: MirrorOp[] = [];
  const promotions = new Map<string, string>();
  const excluded: string[] = [];
  const ownedCopies: { path: string; treeHash: FileHash }[] = [];
  const records: Record<string, MirrorConflictRecord> = {};
  const promotedSkills = new Set<string>();
  const reservedPaths = new Set<string>();
  const canonicalDir = posix.normalize(input.skills.canonicalDir);
  const skillNames = [...input.skillOwners.keys()].sort((a, b) => a.localeCompare(b));

  const isFree = (path: string): boolean =>
    !reservedPaths.has(path) && input.readPathState(path).kind === "missing";

  for (const mirrorDir of input.skills.mirrors) {
    if (posix.normalize(mirrorDir) === canonicalDir) {
      continue;
    }
    const mirrorRootState = input.readPathState(mirrorDir);
    if (mirrorRootState.kind === "symlink" && mirrorRootState.resolvedPath === canonicalDir) {
      // The whole mirror folder already aliases the canonical directory: nothing to link.
      continue;
    }

    for (const skillName of skillNames) {
      const componentId = input.skillOwners.get(skillName);
      if (componentId === undefined) continue;
      const path = `${mirrorDir}/${skillName}`;
      const canonicalPath = `${canonicalDir}/${skillName}`;
      const prev = input.previous?.[path];
      const keepPrevious = (): void => {
        if (prev !== undefined && prev.resolution !== "adopt") {
          records[path] = prev;
        }
      };

      const state = input.readPathState(path);
      if (state.kind === "missing") {
        keepPrevious();
        continue;
      }
      if (state.kind === "symlink" && state.resolvedPath === canonicalPath) {
        keepPrevious();
        continue;
      }
      const canonicalState = input.readPathState(canonicalPath);
      if (
        state.kind === "directory" &&
        canonicalState.kind === "directory" &&
        canonicalState.treeHash === state.treeHash
      ) {
        ownedCopies.push({ path, treeHash: state.treeHash });
        keepPrevious();
        continue;
      }

      const resolutions = offeredResolutions(state, canonicalState.kind !== "missing" || promotedSkills.has(skillName));
      const defaultResolution: MirrorConflictResolution = resolutions.includes("promote") ? "promote" : "replace";
      const explicit = input.choices?.get(path);
      const requested = explicit ?? (prev?.resolution === "adopt" ? "adopt" : undefined);

      if (requested === undefined || !resolutions.includes(requested)) {
        operations.push({
          kind: "mirror-conflict",
          componentId,
          path,
          mirrorDir,
          skillName,
          canonicalPath,
          found: state.kind,
          ...(state.kind === "symlink" ? { linkTarget: state.target } : {}),
          resolutions,
          defaultResolution,
        });
        excluded.push(path);
        if (prev !== undefined) records[path] = prev;
        continue;
      }

      switch (requested) {
        case "promote":
          operations.push({ kind: "promote-skill", componentId, path, canonicalPath });
          promotions.set(path, canonicalPath);
          promotedSkills.add(skillName);
          records[path] = { resolution: "promote" };
          break;
        case "adopt":
          operations.push(
            explicit === undefined
              ? { kind: "noop", componentId, path, reason: "adopted" }
              : { kind: "adopt", componentId, path, tool: SKILL_MIRROR_TOOL, reason: "mirror-kept-local" },
          );
          excluded.push(path);
          records[path] = { resolution: "adopt" };
          break;
        case "replace": {
          let attempt = 0;
          while (!isFree(backupPathFor(path, attempt))) {
            attempt += 1;
          }
          const backupPath = backupPathFor(path, attempt);
          reservedPaths.add(backupPath);
          operations.push({ kind: "replace", componentId, path, backupPath, tool: SKILL_MIRROR_TOOL });
          records[path] = { resolution: "replace", backup: backupPath };
          break;
        }
        default: {
          const _exhaustive: never = requested;
          return _exhaustive;
        }
      }
    }
  }

  return { operations, promotions, excluded, ownedCopies, records };
}
