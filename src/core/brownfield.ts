import type {
  BrownfieldChoice,
  BrownfieldDetection,
  BrownfieldRecord,
  ComponentDefinition,
  InstalledComponentRecord,
  RepoFacts,
} from "./types.js";

export function backupPathFor(path: string, attempt = 0): string {
  return attempt === 0 ? `${path}.kanon.bak` : `${path}.${attempt}.kanon.bak`;
}

/**
 * Runs a Component's brownfield hook against the repository, ignoring configs kanon already tracks for that
 * Component (for example the `eslint.config.mjs` wrapper kanon scaffolded on an earlier run).
 */
export function detectComponentBrownfield(
  def: ComponentDefinition,
  facts: RepoFacts,
  templatesDir: string,
  prevRecord: InstalledComponentRecord | undefined,
): BrownfieldDetection | undefined {
  if (def.detectBrownfield === undefined) {
    return undefined;
  }
  const ignored = new Set<string>([
    ...Object.keys(prevRecord?.files ?? {}),
    ...(prevRecord?.brownfield?.backups ?? []),
  ]);
  const untrackedFacts: RepoFacts = {
    ...facts,
    toolConfigs: facts.toolConfigs.filter((cfg) => !ignored.has(cfg.path)),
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

  const detection = detectComponentBrownfield(input.def, input.facts, input.templatesDir, input.prevRecord);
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
