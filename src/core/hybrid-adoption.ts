import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { planMirrorConflicts } from "./mirror-conflicts.js";
import {
  SKILL_MIRROR_TARGETS,
  hashContent,
  type BrownfieldRecord,
  type ComponentId,
  type FileHash,
  type HybridAdoptionSpec,
  type MirrorConflictRecord,
  type MirrorConflictResolution,
  type MirrorPathState,
  type PlannedOp,
  type SkillMirrorTarget,
  type SkillsConfig,
} from "./types.js";

/**
 * Hybrid Adoption: binding a Hybrid Component (verification, debug, or formal skills, the domain glossary, the Bombadil
 * spec) to artifacts that already exist in the repository instead of letting Phase 2 regenerate them.
 */

/** Hash of a document with line endings and trailing whitespace normalized, so a stub compares equal after a re-save. */
export function hashDocContent(content: string): FileHash {
  return hashContent(`${content.replace(/\r\n/g, "\n").trimEnd()}\n`);
}

/** Resolutions that keep existing skills bound to the Component (tracked, indexed, and offered promotion). */
export function bindsExistingSkills(record: BrownfieldRecord | undefined): boolean {
  return record?.resolution === "adopt" || record?.resolution === "audit";
}

function mirrorRootOf(origin: string, name: string): SkillMirrorTarget | undefined {
  const root = origin.endsWith(`/${name}`) ? origin.slice(0, -(name.length + 1)) : undefined;
  return SKILL_MIRROR_TARGETS.find((target) => target === root);
}

interface PlacementInput {
  readonly canonicalDir: string;
  readonly readPathState: (relativePath: string) => MirrorPathState;
  readonly mirrorChoices: ReadonlyMap<string, MirrorConflictResolution> | undefined;
  readonly previous: Readonly<Record<string, MirrorConflictRecord>> | undefined;
}

/**
 * Where each bound skill lives for this run: a skill found only in a mirror folder moves to the canonical directory once
 * Promote & link back is chosen (now or on an earlier run, or the canonical directory already exists); otherwise it
 * stays in place. Pure.
 */
function livesInCanonical(name: string, origin: string, input: PlacementInput): boolean {
  return (
    input.readPathState(`${input.canonicalDir}/${name}`).kind !== "missing" ||
    (input.mirrorChoices?.get(origin) ?? input.previous?.[origin]?.resolution) === "promote"
  );
}

export function placeBoundSkills(record: BrownfieldRecord, input: PlacementInput): BrownfieldRecord {
  if (!bindsExistingSkills(record) || record.skills === undefined) {
    return record;
  }
  const skills = record.skills.map((skill) => {
    if (skill.origin === undefined) {
      return skill;
    }
    const path = livesInCanonical(skill.name, skill.origin, input)
      ? `${input.canonicalDir}/${skill.name}`
      : skill.origin;
    return { ...skill, path };
  });
  return { ...record, skills, paths: skills.map((skill) => skill.path) };
}

type AdoptedMirrorOp = Extract<PlannedOp, { kind: "mirror-conflict" | "promote-skill" | "adopt" | "replace" | "noop" }>;

interface AdoptedMirrorInput extends PlacementInput {
  readonly skills: SkillsConfig;
  readonly records: ReadonlyMap<ComponentId, BrownfieldRecord>;
}

interface AdoptedMirrorPlan {
  readonly operations: readonly AdoptedMirrorOp[];
  readonly promotions: ReadonlyMap<string, string>;
  readonly records: Readonly<Record<string, MirrorConflictRecord>>;
  /** Mirror folders outside `skills.mirrors` that must link a promoted skill back (`mirrorDir -> skill names`). */
  readonly linkBack: ReadonlyMap<SkillMirrorTarget, readonly string[]>;
  readonly excluded: readonly string[];
  /** Mirror paths of adopted mirror-only skills (their conflicts offer only Promote & link back or Keep in place). */
  readonly origins: ReadonlySet<string>;
  /** Copy-strategy mirrors of promoted skills that match their canonical tree, so a re-run may refresh them. */
  readonly ownedCopies: readonly { readonly path: string; readonly treeHash: FileHash }[];
}

/**
 * Reuses the Mirror Conflict flow for adopted skills found only in a mirror folder kanon does not otherwise mirror into
 * (for example `.claude/skills/verify` when only `.cursor/skills` is configured). Skills in configured mirror folders
 * surface through the regular mirror plan because their names are part of the Component's `skillNames`.
 */
