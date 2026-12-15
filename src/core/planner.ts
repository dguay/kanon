import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { backupPathFor, resolveBrownfield } from "./brownfield.js";
import {
  placeBoundSkills,
  planAdoptedSkillMirrors,
  restrictAdoptedMirrorConflicts,
} from "./hybrid-adoption.js";
import { countCommitsSince } from "./manifest.js";
import { planMirrorConflicts } from "./mirror-conflicts.js";
import { inspectMirrorPath } from "./patchers/mirror.js";
import { applyJsonPatch } from "./patchers/json.js";
import { applyMarkerPatch } from "./patchers/markers.js";
import {
  COMPONENT_IDS,
  KANON_VERSION,
  MANIFEST_SCHEMA_VERSION,
  hashContent,
  type AgentRunnerConfig,
  type AgentTaskRecord,
  type BrownfieldChoice,
  type BrownfieldRecord,
  type ComponentDefinition,
  type ComponentId,
  type InstalledComponentRecord,
  type KanonManifest,
  type MirrorConflictResolution,
  type MirrorPathState,
  type PackageSpec,
  type PlannedOp,
  type ReconciliationPlan,
  type RepoFacts,
  type SkillsConfig,
  type TrackedFileRecord,
} from "./types.js";

export interface PlanInput {
  readonly facts: RepoFacts;
  readonly manifest: KanonManifest | undefined;
  readonly selectedComponents: readonly ComponentId[];
  readonly optionsByComponent: ReadonlyMap<ComponentId, Record<string, unknown>>;
  /** Explicit brownfield resolutions (wizard answers). Omitted Components keep their recorded or default one. */
  readonly brownfieldChoices?: ReadonlyMap<ComponentId, BrownfieldChoice>;
  /** Explicit skill mirror conflict resolutions keyed by mirror target path (e.g. `.claude/skills/correct`). */
  readonly mirrorChoices?: ReadonlyMap<string, MirrorConflictResolution>;
  readonly skills: SkillsConfig;
  readonly agent?: AgentRunnerConfig;
  readonly registry: readonly ComponentDefinition[];
  readonly templatesDir: string;
  readonly readDiskFile?: (relativePath: string) => string | undefined;
  /** Read-only lstat-style view of a mirror path; defaults to inspecting the repository on disk. */
  readonly readMirrorPath?: (relativePath: string) => MirrorPathState;
  readonly countDriftCommits?: (syncCommit: string, coveredPaths: readonly string[]) => number;
}

function defaultReadDiskFile(rootDir: string): (relativePath: string) => string | undefined {
  return (relativePath: string) => {
    const abs = resolve(rootDir, relativePath);
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      return undefined;
    }
    return readFileSync(abs, "utf8");
  };
}

