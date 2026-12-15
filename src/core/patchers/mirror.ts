import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { FileHash, MirrorPathState, MirrorStrategy, SkillMirrorTarget } from "../types.js";

function realpathOr(absPath: string): string {
  try {
    return realpathSync(absPath);
  } catch {
    return absPath;
  }
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}

/** Deterministic content hash of a directory tree (relative paths, file bytes, and nested symlink targets). */
export function hashTree(absDir: string): FileHash {
  const hash = createHash("sha256");
  const walk = (current: string, prefix: string): void => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const abs = join(current, entry.name);
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        hash.update(`L\0${rel}\0${readlinkSync(abs)}\0`);
      } else if (entry.isDirectory()) {
        hash.update(`D\0${rel}\0`);
        walk(abs, rel);
      } else if (entry.isFile()) {
        hash.update(`F\0${rel}\0`);
        hash.update(readFileSync(abs));
        hash.update("\0");
      }
    }
  };
  walk(absDir, "");
  return `sha256:${hash.digest("hex")}`;
}

/** Read-only inspection of a repo-relative path a skill mirror would occupy (never follows the final symlink). */
export function inspectMirrorPath(rootDir: string, relativePath: string): MirrorPathState {
  const abs = resolve(rootDir, relativePath);
  let stat;
  try {
    stat = lstatSync(abs);
  } catch {
    return { kind: "missing" };
  }
  if (stat.isSymbolicLink()) {
    const target = readlinkSync(abs);
    const rootReal = realpathOr(resolve(rootDir));
    const pointsAt = resolve(realpathOr(dirname(abs)), target);
    return { kind: "symlink", target, resolvedPath: toPosix(relative(rootReal, pointsAt)) };
  }
  if (stat.isDirectory()) {
    return { kind: "directory", treeHash: hashTree(abs) };
  }
  return { kind: "file" };
}

export interface MirrorSyncInput {
  readonly canonicalDir: string;
  readonly mirrors: readonly SkillMirrorTarget[];
  readonly skillNames: readonly string[];
  readonly strategy: MirrorStrategy;
  /** Mirror target paths that must be left untouched. */
  readonly excluded?: readonly string[];
  /** Real directories proven to be kanon copies at plan time; refreshed only if still byte-identical. */
  readonly ownedCopies?: readonly { readonly path: string; readonly treeHash: FileHash }[];
}

export interface MirrorSyncResult {
  readonly synced: readonly string[];
  readonly skipped: readonly string[];
  /** Targets occupied by an entry kanon does not own; left untouched and reported as unresolved conflicts. */
  readonly blocked: readonly string[];
}

/**
 * Links (or copies) canonical skills into each mirror folder. Never removes a real directory or file unless the planner
 * proved it to be an unmodified kanon copy; symlinks are only replaced when they already point at the canonical skill.
 * Other entries in mirror folders are never enumerated or touched.
 */
export function syncSkillMirrors(rootDir: string, input: MirrorSyncInput): MirrorSyncResult {
  const synced: string[] = [];
  const skipped: string[] = [];
  const blocked: string[] = [];
  const excluded = new Set(input.excluded ?? []);
  const ownedCopies = new Map((input.ownedCopies ?? []).map((copy) => [copy.path, copy.treeHash]));
  const canonicalReal = realpathOr(resolve(rootDir, input.canonicalDir));

  for (const mirrorDir of input.mirrors) {
    if (mirrorDir === input.canonicalDir) {
      continue;
    }
    const mirrorRoot = resolve(rootDir, mirrorDir);
    if (existsSync(mirrorRoot) && realpathOr(mirrorRoot) === canonicalReal) {
      // The whole mirror folder already aliases the canonical directory.
      continue;
    }
    mkdirSync(mirrorRoot, { recursive: true });

    for (const skillName of input.skillNames) {
      const label = `${mirrorDir}/${skillName}`;
      const sourcePath = resolve(rootDir, input.canonicalDir, skillName);
      if (excluded.has(label) || !existsSync(sourcePath)) {
        skipped.push(label);
        continue;
      }

      const targetPath = resolve(mirrorRoot, skillName);
      const expectedLink = relative(dirname(targetPath), sourcePath);
      const state = inspectMirrorPath(rootDir, label);
      if (state.kind === "symlink") {
        const pointsAtSource = realpathOr(resolve(dirname(targetPath), state.target)) === realpathOr(sourcePath);
        if (!pointsAtSource) {
          blocked.push(label);
          continue;
        }
        if (input.strategy === "symlink" && state.target === expectedLink) {
          skipped.push(label);
          continue;
        }
        unlinkSync(targetPath);
      } else if (state.kind === "directory") {
        if (ownedCopies.get(label) !== state.treeHash) {
          blocked.push(label);
          continue;
        }
        if (input.strategy === "copy" && state.treeHash === hashTree(sourcePath)) {
          skipped.push(label);
          continue;
        }
        rmSync(targetPath, { recursive: true });
      } else if (state.kind === "file") {
        blocked.push(label);
        continue;
      }

      if (input.strategy === "symlink") {
        symlinkSync(expectedLink, targetPath, "dir");
      } else {
        cpSync(sourcePath, targetPath, { recursive: true });
      }
      synced.push(label);
    }
  }

  return { synced, skipped, blocked };
}
