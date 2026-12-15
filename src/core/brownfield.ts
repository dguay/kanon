import {
  COMPONENT_IDS,
  type BoundSkillRecord,
  type BrownfieldChoice,
  type BrownfieldDetection,
  type BrownfieldRecord,
  type BrownfieldResolution,
  type ComponentDefinition,
  type ComponentId,
  type InstalledComponentRecord,
  type KanonManifest,
  type RepoFacts,
} from "./types.js";

export function backupPathFor(path: string, attempt = 0): string {
  return attempt === 0 ? `${path}.kanon.bak` : `${path}.${attempt}.kanon.bak`;
}

/**
 * Skill names and file paths other installed Components own or have bound in the Manifest (never offered to this one).
 */
function ownedByOthers(
  manifest: KanonManifest | undefined,
  self: ComponentId,
): { names: Set<string>; paths: Set<string> } {
  const names = new Set<string>();
  const paths = new Set<string>();
  for (const id of COMPONENT_IDS) {
    const rec = manifest?.components[id];
    if (rec === undefined || id === self) continue;
    for (const name of rec.skillNames ?? []) names.add(name);
    for (const skill of rec.brownfield?.skills ?? []) names.add(skill.name);
    for (const path of Object.keys(rec.files)) paths.add(path);
    for (const path of rec.brownfield?.paths ?? []) paths.add(path);
  }
  return { names, paths };
}

/**
 * Runs a Component's brownfield hook against the repository, ignoring configs kanon already tracks for that
 * Component (for example the `eslint.config.mjs` wrapper kanon scaffolded on an earlier run), skills kanon scaffolded
 * for it (and their mirror copies), and skills or Hybrid documents other installed Components own or bind. Artifacts
 * the Component itself adopted stay detectable so an explicit reconfiguration can revisit them.
 */
export function detectComponentBrownfield(
  def: ComponentDefinition,
  facts: RepoFacts,
  templatesDir: string,
  prevRecord: InstalledComponentRecord | undefined,
  manifest?: KanonManifest,
): BrownfieldDetection | undefined {
  if (def.detectBrownfield === undefined) {
    return undefined;
  }
  const ignored = new Set<string>([
    ...Object.keys(prevRecord?.files ?? {}),
    ...(prevRecord?.brownfield?.backups ?? []),
  ]);
  const owned = ownedByOthers(manifest, def.id);
  const bound = new Set((prevRecord?.brownfield?.skills ?? []).map((skill) => skill.name));
  for (const name of prevRecord?.skillNames ?? []) {
    if (!bound.has(name)) owned.names.add(name);
  }
  const untrackedFacts: RepoFacts = {
    ...facts,
    toolConfigs: facts.toolConfigs.filter((cfg) => !ignored.has(cfg.path)),
    existingSkills: facts.existingSkills.filter((skill) => {
      const skillFile = `${skill.path}/SKILL.md`;
      return !owned.names.has(skill.name) && !owned.paths.has(skillFile) && !ignored.has(skillFile);
    }),
    hybridDocs: Object.fromEntries(
      Object.entries(facts.hybridDocs).filter(([path]) => !ignored.has(path) && !owned.paths.has(path)),
    ),
  };
  const detection = def.detectBrownfield({ facts: untrackedFacts, templatesDir });
  if (detection === undefined || detection.paths.length === 0) {
    return undefined;
  }
  return detection;
}

interface ResolvedBrownfield {
  readonly record: BrownfieldRecord;
  /** True when this run decides the resolution (new Component or explicit reconfiguration). */
  readonly fresh: boolean;
  /** True when merge/replace was requested but downgraded to adopt by the major-version guard. */
  readonly fellBackFromMajorMismatch: boolean;
}

interface ResolveBrownfieldInput {
  readonly def: ComponentDefinition;
  readonly facts: RepoFacts;
  readonly templatesDir: string;
  readonly prevRecord: InstalledComponentRecord | undefined;
  readonly choice: BrownfieldChoice | undefined;
  /** Current Manifest, so skills bound by other installed Components are never offered again. */
  readonly manifest?: KanonManifest;
}

