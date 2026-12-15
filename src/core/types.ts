import { createHash } from "node:crypto";
import type { z } from "zod";

export const KANON_VERSION = "0.1.0";
export const MANIFEST_FILENAME = ".kanon.json";
export const MANIFEST_SCHEMA_VERSION = 1;

export type PyramidLayer = 1 | 2 | 3 | 4 | 5;

export const PYRAMID_LAYER_NAMES: Readonly<Record<PyramidLayer, string>> = {
  1: "Codebase Shape",
  2: "Static Analysis & Gates",
  3: "Testing & Verification",
  4: "Prose",
  5: "Human Review",
};

export type Ownership = "managed" | "merged" | "scaffold-once";
export type ComponentMode = "cli" | "hybrid";
export type SkillMode = "team-vendored" | "personal-global";
export const SKILL_MIRROR_TARGETS = [
  ".github/skills",
  ".cursor/skills",
  ".claude/skills",
  ".gemini/skills",
  ".codex/skills",
] as const;
export type SkillMirrorTarget = (typeof SKILL_MIRROR_TARGETS)[number];
export type MirrorStrategy = "symlink" | "copy";
export type PackageManager = "pnpm" | "npm" | "yarn" | "bun";
export type StackId = "typescript" | "python";
export type AgentRunnerId = "claude" | "codex" | "opencode" | "copilot" | "manual";

export interface AgentRunnerConfig {
  readonly runner: AgentRunnerId;
  readonly model?: string;
}

export const COMPONENT_IDS = [
  "strict-types",
  "domain-model",
  "codemods",
  "lint-rules",
  "import-boundaries",
  "dead-code",
  "check-gate",
  "test-harness",
  "runtime-verification",
  "debug-skill",
  "ui-fuzzing-bombadil",
  "formal-verification",
  "agents-md-minimal",
  "maintenance-skills",
  "pr-proof-contract",
] as const;

export type ComponentId = (typeof COMPONENT_IDS)[number];

export type FileHash = `sha256:${string}`;

export function hashContent(content: string): FileHash {
  const digest = createHash("sha256").update(content, "utf8").digest("hex");
  return `sha256:${digest}`;
}

/**
 * How a pre-existing entry at a planned skill mirror target (e.g. `.claude/skills/<name>`) is resolved. Reuses the
 * brownfield vocabulary: `adopt` keeps the mirror entry local and untouched ("Keep mirror local"), `replace` moves it to
 * `<mirror>/<name>.kanon.bak` before linking ("Backup & replace"), and `promote` moves it into the canonical skills
 * directory and links the mirror back to it ("Promote to canonical & link back").
 */
export type MirrorConflictResolution = "promote" | "adopt" | "replace";

/** Brownfield `tool` label used on `adopt`/`replace` operations that resolve a skill mirror conflict. */
export const SKILL_MIRROR_TOOL = "skill-mirror";

/** Read-only view of a path a skill mirror would occupy, as seen by the planner. */
export type MirrorPathState =
  | { readonly kind: "missing" }
  | { readonly kind: "file" }
  | { readonly kind: "directory"; readonly treeHash: FileHash }
  | {
      readonly kind: "symlink";
      readonly target: string;
      /** Repo-relative, `/`-separated path the link points at (starts with `..` when outside the repo). */
      readonly resolvedPath: string;
    };

/** Persisted decision for one mirror target path, keyed by that path in the Manifest. */
export interface MirrorConflictRecord {
  readonly resolution: MirrorConflictResolution;
  readonly backup?: string;
}

export interface DetectedPackageJson {
  readonly name: string | undefined;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly scripts: Readonly<Record<string, string>>;
}

/**
 * Kinds of pre-existing tool configuration the inspector recognizes (one shared detection table in `inspector.ts`).
 * Each static Component's brownfield hook claims the kinds it would otherwise duplicate.
 */
export type ToolConfigKind =
  | "eslint-flat"
  | "eslint-legacy"
  | "biome"
  | "oxlint"
  | "tsconfig"
  | "dependency-cruiser"
  | "dependency-cruiser-json"
  | "knip"
  | "knip-json"
  | "check-script"
  | "vitest"
  | "jest"
  | "ast-grep";

export interface DetectedToolConfig {
  /** Repo-relative file path, or `package.json#<key>` for configs embedded in package.json. */
  readonly path: string;
  readonly kind: ToolConfigKind;
  readonly location: "file" | "package-json-key";
}