export function computePlan(input: PlanInput): ReconciliationPlan {
  const readDisk = input.readDiskFile ?? defaultReadDiskFile(input.facts.rootDir);
  const countDrift =
    input.countDriftCommits ??
    ((syncCommit: string, coveredPaths: readonly string[]) =>
      countCommitsSince(input.facts.rootDir, syncCommit, coveredPaths));

  const selectedSet = new Set<ComponentId>(input.selectedComponents);

  // Order strictly by Poteto Pyramid layer (1 -> 5), then registry declaration order.
  const orderedDefs = input.registry.filter((def) => selectedSet.has(def.id));

  // Pre-validate options for every selected component so cross-component readers (e.g. AGENTS.md) see resolved options.
  const resolvedOptions = new Map<ComponentId, Record<string, unknown>>();
  for (const def of orderedDefs) {
    const existingOpts = input.manifest?.components[def.id]?.options;
    const suppliedOpts = input.optionsByComponent.get(def.id);
    const mergedRaw = {
      ...def.defaultOptions(input.facts),
      ...(existingOpts ?? {}),
      ...(suppliedOpts ?? {}),
    };
    const validated = def.optionsSchema.parse(mergedRaw);
    resolvedOptions.set(def.id, validated);
  }

  const operations: PlannedOp[] = [];
  const nextComponents: Partial<Record<ComponentId, InstalledComponentRecord>> = {};
  const pendingDevPackages = new Map<string, PackageSpec>();
  const pendingProdPackages = new Map<string, PackageSpec>();
  const allSkillNames = new Set<string>();

  // Track virtual file states across multiple patches to the same file (e.g. package.json or .gitignore).
  const virtualFileContents = new Map<string, string | undefined>();
  function getCurrentContent(relativePath: string): string | undefined {
    if (virtualFileContents.has(relativePath)) {
      return virtualFileContents.get(relativePath);
    }
    const content = readDisk(relativePath);
    virtualFileContents.set(relativePath, content);
    return content;
  }

  const existingDeps = new Set<string>([
    ...Object.keys(input.facts.packageJson?.dependencies ?? {}),
    ...Object.keys(input.facts.packageJson?.devDependencies ?? {}),
  ]);

  const readMirrorPath =
    input.readMirrorPath ?? ((relativePath: string) => inspectMirrorPath(input.facts.rootDir, relativePath));
  const pathPresent = (relativePath: string): boolean =>
    getCurrentContent(relativePath) !== undefined || readMirrorPath(relativePath).kind !== "missing";

  // Brownfield decisions first: adopted skills found only in a mirror folder are placed (kept or promoted) before any
  // Blueprint indexes their paths.
  const resolvedBrownfield = orderedDefs.map((def) => {
    const resolved = resolveBrownfield({
      def,
      facts: input.facts,
      templatesDir: input.templatesDir,
      prevRecord: input.manifest?.components[def.id],
      choice: input.brownfieldChoices?.get(def.id),
      ...(input.manifest !== undefined ? { manifest: input.manifest } : {}),
    });
    if (resolved === undefined) return undefined;
    const record = placeBoundSkills(resolved.record, {
      canonicalDir: input.skills.canonicalDir,
      readPathState: readMirrorPath,
      mirrorChoices: input.mirrorChoices,
      previous: input.manifest?.mirrorConflicts,
    });
    return { ...resolved, record };
  });
  const allBrownfield = new Map<ComponentId, BrownfieldRecord>();
  orderedDefs.forEach((def, index) => {
    const record = resolvedBrownfield[index]?.record;
    if (record !== undefined) allBrownfield.set(def.id, record);
  });

  // Blueprints are pure, so compute them all up front: skill mirror conflicts must be planned (and promotions modeled)
  // before any canonical skill file is planned.
  const prepared = orderedDefs.map((def, index) => {
    const options = resolvedOptions.get(def.id) ?? def.defaultOptions(input.facts);
    const prevComponent = input.manifest?.components[def.id];
    const brownfield = resolvedBrownfield[index];
    const blueprint = def.planArtifacts({
      facts: input.facts,
      options,
      skills: input.skills,
      selectedComponents: selectedSet,
      allOptions: resolvedOptions,
      templatesDir: input.templatesDir,
      allBrownfield,
      ...(brownfield !== undefined ? { brownfield: brownfield.record } : {}),
    });
    return { def, options, prevComponent, brownfield, blueprint };
  });

  // 0a. Skill mirror collisions (pure detection; resolved only by explicit or recorded decisions).
  const skillOwners = new Map<string, ComponentId>();
  for (const { def, blueprint } of prepared) {
    for (const skillName of blueprint.skillNames ?? []) {
      if (!skillOwners.has(skillName)) skillOwners.set(skillName, def.id);
    }
  }
  for (const id of COMPONENT_IDS) {
    if (selectedSet.has(id)) continue;
    for (const skillName of input.manifest?.components[id]?.skillNames ?? []) {
      if (!skillOwners.has(skillName)) skillOwners.set(skillName, id);
    }
  }
  const mirrorPlan =
    input.skills.mirrors.length > 0 && skillOwners.size > 0
      ? planMirrorConflicts({
          skills: input.skills,
          skillOwners,
          readPathState: readMirrorPath,
          previous: input.manifest?.mirrorConflicts,
          choices: input.mirrorChoices,
        })
      : undefined;
  // 0b. Adopted skills found only in a mirror folder kanon does not mirror into: same Promote & link back flow.
  const adoptedMirrors = planAdoptedSkillMirrors({
    skills: input.skills,
    records: allBrownfield,
    canonicalDir: input.skills.canonicalDir,
    readPathState: readMirrorPath,
    mirrorChoices: input.mirrorChoices,
    previous: input.manifest?.mirrorConflicts,
  });
  operations.push(
    ...(mirrorPlan?.operations ?? []).map((op) => restrictAdoptedMirrorConflicts(op, adoptedMirrors.origins)),
    ...adoptedMirrors.operations.map((op) => restrictAdoptedMirrorConflicts(op, adoptedMirrors.origins)),
  );
  {
    const promotions = new Map([...(mirrorPlan?.promotions ?? []), ...adoptedMirrors.promotions]);
    // A promoted directory becomes the canonical skill: model its files so kanon's own writes surface as conflicts.
    for (const [mirrorPath, canonicalPath] of promotions) {
      for (const { blueprint } of prepared) {
        for (const desired of blueprint.files) {
          if (desired.path.startsWith(`${canonicalPath}/`)) {
            const suffix = desired.path.slice(canonicalPath.length);
            virtualFileContents.set(desired.path, readDisk(`${mirrorPath}${suffix}`));
          }
        }
      }
    }
  }

  for (const { def, options, prevComponent, brownfield, blueprint } of prepared) {

    const trackedFiles: Record<string, TrackedFileRecord> = {
      ...(prevComponent?.files ?? {}),
    };
    const ownedJsonKeys: Record<string, readonly string[]> = {
      ...(prevComponent?.ownedJsonKeys ?? {}),
    };

    // 0. Brownfield: surface adoption and move replaced configs aside before kanon scaffolds its own.
    let nextBrownfield: BrownfieldRecord | undefined = brownfield?.record;
    if (brownfield !== undefined) {
      const { record } = brownfield;
      const prevResolution = prevComponent?.brownfield?.resolution;
      const previouslyAdopted = new Set(
        prevResolution !== undefined && prevResolution !== "replace" && prevResolution !== "merge"
          ? prevComponent?.brownfield?.paths
          : [],
      );
      if (record.resolution === "adopt" || record.resolution === "audit" || record.resolution === "separate") {
        const reason =
          record.resolution === "audit"
            ? "audit"
            : record.resolution === "separate"
              ? "kept-alongside"
              : brownfield.fellBackFromMajorMismatch
                ? "major-mismatch"
                : "selected";
        for (const adoptedPath of record.paths) {
          if (!brownfield.fresh || previouslyAdopted.has(adoptedPath)) {
            operations.push({ kind: "noop", componentId: def.id, path: adoptedPath, reason: "adopted" });
          } else {
            operations.push({ kind: "adopt", componentId: def.id, path: adoptedPath, tool: record.tool, reason });
          }
        }
      } else if (record.resolution === "replace" && brownfield.fresh) {
        const backups: string[] = [];
        for (const replacedPath of record.paths) {
          if (!pathPresent(replacedPath) || trackedFiles[replacedPath] !== undefined) {
            continue;
          }
          const existing = getCurrentContent(replacedPath);
          let attempt = 0;
          while (pathPresent(backupPathFor(replacedPath, attempt))) {
            attempt += 1;
          }
          const backupPath = backupPathFor(replacedPath, attempt);
          operations.push({
            kind: "replace",
            componentId: def.id,
            path: replacedPath,
            backupPath,
            tool: record.tool,
          });
          virtualFileContents.set(backupPath, existing);
          virtualFileContents.set(replacedPath, undefined);
          // A replaced skill directory: kanon's own files inside it are written fresh.
          for (const desired of blueprint.files) {
            if (desired.path.startsWith(`${replacedPath}/`)) virtualFileContents.set(desired.path, undefined);
          }
          backups.push(backupPath);
        }
        const keptBackups = backups.length > 0 ? backups : (prevComponent?.brownfield?.backups ?? []);
        nextBrownfield = {
          ...record,
          ...(keptBackups.length > 0 ? { backups: keptBackups } : {}),
        };
      }
    }

    // 1. Direct desired files (managed | scaffold-once)
    for (const desired of blueprint.files) {
      const desiredHash = hashContent(desired.content);
      const diskContent = getCurrentContent(desired.path);
      const prevTracked = prevComponent?.files[desired.path];

      if (desired.ownership === "scaffold-once") {
        if (diskContent === undefined) {
          operations.push({
            kind: "create",
            componentId: def.id,
            path: desired.path,
            ownership: "scaffold-once",
            content: desired.content,
            hash: desiredHash,
            ...(desired.executable !== undefined ? { executable: desired.executable } : {}),
          });
          virtualFileContents.set(desired.path, desired.content);
          trackedFiles[desired.path] = {
            ownership: "scaffold-once",
            baseHash: desiredHash,
            ...(desired.executable !== undefined ? { executable: desired.executable } : {}),
          };
        } else {
          operations.push({
            kind: "noop",
            componentId: def.id,
            path: desired.path,
            reason: "repo-owned-exists",
          });
          if (trackedFiles[desired.path] === undefined) {
            trackedFiles[desired.path] = {
              ownership: "scaffold-once",
              baseHash: hashContent(diskContent),
              ...(desired.executable !== undefined ? { executable: desired.executable } : {}),
            };
          }
        }
        continue;
      }

      // ownership === "managed"
      if (diskContent === undefined) {
        operations.push({
          kind: "create",
          componentId: def.id,
          path: desired.path,
          ownership: "managed",
          content: desired.content,
          hash: desiredHash,
          ...(desired.executable !== undefined ? { executable: desired.executable } : {}),
        });
        virtualFileContents.set(desired.path, desired.content);
        trackedFiles[desired.path] = {
          ownership: "managed",
          baseHash: desiredHash,
          ...(desired.executable !== undefined ? { executable: desired.executable } : {}),
        };
        continue;
      }

      const diskHash = hashContent(diskContent);
      if (diskHash === desiredHash) {
        operations.push({
          kind: "noop",
          componentId: def.id,
          path: desired.path,
          reason: "up-to-date",
        });
        trackedFiles[desired.path] = {
          ownership: "managed",
          baseHash: desiredHash,
          ...(desired.executable !== undefined ? { executable: desired.executable } : {}),
        };
        continue;
      }

      if (prevTracked !== undefined && diskHash === prevTracked.baseHash) {
        // Untouched locally, template updated -> clean automatic upgrade
        operations.push({
          kind: "upgrade",
          componentId: def.id,
          path: desired.path,
          fromHash: prevTracked.baseHash,
          toHash: desiredHash,
          content: desired.content,
          ...(desired.executable !== undefined ? { executable: desired.executable } : {}),
        });
        virtualFileContents.set(desired.path, desired.content);
        trackedFiles[desired.path] = {
          ownership: "managed",
          baseHash: desiredHash,
          ...(desired.executable !== undefined ? { executable: desired.executable } : {}),
        };
      } else if (prevTracked !== undefined && desiredHash === prevTracked.baseHash) {
        // Template did not change, user modified managed file locally
        operations.push({
          kind: "local-drift",
          componentId: def.id,
          path: desired.path,
          baseHash: prevTracked.baseHash,
          diskHash,
        });
      } else {
        // Both local edits (or unmanaged pre-existing file) and template differ -> conflict
        operations.push({
          kind: "conflict",
          componentId: def.id,
          path: desired.path,
          baseHash: prevTracked?.baseHash ?? diskHash,
          diskHash,
          desiredContent: desired.content,
          desiredHash,
          ...(desired.executable !== undefined ? { executable: desired.executable } : {}),
        });
      }
    }

    // 2. Structured JSON patches (merged ownership)
    for (const jsonPatch of blueprint.jsonPatches ?? []) {
      const diskContent = getCurrentContent(jsonPatch.path);
      if (diskContent === undefined && jsonPatch.createIfMissing !== true) {
        continue;
      }
      const result = applyJsonPatch(diskContent, jsonPatch);
      ownedJsonKeys[jsonPatch.path] = result.ownedKeys;

      if (!result.changed) {
        operations.push({
          kind: "noop",
          componentId: def.id,
          path: jsonPatch.path,
          reason: "up-to-date",
        });
        trackedFiles[jsonPatch.path] = {
          ownership: "merged",
          baseHash: hashContent(result.nextContent),
        };
      } else {
        const nextHash = hashContent(result.nextContent);
        operations.push({
          kind: "patch-json",
          componentId: def.id,
          path: jsonPatch.path,
          ownedKeys: result.ownedKeys,
          changedKeys: result.changedKeys,
          nextContent: result.nextContent,
          hash: nextHash,
        });
        virtualFileContents.set(jsonPatch.path, result.nextContent);
        trackedFiles[jsonPatch.path] = {
          ownership: "merged",
          baseHash: nextHash,
        };
      }
    }

    // 3. Delimited marker patches (merged ownership)
    for (const markerPatch of blueprint.markerPatches ?? []) {
      const diskContent = getCurrentContent(markerPatch.path);
      const result = applyMarkerPatch(diskContent, markerPatch);
      const nextHash = hashContent(result.nextContent);

      if (!result.changed) {
        operations.push({
          kind: "noop",
          componentId: def.id,
          path: markerPatch.path,
          reason: "up-to-date",
        });
      } else {
        operations.push({
          kind: "patch-marker",
          componentId: def.id,
          path: markerPatch.path,
          markerId: markerPatch.markerId,
          nextContent: result.nextContent,
          hash: nextHash,
        });
        virtualFileContents.set(markerPatch.path, result.nextContent);
      }

      trackedFiles[markerPatch.path] = {
        ownership: "merged",
        baseHash: nextHash,
      };
    }

    // 4. Packages to install (deduped, skip already installed)
    for (const pkg of blueprint.packages ?? []) {
      if (existingDeps.has(pkg.name) && pkg.forceInstall !== true) {
        continue;
      }
      if (pkg.dev) {
        pendingDevPackages.set(pkg.name, pkg);
      } else {
        pendingProdPackages.set(pkg.name, pkg);
      }
    }

    // 5. Track skill names for mirroring
    for (const skillName of blueprint.skillNames ?? []) {
      allSkillNames.add(skillName);
    }

    // 6. Hybrid agent task queueing & staleness check
    let nextAgentTask: AgentTaskRecord | undefined = prevComponent?.agentTask;
    if (blueprint.agentTask === undefined && nextAgentTask?.merge !== undefined) {
      // The Component no longer asks for Merge/wire preset (e.g. switched to adopt or replace): drop the merge task.
      nextAgentTask = undefined;
    }
    if (blueprint.agentTask !== undefined) {
      const spec = blueprint.agentTask;
      // A fresh Hybrid Adoption decision (first install or explicit reconfiguration, into or out of an adoption)
      // restarts the task from scratch.
      const restartForAdoption =
        brownfield?.fresh === true && (spec.adoption !== undefined || prevComponent?.agentTask?.adoption !== undefined);
      const prevTask = restartForAdoption ? undefined : prevComponent?.agentTask;
      const mergeField = {
        ...(spec.merge !== undefined ? { merge: spec.merge } : {}),
        ...(spec.adoption !== undefined ? { adoption: spec.adoption } : {}),
      };
      if (prevTask === undefined && spec.adoption?.resolution === "adopt") {
        // Adopt as-is: the existing artifact is already proven by the repository; stamp it at HEAD so Phase 2 skips it
        // and later source drift flows through the regular syncCommit staleness path.
        nextAgentTask = {
          generatorSkill: spec.generatorSkill,
          ...(spec.maintainSkill !== undefined ? { maintainSkill: spec.maintainSkill } : {}),
          status: "completed",
          templateVersion: spec.templateVersion,
          expectedPaths: spec.expectedPaths,
          coveredPaths: spec.defaultCoveredPaths,
          summary: spec.summary,
          proofStandard: spec.proofStandard,
          ...(input.facts.gitHead !== undefined ? { syncCommit: input.facts.gitHead } : {}),
          note: "Adopted as-is by kanon",
          ...mergeField,
        };
      } else if (prevTask === undefined) {
        const queued: AgentTaskRecord = {
          generatorSkill: spec.generatorSkill,
          ...(spec.maintainSkill !== undefined ? { maintainSkill: spec.maintainSkill } : {}),
          status: "pending",
          templateVersion: spec.templateVersion,
          expectedPaths: spec.expectedPaths,
          coveredPaths: spec.defaultCoveredPaths,
          summary: spec.summary,
          proofStandard: spec.proofStandard,
          ...mergeField,
        };
        nextAgentTask = queued;
        operations.push({
          kind: "queue-agent",
          componentId: def.id,
          skill: spec.generatorSkill,
          reason: "new",
          task: queued,
        });
      } else if (prevTask.status === "pending") {
        const updatedPending: AgentTaskRecord = {
          ...prevTask,
          generatorSkill: spec.generatorSkill,
          ...(spec.maintainSkill !== undefined ? { maintainSkill: spec.maintainSkill } : {}),
          templateVersion: spec.templateVersion,
          expectedPaths: spec.expectedPaths,
          summary: spec.summary,
          proofStandard: spec.proofStandard,
          ...mergeField,
        };
        nextAgentTask = updatedPending;
        operations.push({
          kind: "queue-agent",
          componentId: def.id,
          skill: spec.generatorSkill,
          reason: prevTask.templateVersion < spec.templateVersion ? "schema-upgrade" : "new",
          task: updatedPending,
        });
      } else if (prevTask.templateVersion < spec.templateVersion) {
        const upgradedTask: AgentTaskRecord = {
          ...prevTask,
          status: "pending",
          templateVersion: spec.templateVersion,
          summary: spec.summary,
          proofStandard: spec.proofStandard,
          ...mergeField,
        };
        nextAgentTask = upgradedTask;
        operations.push({
          kind: "queue-agent",
          componentId: def.id,
          skill: spec.maintainSkill ?? spec.generatorSkill,
          reason: "schema-upgrade",
          task: upgradedTask,
        });
      } else if (prevTask.syncCommit !== undefined && spec.maintainSkill !== undefined) {
        const commitsBehind = countDrift(prevTask.syncCommit, prevTask.coveredPaths);
        if (commitsBehind > 0) {
          operations.push({
            kind: "flag-stale-agent",
            componentId: def.id,
            maintainSkill: spec.maintainSkill,
            commitsBehind,
            syncCommit: prevTask.syncCommit,
            coveredPaths: prevTask.coveredPaths,
          });
        }
      }
    }

    nextComponents[def.id] = {
      version: KANON_VERSION,
      options,
      files: trackedFiles,
      ownedJsonKeys,
      ...(blueprint.skillNames !== undefined && blueprint.skillNames.length > 0
        ? { skillNames: blueprint.skillNames }
        : {}),
      ...(nextAgentTask !== undefined ? { agentTask: nextAgentTask } : {}),
      ...(nextBrownfield !== undefined ? { brownfield: nextBrownfield } : {}),
    };
  }

  // Normalize baseHash on shared merged files (e.g. package.json, .gitignore) to the final post-plan content
  // so every component records the exact final disk hash and Run 2 produces zero manifest diff.
  for (const id of COMPONENT_IDS) {
    const rec = nextComponents[id];
    if (rec === undefined) continue;
    let updatedFiles: Record<string, TrackedFileRecord> | undefined;
    for (const [filePath, tracked] of Object.entries(rec.files)) {
      if (tracked.ownership !== "merged") continue;
      const finalContent = virtualFileContents.get(filePath);
      if (finalContent === undefined) continue;
      const finalHash = hashContent(finalContent);
      if (tracked.baseHash !== finalHash) {
        if (updatedFiles === undefined) {
          updatedFiles = { ...rec.files };
        }
        updatedFiles[filePath] = { ...tracked, baseHash: finalHash };
      }
    }
    if (updatedFiles !== undefined) {
      nextComponents[id] = { ...rec, files: updatedFiles };
    }
  }

  // Preserve previously installed components when a partial selection is reconciled.
  if (input.manifest !== undefined) {
    for (const id of COMPONENT_IDS) {
      const prevRec = input.manifest.components[id];
      if (prevRec !== undefined && nextComponents[id] === undefined) {
        nextComponents[id] = prevRec;
        for (const skillName of prevRec.skillNames ?? []) {
          allSkillNames.add(skillName);
        }
      }
    }
  }

  if (pendingDevPackages.size > 0 || pendingProdPackages.size > 0) {
    operations.push({
      kind: "install-packages",
      packageManager: input.facts.packageManager,
      devPackages: [...pendingDevPackages.values()],
      prodPackages: [...pendingProdPackages.values()],
    });
  }

  if (input.skills.mirrors.length > 0 && allSkillNames.size > 0) {
    operations.push({
      kind: "mirror-skills",
      canonicalDir: input.skills.canonicalDir,
      mirrors: input.skills.mirrors,
      strategy: input.skills.mirrorStrategy,
      skillNames: [...allSkillNames].sort((a, b) => a.localeCompare(b)),
      excluded: mirrorPlan?.excluded ?? [],
      ownedCopies: mirrorPlan?.ownedCopies ?? [],
    });
  }
  // Promoted adopted skills link back into the mirror folder they came from, even when it is not a configured mirror.
  for (const [mirrorDir, skillNames] of adoptedMirrors.linkBack) {
    operations.push({
      kind: "mirror-skills",
      canonicalDir: input.skills.canonicalDir,
      mirrors: [mirrorDir],
      strategy: input.skills.mirrorStrategy,
      skillNames,
      excluded: adoptedMirrors.excluded,
      ownedCopies: adoptedMirrors.ownedCopies,
    });
  }
  const mirrorConflictRecords = { ...(mirrorPlan?.records ?? {}), ...adoptedMirrors.records };

  const counts = {
    create: operations.filter((op) => op.kind === "create").length,
    upgrade: operations.filter((op) => op.kind === "upgrade").length,
    patch: operations.filter((op) => op.kind === "patch-json" || op.kind === "patch-marker").length,
    conflict: operations.filter((op) => op.kind === "conflict").length,
    adopt: operations.filter((op) => op.kind === "adopt").length,
    replace: operations.filter((op) => op.kind === "replace").length,
    promote: operations.filter((op) => op.kind === "promote-skill").length,
    mirrorConflict: operations.filter((op) => op.kind === "mirror-conflict").length,
    localDrift: operations.filter((op) => op.kind === "local-drift").length,
    noop: operations.filter((op) => op.kind === "noop").length,
    queueAgent: operations.filter((op) => op.kind === "queue-agent").length,
    staleAgent: operations.filter((op) => op.kind === "flag-stale-agent").length,
  };

  const resolvedAgent = input.agent ?? input.manifest?.agent;
  const nextManifest: KanonManifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    kanonVersion: KANON_VERSION,
    stack: {
      languages: input.facts.stacks,
      frameworks: input.facts.frameworks,
      packageManager: input.facts.packageManager,
    },
    skills: input.skills,
    ...(resolvedAgent !== undefined ? { agent: resolvedAgent } : {}),
    components: nextComponents,
    ...(Object.keys(mirrorConflictRecords).length > 0 ? { mirrorConflicts: mirrorConflictRecords } : {}),
  };

  return {
    rootDir: input.facts.rootDir,
    selectedComponents: orderedDefs.map((def) => def.id),
    operations,
    nextManifest,
    counts,
  };
}
