import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import {
  COMPONENT_IDS,
  MANIFEST_FILENAME,
  SKILL_MIRROR_TARGETS,
  type BrownfieldRecord,
  type ComponentId,
  type FileHash,
  type HybridAdoptionSpec,
  type InstalledComponentRecord,
  type KanonManifest,
  type MirrorConflictRecord,
} from "./types.js";

const fileHashSchema = z
  .string()
  .refine((value): value is FileHash => /^sha256:[a-f0-9]{64}$/.test(value), {
    message: "Expected sha256:<64 hex chars>",
  });

const ownershipSchema = z.enum(["managed", "merged", "scaffold-once"]);
const stackIdSchema = z.enum(["typescript", "python"]);
const packageManagerSchema = z.enum(["pnpm", "npm", "yarn", "bun"]);
const skillModeSchema = z.enum(["team-vendored", "personal-global"]);
const mirrorTargetSchema = z.enum(SKILL_MIRROR_TARGETS);
const mirrorStrategySchema = z.enum(["symlink", "copy"]);
const agentRunnerIdSchema = z.enum(["claude", "codex", "opencode", "copilot", "manual"]);

const agentRunnerConfigSchema = z.object({
  runner: agentRunnerIdSchema,
  model: z.string().min(1).optional(),
});

const trackedFileRecordSchema = z.object({
  ownership: ownershipSchema,
  baseHash: fileHashSchema,
  executable: z.boolean().optional(),
});

const mergeSyntaxSchema = z.enum(["js", "shell", "yaml", "package-script"]);

const staticConfigMergeTargetSchema = z.object({
  target: z.string().min(1),
  references: z.array(z.string().min(1)).min(1),
  syntax: mergeSyntaxSchema.optional(),
});

const staticConfigMergeSchema = z.object({
  target: z.string().min(1),
  references: z.array(z.string().min(1)).min(1),
  snippet: z.string(),
  syntax: mergeSyntaxSchema.optional(),
  extraTargets: z.array(staticConfigMergeTargetSchema).min(1).optional(),
});

const hybridAdoptionSchema = z.object({
  resolution: z.enum(["adopt", "audit"]),
  names: z.array(z.string().min(1)),
  requiredSections: z.array(z.string().min(1)).optional(),
});

const agentTaskRecordSchema = z.object({
  generatorSkill: z.string().min(1),
  maintainSkill: z.string().min(1).optional(),
  status: z.enum(["pending", "completed"]),
  templateVersion: z.number().int().positive(),
  expectedPaths: z.array(z.string()),
  coveredPaths: z.array(z.string()),
  summary: z.string(),
  proofStandard: z.string(),
  syncCommit: z.string().min(7).optional(),
  completedAt: z.string().optional(),
  note: z.string().optional(),
  merge: staticConfigMergeSchema.optional(),
  adoption: hybridAdoptionSchema.optional(),
});

const boundSkillSchema = z.object({
  name: z.string().min(1),
  path: z.string().min(1),
  origin: z.string().min(1).optional(),
});

const brownfieldRecordSchema = z.object({
  resolution: z.enum(["adopt", "merge", "audit", "separate", "replace"]),
  tool: z.string().min(1),
  paths: z.array(z.string()),
  backups: z.array(z.string()).optional(),
  upgradeMajor: z.boolean().optional(),
  skills: z.array(boundSkillSchema).optional(),
});

const mirrorConflictRecordSchema = z.object({
  resolution: z.enum(["promote", "adopt", "replace"]),
  backup: z.string().min(1).optional(),
});

const installedComponentSchema = z.object({
  version: z.string().min(1),
  options: z.record(z.string(), z.unknown()),
  files: z.record(z.string(), trackedFileRecordSchema),
  ownedJsonKeys: z.record(z.string(), z.array(z.string())),
  skillNames: z.array(z.string()).optional(),
  agentTask: agentTaskRecordSchema.optional(),
  brownfield: brownfieldRecordSchema.optional(),
});