/** A skill directory (holding `SKILL.md`) found in the canonical skills folder or a mirror folder. */
export interface DetectedSkill {
  readonly name: string;
  /** Repo-relative skill directory, e.g. `.claude/skills/verify`. */
  readonly path: string;
  /** Skills folder holding it: `.agents/skills` or a mirror target. */
  readonly root: string;
  /** True when `SKILL.md` is still kanon's own pending-bootstrap stub (never worth adopting). */
  readonly pendingStub: boolean;
}

export interface RepoFacts {
  readonly rootDir: string;
  readonly isGitRepo: boolean;
  readonly gitHead: string | undefined;
  readonly gitDirty: boolean;
  readonly packageName: string;
  readonly packageManager: PackageManager;
  readonly packageJson: DetectedPackageJson | undefined;
  readonly stacks: readonly StackId[];
  readonly frameworks: readonly ("react" | "node" | "next" | "vite")[];
  readonly existingFiles: ReadonlySet<string>;
  readonly existingSkillDirs: readonly string[];
  /**
   * Existing skills in `.agents/skills/` and every mirror folder (canonical first, then mirror order). Mirror symlinks
   * that resolve to the canonical skill of the same name are not listed separately.
   */
  readonly existingSkills: readonly DetectedSkill[];
  /** Normalized content hash (`hashDocContent`) of probed Hybrid documents (`GLOSSARY.md`, Bombadil spec, ...). */
  readonly hybridDocs: Readonly<Record<string, FileHash>>;
  readonly toolConfigs: readonly DetectedToolConfig[];
  /** Installed semver major per probed tool package (node_modules first, then the declared range). */
  readonly toolMajors: Readonly<Record<string, number>>;
}

export interface SkillsConfig {
  readonly mode: SkillMode;
  readonly canonicalDir: string;
  readonly mirrors: readonly SkillMirrorTarget[];
  readonly mirrorStrategy: MirrorStrategy;
}

export interface DesiredFile {
  readonly path: string;
  readonly ownership: "managed" | "scaffold-once";
  readonly content: string;
  readonly executable?: boolean;
}

export interface JsonKeyEdit {
  readonly path: readonly string[];
  readonly value: unknown;
  readonly strategy: "managed" | "set-if-absent";
}

export interface JsonPatchSpec {
  readonly path: string;
  readonly edits: readonly JsonKeyEdit[];
  readonly createIfMissing?: boolean;
}

export type MarkerStyle = "html" | "hash";

export interface MarkerPatchSpec {
  readonly path: string;
  readonly markerId: string;
  readonly style: MarkerStyle;
  readonly content: string;
  readonly position: "top" | "bottom";
  readonly initialFileTemplate?: string;
}

export interface PackageSpec {
  readonly name: string;
  readonly version: string;
  readonly dev: boolean;
  /** Install even when the repo already declares the package (explicit major upgrade). */
  readonly forceInstall?: boolean;
}

/**
 * Brownfield contract: how a Component treats a pre-existing repository equivalent of what it would install.
 * - adopt: keep the existing artifact as-is and install nothing that would duplicate or orphan it. For Hybrid
 *   Components the Agent Task is stamped `completed` at the current `HEAD` so Phase 2 never overwrites it.
 * - merge: install kanon presets alongside the existing artifact so it can be wired in (static Components).
 * - audit: keep the existing Hybrid artifact and queue its `maintain-*` skill to upgrade it in place (Hybrid only).
 * - separate: leave existing Hybrid skills untouched and create kanon's new named skill alongside (Hybrid only).
 * - replace: move the existing artifact to `<path>.kanon.bak` and scaffold kanon's own version.
 */
export type BrownfieldResolution = "adopt" | "merge" | "audit" | "separate" | "replace";

/** An existing skill a Hybrid Component could bind to, as offered to the user. */
export interface SkillCandidate {
  readonly name: string;
  /** Canonical skill directory when present there, otherwise the first mirror folder holding it. */
  readonly path: string;
  /** True when the skill exists only in a mirror folder (offered Promote to `.agents/skills/` & link back). */
  readonly mirrorOnly: boolean;
}

/** An existing skill bound to a Hybrid Component (Adoption, Audit & upgrade, or kept alongside a new skill). */
export interface BoundSkillRecord {
  /** Original skill name, preserved verbatim (never renamed to `verify-<app>`). */
  readonly name: string;
  /** Repo-relative skill directory kanon tracks (the canonical one once promoted). */
  readonly path: string;
  /** Mirror skill directory it was found in when it existed only in a mirror folder. */
  readonly origin?: string;
}

