import { parseSemverMajor } from "../core/inspector.js";
import type {
  BrownfieldDetection,
  BrownfieldRecord,
  BrownfieldResolution,
  MajorVersionMismatch,
  PackageSpec,
  RepoFacts,
  ToolConfigKind,
} from "../core/types.js";
import { presetPackage, type PresetPackageName } from "./versions.js";

/**
 * Shared brownfield hook for static Components: claims pre-existing configs of `kinds` from the inspector's detection
 * table and builds the Adopt as-is / Merge/wire preset / Backup & replace offer.
 */
interface ExistingConfigInput {
  readonly facts: RepoFacts;
  readonly templatesDir: string;
  /** Config kinds this Component would otherwise duplicate. */
  readonly kinds: ReadonlySet<ToolConfigKind>;
  /** Kinds kanon can wire its preset into. Merge/wire is offered (and the default) only when every match is one. */
  readonly mergeableKinds: ReadonlySet<ToolConfigKind>;
  /** Preset package whose installed major must not be mixed with kanon's pinned major on merge/replace. */
  readonly majorGuardPackage?: PresetPackageName;
}

function presetMajorMismatch(
  facts: RepoFacts,
  templatesDir: string,
  packageName: PresetPackageName,
): MajorVersionMismatch | undefined {
  const installedMajor = facts.toolMajors[packageName];
  const presetMajor = parseSemverMajor(presetPackage(templatesDir, packageName).version);
  if (installedMajor === undefined || presetMajor === undefined || installedMajor >= presetMajor) {
    return undefined;
  }
  return { packageName, installedMajor, presetMajor };
}

export function detectExistingConfig(input: ExistingConfigInput): BrownfieldDetection | undefined {
  const configs = input.facts.toolConfigs.filter((cfg) => input.kinds.has(cfg.kind));
  if (configs.length === 0) {
    return undefined;
  }
  const paths = configs.map((cfg) => cfg.path);
  const replaceablePaths = configs.filter((cfg) => cfg.location === "file").map((cfg) => cfg.path);
  // Incompatible tools (Jest, Biome, ...) or formats kanon cannot wire into (JSON) default to adoption.
  const compatible = configs.every((cfg) => input.mergeableKinds.has(cfg.kind));
  const resolutions: BrownfieldResolution[] = [];
  if (compatible) resolutions.push("merge");
  resolutions.push("adopt");
  if (replaceablePaths.length === paths.length) resolutions.push("replace");
  const majorMismatch =
    input.majorGuardPackage !== undefined
      ? presetMajorMismatch(input.facts, input.templatesDir, input.majorGuardPackage)
      : undefined;
  return {
    tool: [...new Set(configs.map((cfg) => cfg.kind))].join("+"),
    paths,
    replaceablePaths,
    compatible,
    resolutions,
    defaultResolution: compatible ? "merge" : "adopt",
    ...(majorMismatch !== undefined ? { majorMismatch } : {}),
  };
}

/** The config the tool actually loads (first match in `precedence`), so the merge task targets the right file. */
export function pickMergeTarget(
  brownfield: BrownfieldRecord | undefined,
  precedence: readonly string[],
): string | undefined {
  if (brownfield?.resolution !== "merge") {
    return undefined;
  }
  const { paths } = brownfield;
  return precedence.find((candidate) => paths.includes(candidate)) ?? paths[0];
}

/**
 * Applies an explicit major upgrade (`upgradeMajor`) by force-installing preset packages the repo pins at an older
 * major; otherwise returns the packages unchanged (already-declared packages are then skipped by the planner).
 */
export function presetPackages(
  packages: readonly PackageSpec[],
  facts: RepoFacts,
  brownfield: BrownfieldRecord | undefined,
): PackageSpec[] {
  if (brownfield?.upgradeMajor !== true) {
    return [...packages];
  }
  return packages.map((pkg) => {
    const installedMajor = facts.toolMajors[pkg.name];
    const presetMajor = parseSemverMajor(pkg.version);
    return installedMajor !== undefined && presetMajor !== undefined && installedMajor < presetMajor
      ? { ...pkg, forceInstall: true }
      : pkg;
  });
}
