import { bindsExistingSkills, hashDocContent } from "../core/hybrid-adoption.js";
import type {
  AgentTaskSpec,
  BoundSkillRecord,
  BrownfieldDetection,
  BrownfieldRecord,
  RepoFacts,
  SkillCandidate,
} from "../core/types.js";

/**
 * Shared brownfield hooks for Hybrid Components: detect existing skills (in `.agents/skills/` or any mirror folder) or
 * non-stub Hybrid documents, and build the Adopt as-is / Audit & upgrade / Create separate / Backup & replace offer.
 */

const CANONICAL_SKILLS_ROOT = ".agents/skills";

/** `verify` / `verify-*`, excluding formal verification skills. */
export function isRuntimeVerificationSkill(name: string): boolean {
  return (name === "verify" || name.startsWith("verify-")) && !name.startsWith("verify-formal");
}

/** `verify-formal` / `verify-formal-*` / `formal-verify*`. */
export function isFormalVerificationSkill(name: string): boolean {
  return name === "verify-formal" || name.startsWith("verify-formal-") || name.startsWith("formal-verify");
}

/** `debug` / `debug-*`. */
export function isDebugSkill(name: string): boolean {
  return name === "debug" || name.startsWith("debug-");
}

/** Groups matching skills by name; the canonical copy wins, otherwise the first mirror folder holding it. */
function skillCandidates(facts: RepoFacts, matches: (name: string) => boolean): SkillCandidate[] {
  const byName = new Map<string, SkillCandidate>();
  for (const skill of facts.existingSkills) {
    if (skill.pendingStub || !matches(skill.name)) continue;
    const isCanonical = skill.root === CANONICAL_SKILLS_ROOT;
    const prev = byName.get(skill.name);
    if (prev === undefined || (isCanonical && prev.mirrorOnly)) {
      byName.set(skill.name, { name: skill.name, path: skill.path, mirrorOnly: !isCanonical });
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function detectExistingSkills(
  facts: RepoFacts,
  tool: string,
  matches: (name: string) => boolean,
  maintainSkill: string,
): BrownfieldDetection | undefined {
  const skills = skillCandidates(facts, matches);
  if (skills.length === 0) {
    return undefined;
  }
  const paths = skills.map((skill) => skill.path);
  return {
    tool,
    paths,
    replaceablePaths: paths,
    compatible: true,
    resolutions: ["adopt", "audit", "separate", "replace"],
    defaultResolution: "adopt",
    skills,
    maintainSkill,
  };
}

/** Existing Hybrid documents whose content differs from kanon's stub (a stub is never worth adopting). */
export function detectExistingDocs(
  facts: RepoFacts,
  tool: string,
  docs: readonly { readonly path: string; readonly stub: string }[],
  maintainSkill: string,
): BrownfieldDetection | undefined {
  const paths = docs
    .filter((doc) => {
      const hash = facts.hybridDocs[doc.path];
      return hash !== undefined && hash !== hashDocContent(doc.stub);
    })
    .map((doc) => doc.path);
  if (paths.length === 0) {
    return undefined;
  }
  return {
    tool,
    paths,
    replaceablePaths: paths,
    compatible: true,
    resolutions: ["adopt", "audit", "replace"],
    defaultResolution: "adopt",
    maintainSkill,
  };
}

/** Skills the Component binds (Adopt as-is or Audit & upgrade); undefined when it scaffolds its own skill. */
export function boundSkills(record: BrownfieldRecord | undefined): readonly BoundSkillRecord[] | undefined {
  return bindsExistingSkills(record) && record?.skills !== undefined && record.skills.length > 0
    ? record.skills
    : undefined;
}

/** Documents the Component binds (Adopt as-is or Audit & upgrade); undefined when it scaffolds its own. */
export function boundDocs(record: BrownfieldRecord | undefined): readonly string[] | undefined {
  return (record?.resolution === "adopt" || record?.resolution === "audit") && record.paths.length > 0
    ? record.paths
    : undefined;
}

/** `SKILL.md` paths to index in AGENTS.md: bound skills, or kanon's skill plus any existing skills kept alongside. */
export function indexedSkillFiles(record: BrownfieldRecord | undefined, defaultSkillFile: string): readonly string[] {
  const bound = boundSkills(record);
  if (bound !== undefined) {
    return bound.map((skill) => `${skill.path}/SKILL.md`);
  }
  const alongside = record?.resolution === "separate" ? (record.skills ?? []) : [];
  return [defaultSkillFile, ...alongside.map((skill) => `${skill.path}/SKILL.md`)];
}

interface AdoptionTaskInput {
  readonly resolution: "adopt" | "audit";
  /** Bound artifact names, verbatim. */
  readonly names: readonly string[];
  /** Existing files the task covers (`SKILL.md` paths or documents). */
  readonly paths: readonly string[];
  /** Files an audit must add (e.g. `features/README.md`), checked before completion. */
  readonly auditAdds?: readonly string[];
  readonly requiredSections?: readonly string[];
  readonly maintainSkill: string;
  readonly label: string;
  readonly templateVersion: number;
  readonly defaultCoveredPaths: readonly string[];
  readonly proofStandard: string;
}

/**
 * Agent Task for existing Hybrid artifacts. Both resolutions run the Component's `maintain-*` skill (never `create-*`):
 * Adopt as-is is stamped completed at HEAD by the planner, Audit & upgrade is queued against the existing paths.
 */
export function adoptionTask(input: AdoptionTaskInput): AgentTaskSpec {
  const names = input.names.join(", ");
  const sections = input.requiredSections ?? [];
  const adds = input.auditAdds ?? [];
  const upgradeParts = [
    ...(sections.length > 0 ? [`${sections.join(", ")} sections`] : []),
    ...(adds.length > 0 ? [adds.join(", ")] : []),
  ];
  const summary =
    input.resolution === "adopt"
      ? `Existing ${input.label} ${names} adopted as-is (names kept verbatim); keep it in sync with /${input.maintainSkill} when covered sources drift.`
      : `Audit & upgrade the existing ${input.label} ${names} in place with /${input.maintainSkill}: keep the name(s) verbatim and preserve every existing instruction, command, and piece of knowledge` +
        (upgradeParts.length > 0 ? `, adding the missing ${upgradeParts.join(" and ")}.` : ".");
  return {
    generatorSkill: input.maintainSkill,
    maintainSkill: input.maintainSkill,
    templateVersion: input.templateVersion,
    expectedPaths: input.resolution === "audit" ? [...input.paths, ...adds] : input.paths,
    defaultCoveredPaths: input.defaultCoveredPaths,
    summary,
    proofStandard: input.proofStandard,
    adoption: {
      resolution: input.resolution,
      names: input.names,
      ...(input.resolution === "audit" && sections.length > 0 ? { requiredSections: sections } : {}),
    },
  };
}