export interface MajorVersionMismatch {
  readonly packageName: string;
  readonly installedMajor: number;
  readonly presetMajor: number;
}

export interface BrownfieldDetection {
  /** Short tool label persisted in the Manifest, e.g. "biome" or "eslint-flat". */
  readonly tool: string;
  readonly paths: readonly string[];
  /** Paths that are standalone files and can therefore be moved aside by Backup & replace. */
  readonly replaceablePaths: readonly string[];
  readonly compatible: boolean;
  readonly resolutions: readonly BrownfieldResolution[];
  readonly defaultResolution: BrownfieldResolution;
  /** Set when merge/replace would mix an older installed major with kanon's preset major. */
  readonly majorMismatch?: MajorVersionMismatch;
  /** Hybrid skill detections: every matching existing skill (multi-selectable). */
  readonly skills?: readonly SkillCandidate[];
  /** Hybrid detections: the `maintain-*` skill that runs Audit & upgrade and later drift syncs. */
  readonly maintainSkill?: string;
}

/** What the user (or a non-interactive caller) asked for; resolved against detection by the planner. */
export interface BrownfieldChoice {
  readonly resolution: BrownfieldResolution;
  readonly upgradeMajor?: boolean;
  /** Names of the detected skills to bind (or back up); every detected skill when omitted. */
  readonly skills?: readonly string[];
}

/** Resolved decision handed to `planArtifacts` and persisted in `.kanon.json`. */
export interface BrownfieldRecord {
  readonly resolution: BrownfieldResolution;
  readonly tool: string;
  readonly paths: readonly string[];
  readonly backups?: readonly string[];
  readonly upgradeMajor?: boolean;
  /** Existing skills bound to (or kept alongside) a Hybrid Component, names verbatim. */
  readonly skills?: readonly BoundSkillRecord[];
}

export interface BrownfieldDetectContext {
  readonly facts: RepoFacts;
  readonly templatesDir: string;
}

/** One file-level target inside a static-config merge task. */
export interface StaticConfigMergeTarget {
  readonly target: string;
  readonly references: readonly string[];
  readonly syntax?: MergeReferenceSyntax;
}

/**
 * Static-config merge task (Merge/wire preset): wire kanon's managed `.kanon/...` preset(s) into a repository's
 * existing config file without replacing it. Reused by every static Component that offers Merge/wire preset; the
 * deterministic validator passes only when `target` (and any `extraTargets`) references every entry of `references`.
 */
export interface StaticConfigMergeSpec {
  /** Repo-relative path of the existing config file that must import/extend the preset(s), e.g. `eslint.config.mjs`. */
  readonly target: string;
  /** Exact module specifiers the target must reference, e.g. `./.kanon/eslint.base.mjs`. */
  readonly references: readonly string[];
  /** Copy-paste import/extend snippet shown to users who wire the preset by hand. */
  readonly snippet: string;
  /**
   * How `target` references the preset: `js` (default; a string literal in JS/TS/JSON(C)), `shell` (a command word in a
   * POSIX shell script, e.g. `./.kanon/run-gate.sh`), `yaml` (a scalar value, e.g. a `ruleDirs` entry), or
   * `package-script` (a command word in `package.json`'s `scripts.check`).
   */
  readonly syntax?: MergeReferenceSyntax;
  /** Additional config files that must also be wired or kept wired by the same merge task. */
  readonly extraTargets?: readonly StaticConfigMergeTarget[];
}

export type MergeReferenceSyntax = "js" | "shell" | "yaml" | "package-script";

/**
 * Hybrid Adoption of existing artifacts (skills or documents). `adopt` stamps the Agent Task completed at the current
 * `HEAD`; `audit` queues the Component's `maintain-*` skill against the existing paths, and completion requires every
 * `SKILL.md` in `expectedPaths` to carry each of `requiredSections` as a Markdown heading.
 */
export interface HybridAdoptionSpec {
  readonly resolution: "adopt" | "audit";
  /** Bound artifact names, verbatim (skill names, or document paths). */
  readonly names: readonly string[];
  readonly requiredSections?: readonly string[];
}

