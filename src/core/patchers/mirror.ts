import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { dirname, relative, resolve } from "node:path";
import type { MirrorStrategy, SkillMirrorTarget } from "../types.js";

export interface MirrorSyncResult {
  readonly synced: readonly string[];
  readonly skipped: readonly string[];
}

export function syncSkillMirrors(
  rootDir: string,
  canonicalDir: string,
  mirrors: readonly SkillMirrorTarget[],
  skillNames: readonly string[],
  strategy: MirrorStrategy,
): MirrorSyncResult {
  const synced: string[] = [];
  const skipped: string[] = [];

  for (const mirrorDir of mirrors) {
    if (mirrorDir === canonicalDir) {
      continue;
    }
    const mirrorRoot = resolve(rootDir, mirrorDir);
    mkdirSync(mirrorRoot, { recursive: true });

    for (const skillName of skillNames) {
      const sourcePath = resolve(rootDir, canonicalDir, skillName);
      if (!existsSync(sourcePath)) {
        skipped.push(`${mirrorDir}/${skillName}`);
        continue;
      }

      const targetPath = resolve(mirrorRoot, skillName);
      if (strategy === "symlink") {
        const expectedLink = relative(dirname(targetPath), sourcePath);
        if (existsSync(targetPath)) {
          const stat = lstatSync(targetPath);
          if (stat.isSymbolicLink() && readlinkSync(targetPath) === expectedLink) {
            skipped.push(`${mirrorDir}/${skillName}`);
            continue;
          }
          rmSync(targetPath, { recursive: true, force: true });
        }
        symlinkSync(expectedLink, targetPath, "dir");
        synced.push(`${mirrorDir}/${skillName}`);
      } else {
        rmSync(targetPath, { recursive: true, force: true });
        cpSync(sourcePath, targetPath, { recursive: true });
        synced.push(`${mirrorDir}/${skillName}`);
      }
    }
  }

  return { synced, skipped };
}