const manifestSchema = z.object({
  schemaVersion: z.literal(1),
  kanonVersion: z.string().min(1),
  stack: z.object({
    languages: z.array(stackIdSchema),
    frameworks: z.array(z.string()),
    packageManager: packageManagerSchema,
  }),
  skills: z.object({
    mode: skillModeSchema,
    canonicalDir: z.string().min(1),
    mirrors: z.array(mirrorTargetSchema),
    mirrorStrategy: mirrorStrategySchema,
  }),
  agent: agentRunnerConfigSchema.optional(),
  components: z.record(z.string(), installedComponentSchema),
  mirrorConflicts: z.record(z.string(), mirrorConflictRecordSchema).optional(),
});

function isComponentId(value: string): value is ComponentId {
  return COMPONENT_IDS.some((id) => id === value);
}

function normalizeBrownfieldRecord(raw: z.infer<typeof brownfieldRecordSchema>): BrownfieldRecord {
  return {
    resolution: raw.resolution,
    tool: raw.tool,
    paths: raw.paths,
    ...(raw.backups !== undefined ? { backups: raw.backups } : {}),
    ...(raw.upgradeMajor !== undefined ? { upgradeMajor: raw.upgradeMajor } : {}),
    ...(raw.skills !== undefined
      ? {
          skills: raw.skills.map((skill) => ({
            name: skill.name,
            path: skill.path,
            ...(skill.origin !== undefined ? { origin: skill.origin } : {}),
          })),
        }
      : {}),
  };
}

function normalizeAdoption(raw: z.infer<typeof hybridAdoptionSchema>): HybridAdoptionSpec {
  return {
    resolution: raw.resolution,
    names: raw.names,
    ...(raw.requiredSections !== undefined ? { requiredSections: raw.requiredSections } : {}),
  };
}

function normalizeComponentRecord(
  raw: z.infer<typeof installedComponentSchema>,
): InstalledComponentRecord {
  const files: Record<string, { ownership: "managed" | "merged" | "scaffold-once"; baseHash: FileHash; executable?: boolean }> = {};
  for (const [filePath, rec] of Object.entries(raw.files)) {
    files[filePath] = {
      ownership: rec.ownership,
      baseHash: rec.baseHash,
      ...(rec.executable !== undefined ? { executable: rec.executable } : {}),
    };
  }

  return {
    version: raw.version,
    options: raw.options,
    files,
    ownedJsonKeys: raw.ownedJsonKeys,
    ...(raw.skillNames !== undefined ? { skillNames: raw.skillNames } : {}),
    ...(raw.agentTask !== undefined
      ? {
          agentTask: {
            generatorSkill: raw.agentTask.generatorSkill,
            ...(raw.agentTask.maintainSkill !== undefined
              ? { maintainSkill: raw.agentTask.maintainSkill }
              : {}),
            status: raw.agentTask.status,
            templateVersion: raw.agentTask.templateVersion,
            expectedPaths: raw.agentTask.expectedPaths,
            coveredPaths: raw.agentTask.coveredPaths,
            summary: raw.agentTask.summary,
            proofStandard: raw.agentTask.proofStandard,
            ...(raw.agentTask.syncCommit !== undefined
              ? { syncCommit: raw.agentTask.syncCommit }
              : {}),
            ...(raw.agentTask.completedAt !== undefined
              ? { completedAt: raw.agentTask.completedAt }
              : {}),
            ...(raw.agentTask.note !== undefined ? { note: raw.agentTask.note } : {}),
            ...(raw.agentTask.merge !== undefined
              ? {
                  merge: {
                    target: raw.agentTask.merge.target,
                    references: raw.agentTask.merge.references,
                    snippet: raw.agentTask.merge.snippet,
                    ...(raw.agentTask.merge.syntax !== undefined ? { syntax: raw.agentTask.merge.syntax } : {}),
                    ...(raw.agentTask.merge.extraTargets !== undefined
                      ? {
                          extraTargets: raw.agentTask.merge.extraTargets.map((extra) => ({
                            target: extra.target,
                            references: extra.references,
                            ...(extra.syntax !== undefined ? { syntax: extra.syntax } : {}),
                          })),
                        }
                      : {}),
                  },
                }
              : {}),
            ...(raw.agentTask.adoption !== undefined ? { adoption: normalizeAdoption(raw.agentTask.adoption) } : {}),
          },
        }
      : {}),
    ...(raw.brownfield !== undefined ? { brownfield: normalizeBrownfieldRecord(raw.brownfield) } : {}),
  };
}