export function planAdoptedSkillMirrors(input: AdoptedMirrorInput): AdoptedMirrorPlan {
  const operations: AdoptedMirrorOp[] = [];
  const promotions = new Map<string, string>();
  const records: Record<string, MirrorConflictRecord> = {};
  const linkBack = new Map<SkillMirrorTarget, string[]>();
  const excluded: string[] = [];
  const origins = new Set<string>();
  const ownedCopies: { path: string; treeHash: FileHash }[] = [];
  const byMirror = new Map<SkillMirrorTarget, Map<string, ComponentId>>();

  for (const [componentId, record] of input.records) {
    if (!bindsExistingSkills(record)) continue;
    for (const skill of record.skills ?? []) {
      if (skill.origin === undefined) continue;
      origins.add(skill.origin);
      const mirrorDir = mirrorRootOf(skill.origin, skill.name);
      if (mirrorDir === undefined || input.skills.mirrors.includes(mirrorDir)) continue;
      const owners = byMirror.get(mirrorDir) ?? new Map<string, ComponentId>();
      owners.set(skill.name, componentId);
      byMirror.set(mirrorDir, owners);
    }
  }

  for (const [mirrorDir, skillOwners] of byMirror) {
    const plan = planMirrorConflicts({
      skills: { ...input.skills, mirrors: [mirrorDir] },
      skillOwners,
      readPathState: input.readPathState,
      previous: input.previous,
      choices: input.mirrorChoices,
    });
    operations.push(...plan.operations);
    for (const [from, to] of plan.promotions) promotions.set(from, to);
    Object.assign(records, plan.records);
    excluded.push(...plan.excluded);
    ownedCopies.push(...plan.ownedCopies);
    const linked = [...skillOwners.keys()].filter((name) => {
      const origin = `${mirrorDir}/${name}`;
      return !plan.excluded.includes(origin) && livesInCanonical(name, origin, input);
    });
    if (linked.length > 0) linkBack.set(mirrorDir, linked.sort((a, b) => a.localeCompare(b)));
  }

  return { operations, promotions, records, linkBack, excluded, origins, ownedCopies };
}

/**
 * An adopted mirror-only skill has no canonical copy to link in its place, so its conflict offers only Promote to
 * `.agents/skills/` & link back (default) or Keep in place.
 */
export function restrictAdoptedMirrorConflicts<T extends PlannedOp>(op: T, origins: ReadonlySet<string>): T {
  if (op.kind !== "mirror-conflict" || !origins.has(op.path)) {
    return op;
  }
  const resolutions = op.resolutions.filter((r) => r !== "replace");
  return {
    ...op,
    resolutions,
    defaultResolution: resolutions.includes("promote") ? "promote" : "adopt",
    adoptedSkill: true,
  };
}

/** Required section headings missing from a `SKILL.md` (case-insensitive word match in any Markdown heading). */
export function missingSections(content: string, sections: readonly string[]): readonly string[] {
  const headings = content
    .split("\n")
    .filter((line) => /^#{1,6}\s/.test(line))
    .map((line) => line.toLowerCase());
  return sections.filter((section) => {
    const word = new RegExp(`\\b${section.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    return !headings.some((heading) => word.test(heading));
  });
}

/**
 * Deterministic validator for an Audit & upgrade task: every `SKILL.md` in `expectedPaths` must exist and carry each
 * required Poteto section as a heading. Other expected paths (e.g. `features/README.md`) must exist.
 */
export function validateAdoptionAudit(
  rootDir: string,
  expectedPaths: readonly string[],
  adoption: HybridAdoptionSpec,
): { readonly ok: boolean; readonly errors: readonly string[] } {
  if (adoption.resolution !== "audit") {
    return { ok: true, errors: [] };
  }
  const errors: string[] = [];
  for (const relPath of expectedPaths) {
    const abs = resolve(rootDir, relPath);
    if (!existsSync(abs)) {
      errors.push(`Expected file is missing: ${relPath}`);
      continue;
    }
    if (!relPath.endsWith("SKILL.md")) continue;
    const missing = missingSections(readFileSync(abs, "utf8"), adoption.requiredSections ?? []);
    if (missing.length > 0) {
      errors.push(`${relPath} is missing required section heading(s): ${missing.join(", ")}`);
    }
  }
  return { ok: errors.length === 0, errors };
}