export interface AgentTaskSpec {
  readonly generatorSkill: string;
  readonly maintainSkill: string | undefined;
  readonly templateVersion: number;
  readonly expectedPaths: readonly string[];
  readonly defaultCoveredPaths: readonly string[];
  readonly summary: string;
  readonly proofStandard: string;
  /** Present for static-config merge tasks; absent for Hybrid skill/artifact generation tasks. */
  readonly merge?: StaticConfigMergeSpec;
  /** Present when the task binds existing Hybrid artifacts (Adopt as-is or Audit & upgrade). */
  readonly adoption?: HybridAdoptionSpec;
}

export interface ComponentBlueprint {
  readonly files: readonly DesiredFile[];
  readonly jsonPatches?: readonly JsonPatchSpec[];
  readonly markerPatches?: readonly MarkerPatchSpec[];
  readonly packages?: readonly PackageSpec[];
  readonly skillNames?: readonly string[];
  readonly agentTask?: AgentTaskSpec;
}

export interface ComponentContext<TOptions = Record<string, unknown>> {
  readonly facts: RepoFacts;
  readonly options: TOptions;
  readonly skills: SkillsConfig;
  readonly selectedComponents: ReadonlySet<ComponentId>;
  readonly allOptions: ReadonlyMap<ComponentId, Record<string, unknown>>;
  readonly templatesDir: string;
  readonly brownfield?: BrownfieldRecord;
  /** Resolved brownfield records of every selected Component (e.g. adopted skill names for the AGENTS.md index). */
  readonly allBrownfield?: ReadonlyMap<ComponentId, BrownfieldRecord>;
}

export interface ComponentDefinition<TOptions extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: ComponentId;
  readonly layer: PyramidLayer;
  readonly mode: ComponentMode;
  readonly summary: string;
  readonly stacks: readonly (StackId | "*")[];
  readonly requires?: readonly ComponentId[];
  readonly defaultSelected?: boolean;
  readonly templateVersion: number;
  readonly optionsSchema: z.ZodType<TOptions>;
  defaultOptions(facts: RepoFacts): TOptions;
  planArtifacts(ctx: ComponentContext<TOptions>): ComponentBlueprint;
  /** Optional brownfield hook: report pre-existing repo equivalents this Component would otherwise duplicate. */
  detectBrownfield?(ctx: BrownfieldDetectContext): BrownfieldDetection | undefined;
}

export interface TrackedFileRecord {
  readonly ownership: Ownership;
  readonly baseHash: FileHash;
  readonly executable?: boolean;
}

export interface AgentTaskRecord {
  readonly generatorSkill: string;
  readonly maintainSkill?: string;
  readonly status: "pending" | "completed";
  readonly templateVersion: number;
  readonly expectedPaths: readonly string[];
  readonly coveredPaths: readonly string[];
  readonly summary: string;
  readonly proofStandard: string;
  readonly syncCommit?: string;
  readonly completedAt?: string;
  readonly note?: string;
  readonly merge?: StaticConfigMergeSpec;
  readonly adoption?: HybridAdoptionSpec;
}

export interface InstalledComponentRecord {
  readonly version: string;
  readonly options: Readonly<Record<string, unknown>>;
  readonly files: Readonly<Record<string, TrackedFileRecord>>;
  readonly ownedJsonKeys: Readonly<Record<string, readonly string[]>>;
  readonly skillNames?: readonly string[];
  readonly agentTask?: AgentTaskRecord;
  readonly brownfield?: BrownfieldRecord;
}

export interface KanonManifest {
  readonly schemaVersion: 1;
  readonly kanonVersion: string;
  readonly stack: {
    readonly languages: readonly StackId[];
    readonly frameworks: readonly string[];
    readonly packageManager: PackageManager;
  };
  readonly skills: SkillsConfig;
  readonly agent?: AgentRunnerConfig;
  readonly components: Readonly<Partial<Record<ComponentId, InstalledComponentRecord>>>;
  /** Resolved skill mirror conflicts keyed by mirror target path (e.g. `.claude/skills/correct`). */
  readonly mirrorConflicts?: Readonly<Record<string, MirrorConflictRecord>>;
}

