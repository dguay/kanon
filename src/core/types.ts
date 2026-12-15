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

export interface DetectedPackageJson {
  readonly name: string | undefined;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly scripts: Readonly<Record<string, string>>;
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
}

export interface AgentTaskSpec {
  readonly generatorSkill: string;
  readonly maintainSkill: string | undefined;
  readonly templateVersion: number;
  readonly expectedPaths: readonly string[];
  readonly defaultCoveredPaths: readonly string[];
  readonly summary: string;
  readonly proofStandard: string;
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
}

export interface InstalledComponentRecord {
  readonly version: string;
  readonly options: Readonly<Record<string, unknown>>;
  readonly files: Readonly<Record<string, TrackedFileRecord>>;
  readonly ownedJsonKeys: Readonly<Record<string, readonly string[]>>;
  readonly skillNames?: readonly string[];
  readonly agentTask?: AgentTaskRecord;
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
}

export type PlannedOp =
  | {
      readonly kind: "noop";
      readonly componentId: ComponentId;
      readonly path: string;
      readonly reason: "up-to-date" | "repo-owned-exists";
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
