import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { saveManifest, serializeManifest } from "./manifest.js";
import { syncSkillMirrors } from "./patchers/mirror.js";
import type {
  ComponentId,
  ConflictResolution,
  InstalledComponentRecord,
  KanonManifest,
  PlannedOp,
  ReconciliationPlan,
  StackAdapter,
} from "./types.js";

export interface ApplyOptions {
  readonly dryRun?: boolean;
  readonly skipInstall?: boolean;
  readonly forceConflicts?: boolean;
  readonly stackAdapter?: StackAdapter;
  readonly resolveConflict?: (
    op: Extract<PlannedOp, { kind: "conflict" }>,
  ) => Promise<ConflictResolution> | ConflictResolution;
}

export interface ApplyResult {
  readonly writtenFiles: readonly string[];
  readonly skippedConflicts: readonly string[];
  readonly backupFiles: readonly string[];
  readonly installedPackages: readonly string[];
  readonly mirroredSkills: readonly string[];
  readonly manifestChanged: boolean;
  readonly hadUnresolvedConflicts: boolean;
}

function writeAtomicFile(rootDir: string, relativePath: string, content: string, executable?: boolean): void {
  const abs = resolve(rootDir, relativePath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
  if (executable === true) {
    chmodSync(abs, 0o755);
  }
}

export async function applyPlan(
  plan: ReconciliationPlan,
  options: ApplyOptions = {},
): Promise<ApplyResult> {
  const writtenFiles: string[] = [];
  const skippedConflicts: string[] = [];
  const backupFiles: string[] = [];
  const installedPackages: string[] = [];
  const mirroredSkills: string[] = [];

  if (options.dryRun === true) {
    return {
      writtenFiles,
      skippedConflicts: plan.operations
        .filter((op): op is Extract<PlannedOp, { kind: "conflict" }> => op.kind === "conflict")
        .map((op) => op.path),
      backupFiles,
      installedPackages,
      mirroredSkills,
      manifestChanged: false,
      hadUnresolvedConflicts: plan.counts.conflict > 0,
    };
  }

  // Mutable copy of component file records so overwritten conflicts update baseHash cleanly.
  const updatedComponents: Partial<Record<ComponentId, InstalledComponentRecord>> = {
    ...plan.nextManifest.components,
  };

  for (const op of plan.operations) {
    switch (op.kind) {
      case "noop":
      case "adopt":
      case "local-drift":
      case "queue-agent":
      case "flag-stale-agent":
        break;

      case "replace": {
        // Move (never copy) so the tool cannot see two competing configs; the planner already picked a free name.
        const absSrc = resolve(plan.rootDir, op.path);
        const absBackup = resolve(plan.rootDir, op.backupPath);
        if (existsSync(absSrc)) {
          if (existsSync(absBackup)) {
            throw new Error(`Refusing to overwrite existing backup ${op.backupPath}; re-run kanon to re-plan.`);
          }
          mkdirSync(dirname(absBackup), { recursive: true });
          renameSync(absSrc, absBackup);
          backupFiles.push(op.backupPath);
        }
        break;
      }

      case "create":
        writeAtomicFile(plan.rootDir, op.path, op.content, op.executable);
        writtenFiles.push(op.path);
        break;

      case "upgrade":
        writeAtomicFile(plan.rootDir, op.path, op.content, op.executable);
        writtenFiles.push(op.path);
        break;

      case "patch-json":
      case "patch-marker":
        writeAtomicFile(plan.rootDir, op.path, op.nextContent);
        writtenFiles.push(op.path);
        break;

      case "conflict": {
        let decision: ConflictResolution;
        if (options.forceConflicts === true) {
          decision = "overwrite";
        } else if (options.resolveConflict !== undefined) {
          decision = await options.resolveConflict(op);
        } else {
          decision = "skip";
        }

        if (decision === "backup-overwrite") {
          const absSrc = resolve(plan.rootDir, op.path);
          const backupRel = `${op.path}.kanon.bak`;
          if (existsSync(absSrc)) {
            copyFileSync(absSrc, resolve(plan.rootDir, backupRel));
            backupFiles.push(backupRel);
          }
          writeAtomicFile(plan.rootDir, op.path, op.desiredContent, op.executable);
          writtenFiles.push(op.path);
          const comp = updatedComponents[op.componentId];
          if (comp !== undefined) {
            updatedComponents[op.componentId] = {
              ...comp,
              files: {
                ...comp.files,
                [op.path]: {
                  ownership: "managed",
                  baseHash: op.desiredHash,
                  ...(op.executable !== undefined ? { executable: op.executable } : {}),
                },
              },
            };
          }
        } else if (decision === "overwrite") {
          writeAtomicFile(plan.rootDir, op.path, op.desiredContent, op.executable);
          writtenFiles.push(op.path);
          const comp = updatedComponents[op.componentId];
          if (comp !== undefined) {
            updatedComponents[op.componentId] = {
              ...comp,
              files: {
                ...comp.files,
                [op.path]: {
                  ownership: "managed",
                  baseHash: op.desiredHash,
                  ...(op.executable !== undefined ? { executable: op.executable } : {}),
                },
              },
            };
          }
        } else {
          skippedConflicts.push(op.path);
        }
        break;
      }

      case "install-packages": {
        if (options.skipInstall === true || options.stackAdapter === undefined) {
          break;
        }
        const allPackages = [...op.devPackages, ...op.prodPackages];
        const cmd = options.stackAdapter.buildInstallCommand(op.packageManager, allPackages);
        if (cmd !== undefined) {
          execFileSync(cmd.command, [...cmd.args], {
            cwd: plan.rootDir,
            stdio: "inherit",
          });
          for (const pkg of allPackages) {
            installedPackages.push(pkg.name);
          }
        }
        break;
      }

      case "mirror-skills": {
        const result = syncSkillMirrors(
          plan.rootDir,
          op.canonicalDir,
          op.mirrors,
          op.skillNames,
          op.strategy,
        );
        mirroredSkills.push(...result.synced);
        break;
      }

      default: {
        const _exhaustive: never = op;
        return _exhaustive;
      }
    }
  }

  const finalManifest: KanonManifest = {
    ...plan.nextManifest,
    components: updatedComponents,
  };

  const manifestAbs = resolve(plan.rootDir, ".kanon.json");
  const nextManifestText = serializeManifest(finalManifest);
  const existingManifestText = existsSync(manifestAbs)
    ? await import("node:fs").then((fs) => fs.readFileSync(manifestAbs, "utf8"))
    : undefined;
  const manifestChanged = existingManifestText !== nextManifestText;

  if (manifestChanged) {
    saveManifest(plan.rootDir, finalManifest);
  }

  return {
    writtenFiles,
    skippedConflicts,
    backupFiles,
    installedPackages,
    mirroredSkills,
    manifestChanged,
    hadUnresolvedConflicts: skippedConflicts.length > 0,
  };
}