const BINDING_RESOLUTIONS: ReadonlySet<BrownfieldResolution> = new Set(["adopt", "audit"]);

/**
 * Applies a Hybrid skill multi-selection: only the chosen skills are bound (or backed up). Binding none falls back to
 * Create separate. A skill promoted out of a mirror folder on an earlier run keeps its recorded origin.
 */
function selectSkills(
  detection: BrownfieldDetection,
  resolution: BrownfieldResolution,
  choice: BrownfieldChoice | undefined,
  recorded: BrownfieldRecord | undefined,
): { readonly resolution: BrownfieldResolution; readonly skills: readonly BoundSkillRecord[] } | undefined {
  if (detection.skills === undefined) {
    return undefined;
  }
  const wanted = choice?.skills;
  const selected: BoundSkillRecord[] = detection.skills
    .filter((candidate) => wanted === undefined || wanted.includes(candidate.name))
    .map((candidate) => {
      const origin = candidate.mirrorOnly
        ? candidate.path
        : recorded?.skills?.find((prev) => prev.name === candidate.name)?.origin;
      return { name: candidate.name, path: candidate.path, ...(origin !== undefined ? { origin } : {}) };
    });
  if (BINDING_RESOLUTIONS.has(resolution) && selected.length === 0 && detection.resolutions.includes("separate")) {
    return { resolution: "separate", skills: [] };
  }
  return { resolution, skills: selected };
}

/**
 * Pure decision function shared by the planner and the wizard.
 * - Installed Components without an explicit choice keep their recorded decision (zero re-prompts, zero mutations).
 * - New Components (or explicit choices) resolve against fresh detection, falling back to the default resolution
 *   when the requested one is not offered.
 * - The major guard never lets merge/replace mix an older installed major with kanon's preset major unless
 *   `upgradeMajor` was explicitly chosen; otherwise it falls back to adopt.
 */
export function resolveBrownfield(input: ResolveBrownfieldInput): ResolvedBrownfield | undefined {
  const recorded = input.prevRecord?.brownfield;
  if (input.prevRecord !== undefined && input.choice === undefined) {
    return recorded !== undefined
      ? { record: recorded, fresh: false, fellBackFromMajorMismatch: false }
      : undefined;
  }

  const detection = detectComponentBrownfield(
    input.def,
    input.facts,
    input.templatesDir,
    input.prevRecord,
    input.manifest,
  );
  if (detection === undefined) {
    return recorded !== undefined
      ? { record: recorded, fresh: false, fellBackFromMajorMismatch: false }
      : undefined;
  }

  const requested = input.choice?.resolution ?? detection.defaultResolution;
  let resolution = detection.resolutions.includes(requested) ? requested : detection.defaultResolution;
  const upgradeMajor =
    input.choice?.upgradeMajor === true && resolution !== "adopt" && detection.majorMismatch !== undefined;

  let fellBackFromMajorMismatch = false;
  if (resolution !== "adopt" && detection.majorMismatch !== undefined && !upgradeMajor) {
    resolution = "adopt";
    fellBackFromMajorMismatch = true;
  }

  const skillSelection = selectSkills(detection, resolution, input.choice, recorded);
  if (skillSelection !== undefined) {
    return {
      record: {
        resolution: skillSelection.resolution,
        tool: detection.tool,
        paths: skillSelection.skills.map((skill) => skill.path),
        skills: skillSelection.skills,
      },
      fresh: true,
      fellBackFromMajorMismatch: false,
    };
  }

  return {
    record: {
      resolution,
      tool: detection.tool,
      paths: detection.paths,
      ...(upgradeMajor ? { upgradeMajor: true } : {}),
    },
    fresh: true,
    fellBackFromMajorMismatch,
  };
}