export type PlannedOp =
  | {
      readonly kind: "noop";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly reason: "up-to-date" | "repo-owned-exists" | "adopted";
    }
  | {
      readonly kind: "adopt";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly tool: string;
      /** `audit`: kept for an in-place maintain-* upgrade; `kept-alongside`: untouched next to a new kanon skill. */
      readonly reason: "selected" | "major-mismatch" | "mirror-kept-local" | "audit" | "kept-alongside";
    }
  | {
      readonly kind: "replace";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly backupPath: string;
      readonly tool: string;
    }
  | {
      /** Unresolved: a pre-existing entry occupies a planned skill mirror target. Applying never touches it. */
      readonly kind: "mirror-conflict";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly mirrorDir: SkillMirrorTarget;
      readonly skillName: string;
      readonly canonicalPath: string;
      readonly found: "directory" | "file" | "symlink";
      readonly linkTarget?: string;
      readonly resolutions: readonly MirrorConflictResolution[];
      readonly defaultResolution: MirrorConflictResolution;
      /** Set when the entry is an existing skill a Hybrid Component adopts (Promote & link back, or Keep in place). */
      readonly adoptedSkill?: boolean;
    }
  | {
      /** Move a pre-existing mirror skill directory into the canonical skills directory (rename, never copy). */
      readonly kind: "promote-skill";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly canonicalPath: string;
    }
  | {
      readonly kind: "create";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly ownership: "managed" | "scaffold-once";
      readonly content: string;
      readonly hash: FileHash;
      readonly executable?: boolean;
    }
  | {
      readonly kind: "upgrade";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly fromHash: FileHash;
      readonly toHash: FileHash;
      readonly content: string;
      readonly executable?: boolean;
    }
  | {
      readonly kind: "local-drift";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly baseHash: FileHash;
      readonly diskHash: FileHash;
    }
  | {
      readonly kind: "conflict";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly baseHash: FileHash;
      readonly diskHash: FileHash;
      readonly desiredContent: string;
      readonly desiredHash: FileHash;
      readonly executable?: boolean;
    }
  | {
      readonly kind: "patch-json";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly ownedKeys: readonly string[];
      readonly changedKeys: readonly string[];
      readonly nextContent: string;
      readonly hash: FileHash;
    }
  | {
      readonly kind: "patch-marker";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly markerId: string;
      readonly nextContent: string;
      readonly hash: FileHash;
    }
  | {
      readonly kind: "install-packages";
      readonly packageManager: PackageManager;
      readonly devPackages: readonly PackageSpec[];
      readonly prodPackages: readonly PackageSpec[];
    }
  | {
      readonly kind: "mirror-skills";
      readonly canonicalDir: string;
      readonly mirrors: readonly SkillMirrorTarget[];
      readonly strategy: MirrorStrategy;
      readonly skillNames: readonly string[];
      /** Mirror target paths left untouched (kept local or unresolved conflicts). */
      readonly excluded: readonly string[];
      /**
       * Existing real directories the planner proved to be kanon copies of the canonical skill (identical tree hash),
       * so the applier may refresh them. Any other non-symlink entry is never removed.
       */
      readonly ownedCopies: readonly { readonly path: string; readonly treeHash: FileHash }[];
    }
  | {
      readonly kind: "queue-agent";
      readonly componentId: ComponentId;
      readonly skill: string;
      readonly reason: "new" | "schema-upgrade";
      readonly task: AgentTaskRecord;
    }
  | {
      readonly kind: "flag-stale-agent";
      readonly componentId: ComponentId;
      readonly maintainSkill: string;
      readonly commitsBehind: number;
      readonly syncCommit: string;
      readonly coveredPaths: readonly string[];
    };

export interface ReconciliationPlan {
  readonly rootDir: string;
  readonly selectedComponents: readonly ComponentId[];
  readonly operations: readonly PlannedOp[];
  readonly nextManifest: KanonManifest;
  readonly counts: {
    readonly create: number;
    readonly upgrade: number;
    readonly patch: number;
    readonly conflict: number;
    readonly adopt: number;
    readonly replace: number;
    readonly promote: number;
    readonly mirrorConflict: number;
    readonly localDrift: number;
    readonly noop: number;
    readonly queueAgent: number;
    readonly staleAgent: number;
  };
}

export type ConflictResolution = "keep" | "overwrite" | "backup-overwrite" | "skip";

export interface StackAdapter {
  readonly id: StackId;
  readonly displayName: string;
  detect(facts: RepoFacts): boolean;
  buildInstallCommand(
    packageManager: PackageManager,
    packages: readonly PackageSpec[],
  ): { readonly command: string; readonly args: readonly string[] } | undefined;
}