export function loadManifest(rootDir: string): KanonManifest | undefined {
  const manifestPath = resolve(rootDir, MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    return undefined;
  }

  const rawText = readFileSync(manifestPath, "utf8");
  const rawJson: unknown = JSON.parse(rawText);
  const parsed = manifestSchema.parse(rawJson);

  const components: Partial<Record<ComponentId, InstalledComponentRecord>> = {};
  for (const [key, value] of Object.entries(parsed.components)) {
    if (isComponentId(key)) {
      components[key] = normalizeComponentRecord(value);
    }
  }

  const agent =
    parsed.agent !== undefined
      ? {
          runner: parsed.agent.runner,
          ...(parsed.agent.model !== undefined ? { model: parsed.agent.model } : {}),
        }
      : undefined;

  const mirrorConflicts =
    parsed.mirrorConflicts !== undefined ? normalizeMirrorConflicts(parsed.mirrorConflicts) : undefined;

  return {
    schemaVersion: parsed.schemaVersion,
    kanonVersion: parsed.kanonVersion,
    stack: parsed.stack,
    skills: parsed.skills,
    ...(agent !== undefined ? { agent } : {}),
    components,
    ...(mirrorConflicts !== undefined ? { mirrorConflicts } : {}),
  };
}

function normalizeMirrorConflicts(
  raw: Readonly<Record<string, z.infer<typeof mirrorConflictRecordSchema>>>,
): Record<string, MirrorConflictRecord> {
  const out: Record<string, MirrorConflictRecord> = {};
  for (const [path, rec] of Object.entries(raw).sort(([a], [b]) => a.localeCompare(b))) {
    out[path] = {
      resolution: rec.resolution,
      ...(rec.backup !== undefined ? { backup: rec.backup } : {}),
    };
  }
  return out;
}

export function serializeManifest(manifest: KanonManifest): string {
  const sortedComponents: Partial<Record<ComponentId, InstalledComponentRecord>> = {};
  for (const id of COMPONENT_IDS) {
    const record = manifest.components[id];
    if (record !== undefined) {
      const sortedFiles = Object.fromEntries(
        Object.entries(record.files).sort(([a], [b]) => a.localeCompare(b)),
      );
      const sortedJsonKeys = Object.fromEntries(
        Object.entries(record.ownedJsonKeys).sort(([a], [b]) => a.localeCompare(b)),
      );
      sortedComponents[id] = {
        ...record,
        files: sortedFiles,
        ownedJsonKeys: sortedJsonKeys,
      };
    }
  }

  const normalized: KanonManifest = {
    schemaVersion: manifest.schemaVersion,
    kanonVersion: manifest.kanonVersion,
    stack: manifest.stack,
    skills: manifest.skills,
    ...(manifest.agent !== undefined ? { agent: manifest.agent } : {}),
    components: sortedComponents,
    ...(manifest.mirrorConflicts !== undefined && Object.keys(manifest.mirrorConflicts).length > 0
      ? { mirrorConflicts: normalizeMirrorConflicts(manifest.mirrorConflicts) }
      : {}),
  };

  return `${JSON.stringify(normalized, null, 2)}\n`;
}

export function saveManifest(rootDir: string, manifest: KanonManifest): void {
  const manifestPath = resolve(rootDir, MANIFEST_FILENAME);
  writeFileSync(manifestPath, serializeManifest(manifest), "utf8");
}

export function getGitHead(rootDir: string): string | undefined {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return sha.length >= 7 ? sha : undefined;
  } catch {
    return undefined;
  }
}

export function countCommitsSince(
  rootDir: string,
  syncCommit: string,
  coveredPaths: readonly string[],
): number {
  const pathspecs = coveredPaths.map((pattern) =>
    pattern.includes("*") ? `:(glob)${pattern}` : pattern,
  );
  const args =
    pathspecs.length > 0
      ? ["rev-list", "--count", `${syncCommit}..HEAD`, "--", ...pathspecs]
      : ["rev-list", "--count", `${syncCommit}..HEAD`];
  try {
    const out = execFileSync("git", args, {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const count = Number.parseInt(out, 10);
    return Number.isNaN(count) ? 0 : count;
  } catch {
    return 0;
  }
}
